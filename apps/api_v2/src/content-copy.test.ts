/**
 * Copy-down: one environment's content exported, then applied to another
 * database so the two match. Each test names the source and target databases
 * it builds.
 */

import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyContent,
  copyExitCode,
  exportContent,
  goneKey,
  refuseExportFrom,
  refuseImportInto,
  refuseSnapshot,
  snapshotHash,
  type ContentSnapshot,
} from "./content-copy";
import type { Database } from "./db";
import { seed } from "./seed";
import { ESTATE as BUILD_ESTATE } from "./seed-data";
import type { SeedEstate, SeedPage } from "./seed-data";
import { COLLECTIONS } from "./seed-data/collections";
import { createTestDb, type TestDb } from "./test-db";

const page = (url: string, over: Partial<SeedPage> = {}): SeedPage => ({
  url,
  category: "money",
  parent: null,
  title: `Title of ${url}`,
  description: null,
  visibility: "public",
  form_id: null,
  content_slug: url.split("/").at(-1)!,
  published_at: "2026-01-05T00:00:00.000Z",
  body_markdown: `Body of ${url}.`,
  frontmatter: {},
  ...over,
});

const ESTATE: SeedEstate = {
  categories: [
    {
      slug: "money",
      title: "Money",
      description: "Tax and benefits",
      parent: null,
      position: 0,
    },
    {
      slug: "tax",
      title: "Tax",
      description: null,
      parent: "money",
      position: 0,
    },
  ],
  pages: [
    page("/money/pay-tax"),
    page("/money/pay-tax/start", { parent: "/money/pay-tax" }),
    page("/money/get-a-refund", { visibility: "preview", published_at: null }),
    page("/money/unannounced", { visibility: "draft", published_at: null }),
  ],
};

const open: TestDb[] = [];
const pools = new WeakMap<Database, TestDb["pool"]>();
async function database(estate?: SeedEstate): Promise<Database> {
  const created = await createTestDb();
  open.push(created);
  pools.set(created.db, created.pool);
  if (estate) await seed(created.db, estate);
  return created.db;
}
afterEach(async () => {
  await Promise.all(open.splice(0).map((db) => db.close()));
});

/** What a copy has to reproduce: the snapshot without when and where. */
const content = ({
  categories,
  pages,
  redirects,
  collections,
}: ContentSnapshot) => ({
  categories,
  pages,
  redirects,
  collections,
});

const rows = async <T>(db: Database, query: ReturnType<typeof sql>) =>
  (await db.execute(query)).rows as T[];

const events = (db: Database) =>
  rows<{ n: number }>(
    db,
    sql`select count(*)::int as n from change_events`,
  ).then(([row]) => row!.n);

describe("exportContent", () => {
  it("names its source and lists categories parents first", async () => {
    const source = await database(ESTATE);
    const snapshot = await exportContent(source, { name: "prod" });
    expect(snapshot.format).toBe(2);
    expect(snapshot.source).toBe("prod");
    expect(snapshot.categories.map((c) => [c.slug, c.parent])).toEqual([
      ["money", null],
      ["tax", "money"],
    ]);
    expect(snapshot.pages.map((p) => p.url).sort()).toEqual(
      ESTATE.pages.map((p) => p.url).sort(),
    );
  });

  it("exports the live page, never a pending change to it", async () => {
    const source = await database(ESTATE);
    await source.execute(sql`
      insert into page_revisions (page_id, status, fields, live_updated_at, created_by, contributors)
      select id, 'submitted', '{"title":"Unannounced new title"}'::jsonb, updated_at, 'someone', array['someone']
        from content_pages where url = '/money/pay-tax'`);
    const snapshot = await exportContent(source, { name: "prod" });
    expect(JSON.stringify(snapshot)).not.toContain("Unannounced new title");
    expect(JSON.stringify(snapshot)).not.toContain("someone");
  });

  it("carries content only: no person, role, session or form recipe", async () => {
    const source = await database(ESTATE);
    await source.execute(
      sql`insert into auth_user (id, name, email, "emailVerified") values ('person-id-1', 'Private Person', 'private.person@govtech.bb', true)`,
    );
    await source.execute(
      sql`insert into user_roles (user_id, role) values ('person-id-1', 'editor')`,
    );
    await source.execute(
      sql`insert into auth_session (id, "expiresAt", token, "updatedAt", "userId") values ('session-id-1', now() + interval '1 hour', 'session-token-1', now(), 'person-id-1')`,
    );
    await source.execute(sql`
      insert into forms (form_id, recipe, recipe_sha256)
      select 'recipe-name-1', recipe, encode(sha256(convert_to(recipe::text, 'UTF8')), 'hex')
        from (select '{"title":"Recipe question text"}'::json as recipe) as one`);

    const snapshot = await exportContent(source, { name: "prod" });

    expect(Object.keys(snapshot).sort()).toEqual([
      "categories",
      "collections",
      "exported_at",
      "format",
      "gone",
      "pages",
      "redirects",
      "source",
    ]);
    const text = JSON.stringify(snapshot);
    for (const never of [
      "person-id-1",
      "Private Person",
      "private.person@govtech.bb",
      "session-id-1",
      "session-token-1",
      "recipe-name-1",
      "Recipe question text",
    ])
      expect(text).not.toContain(never);
  });

  it("can leave out drafts, and what sits under one, but keep preview pages", async () => {
    const source = await database({
      ...ESTATE,
      pages: [
        ...ESTATE.pages,
        page("/money/unannounced/more", { parent: "/money/unannounced" }),
      ],
    });
    const snapshot = await exportContent(source, {
      name: "prod",
      leaveOut: "drafts",
    });
    expect(snapshot.pages.map((p) => p.url).sort()).toEqual([
      "/money/get-a-refund",
      "/money/pay-tax",
      "/money/pay-tax/start",
    ]);
  });

  it("leaves out a redirect that points at a page it held back", async () => {
    const source = await database(ESTATE);
    await source.execute(
      sql`insert into page_redirects (source_url, destination_url) values
            ('/money/old-secret', '/money/unannounced'),
            ('/money/old', '/money/pay-tax'),
            ('/money/elsewhere', 'https://example.test/')`,
    );
    const snapshot = await exportContent(source, {
      name: "prod",
      leaveOut: "drafts",
    });
    expect(snapshot.redirects.map((r) => r.source_url).sort()).toEqual([
      "/money/elsewhere",
      "/money/old",
    ]);
  });

  it("can leave out everything the public cannot already read", async () => {
    const source = await database({
      ...ESTATE,
      pages: [
        ...ESTATE.pages,
        page("/money/unannounced/more", { parent: "/money/unannounced" }),
      ],
    });
    const snapshot = await exportContent(source, {
      name: "prod",
      leaveOut: "unpublished",
    });
    expect(snapshot.pages.map((p) => p.url).sort()).toEqual([
      "/money/pay-tax",
      "/money/pay-tax/start",
    ]);
  });
});

describe("copyExitCode", () => {
  const report = (refused: string[], dry_run = false) =>
    ({
      records_refused: refused,
      collections_skipped: [],
      dry_run,
    }) as unknown as Parameters<typeof copyExitCode>[0];

  it("is 0 for a copy that applied everything", () => {
    expect(copyExitCode(report([]))).toBe(0);
  });

  it("is 2 for a copy that applied but left records as they were, so the run raises an alarm", () => {
    expect(copyExitCode(report(["contacts/police"]))).toBe(2);
  });

  it("is 2 for a copy that left a whole collection out", () => {
    expect(
      copyExitCode({
        records_refused: [],
        collections_skipped: ["clinics"],
        dry_run: false,
      }),
    ).toBe(2);
  });

  it("is 0 for a dry run, which only reports", () => {
    expect(copyExitCode(report(["contacts/police"], true))).toBe(0);
  });
});

describe("where a copy may run", () => {
  const snapshot = (over: Partial<ContentSnapshot> = {}): ContentSnapshot =>
    ({
      source: "prod",
      exported_at: "2026-01-05T00:00:00.000Z",
      categories: [],
      pages: [{ url: "/money/pay-tax" }],
      redirects: [],
      collections: [],
      gone: [],
      ...over,
    }) as ContentSnapshot;

  it("refuses to import where CONTENT_COPIED_FROM is not set, which is how prod is kept", () => {
    expect(refuseImportInto({})).toContain("CONTENT_COPIED_FROM is not set");
  });

  it("lets an import start where the content is a copy", () => {
    expect(refuseImportInto({ contentCopiedFrom: "prod" })).toBeUndefined();
  });

  it("refuses any snapshot where CONTENT_COPIED_FROM is not set", () => {
    expect(refuseSnapshot(snapshot(), {})).toContain(
      "CONTENT_COPIED_FROM is not set",
    );
  });

  it("refuses a snapshot from somewhere other than the environment this one copies from", () => {
    expect(
      refuseSnapshot(snapshot({ source: "staging" }), {
        contentCopiedFrom: "prod",
      }),
    ).toContain(
      "The snapshot is from staging; this environment copies from prod",
    );
  });

  it("refuses a snapshot that is not the one a dry run reported on", () => {
    const refusal = refuseSnapshot(snapshot(), {
      contentCopiedFrom: "prod",
      expect: "0000000000000000000000000000000000000000",
    });

    expect(refusal).toContain("it has changed since it was checked");
  });

  it("refuses a snapshot with no pages, which would delete every page", () => {
    expect(
      refuseSnapshot(snapshot({ pages: [] }), { contentCopiedFrom: "prod" }),
    ).toContain("The snapshot has no pages");
  });

  it("accepts the source's snapshot, with or without the hash a dry run gave", () => {
    const from = snapshot();

    expect(refuseSnapshot(from, { contentCopiedFrom: "prod" })).toBeUndefined();
    expect(
      refuseSnapshot(from, {
        contentCopiedFrom: "prod",
        expect: snapshotHash(from),
      }),
    ).toBeUndefined();
  });

  it("refuses to export from an environment whose content is itself a copy", () => {
    expect(refuseExportFrom({ contentCopiedFrom: "prod" })).toContain(
      "export from there instead",
    );
  });

  it("lets an export run where content is written", () => {
    expect(refuseExportFrom({})).toBeUndefined();
  });
});

describe("what the source once had", () => {
  it("names, without spelling them out, the pages and records the source deleted or held back", async () => {
    const source = await database(ESTATE);
    await source.execute(
      sql`delete from content_pages where url = '/money/pay-tax/start'`,
    );
    const [record] = await rows<{ collection_key: string; record_key: string }>(
      source,
      sql`select collection_key, record_key from collection_records order by 1, 2 limit 1`,
    );
    await source.execute(
      sql`delete from collection_records where collection_key = ${record!.collection_key} and record_key = ${record!.record_key}`,
    );

    const snapshot = await exportContent(source, {
      name: "prod",
      leaveOut: "drafts",
      seed: {
        pages: new Set(ESTATE.pages.map(({ url }) => url)),
        records: new Set([`${record!.collection_key}/${record!.record_key}`]),
        collections: new Set(),
      },
    });

    expect(snapshot.gone).toContain(goneKey("page", "/money/pay-tax/start"));
    expect(snapshot.gone).toContain(goneKey("page", "/money/unannounced"));
    expect(snapshot.gone).toContain(
      goneKey("record", `${record!.collection_key}/${record!.record_key}`),
    );
    expect(snapshot.gone).not.toContain(goneKey("page", "/money/pay-tax"));
    expect(JSON.stringify(snapshot)).not.toContain("/money/unannounced");
  });
});

describe("what the source once had, and no more than a target can ask about", () => {
  it("names only what this build's seed holds, so nothing written in the source's editor is named", async () => {
    const source = await database(ESTATE);
    await source.execute(
      sql`delete from content_pages where url = '/money/pay-tax/start'`,
    );
    const records = await rows<{ collection_key: string; record_key: string }>(
      source,
      sql`select collection_key, record_key from collection_records order by 1, 2 limit 2`,
    );
    await source.execute(
      sql`delete from collection_records where (collection_key, record_key) in ((${records[0]!.collection_key}, ${records[0]!.record_key}), (${records[1]!.collection_key}, ${records[1]!.record_key}))`,
    );
    const [inSeed, editorMade] = records.map(
      (record) => `${record.collection_key}/${record.record_key}`,
    );

    // The seed has the start page and the first record. The held-back
    // page and the second record stand for ones an editor made.
    const snapshot = await exportContent(source, {
      name: "prod",
      leaveOut: "drafts",
      seed: {
        pages: new Set(["/money/pay-tax/start", "/money/pay-tax"]),
        records: new Set([inSeed!]),
        collections: new Set(),
      },
    });

    expect(snapshot.gone).toEqual(
      [
        goneKey("page", "/money/pay-tax/start"),
        goneKey("record", inSeed!),
      ].sort(),
    );
    expect(snapshot.gone).not.toContain(goneKey("page", "/money/unannounced"));
    expect(snapshot.gone).not.toContain(goneKey("record", editorMade!));
  });
});

describe("content that arrived with the code", () => {
  const SEED = {
    pages: new Set(["/money/new-tool", "/money/pay-tax/start"]),
    records: new Set<string>(),
    collections: new Set<string>(),
  };

  it("keeps a page this build's seed has and the source has never had, and says so", async () => {
    const source = await database(ESTATE);
    const target = await database({
      ...ESTATE,
      pages: [...ESTATE.pages, page("/money/new-tool")],
    });

    const report = await applyContent(
      target,
      await exportContent(source, { name: "prod" }),
      { dryRun: false, seed: SEED },
    );

    expect(report.pages.deleted).toBe(0);
    expect(report.kept_ahead_of_source.pages).toEqual(["/money/new-tool"]);
    expect(
      await rows(
        target,
        sql`select 1 from content_pages where url = '/money/new-tool'`,
      ),
    ).toHaveLength(1);
  });

  it("removes a seed page the source had and deleted", async () => {
    const source = await database(ESTATE);
    const target = await database(ESTATE);
    await source.execute(
      sql`delete from content_pages where url = '/money/pay-tax/start'`,
    );

    const report = await applyContent(
      target,
      await exportContent(source, { name: "prod", seed: SEED }),
      { dryRun: false, seed: SEED },
    );

    expect(report.pages.deleted).toBe(1);
    expect(report.kept_ahead_of_source.pages).toEqual([]);
  });

  it("removes a page the target wrote that is in nobody's seed", async () => {
    const source = await database(ESTATE);
    const target = await database({
      ...ESTATE,
      pages: [...ESTATE.pages, page("/money/zz-test")],
    });

    const report = await applyContent(
      target,
      await exportContent(source, { name: "prod" }),
      { dryRun: false, seed: SEED },
    );

    expect(report.pages.deleted).toBe(1);
  });

  it("keeps a seed record the source has never had", async () => {
    const source = await database(ESTATE);
    const target = await database(ESTATE);
    const [record] = await rows<{
      collection_key: string;
      record_key: string;
      data: Record<string, unknown>;
    }>(
      source,
      sql`select collection_key, record_key, data from collection_records order by 1, 2 limit 1`,
    );
    // The source never had it: remove it and its history there.
    await source.execute(sql`alter table change_events disable trigger user`);
    await source.execute(
      sql`delete from change_events where entity_kind = 'collection_record' and snapshot->>'record_key' = ${record!.record_key}`,
    );
    await source.execute(sql`alter table change_events enable trigger user`);
    await source.execute(
      sql`alter table collection_records disable trigger user`,
    );
    await source.execute(
      sql`delete from collection_records where collection_key = ${record!.collection_key} and record_key = ${record!.record_key}`,
    );
    await source.execute(
      sql`alter table collection_records enable trigger user`,
    );
    const key = `${record!.collection_key}/${record!.record_key}`;

    const report = await applyContent(
      target,
      await exportContent(source, { name: "prod" }),
      {
        dryRun: false,
        seed: {
          pages: new Set(),
          records: new Set([key]),
          collections: new Set(),
        },
      },
    );

    expect(report.records.deleted).toBe(0);
    expect(report.kept_ahead_of_source.records).toEqual([key]);
  });

  it("keeps what this build's own seed holds when no seed is passed, as the deployed command runs it", async () => {
    const seedUrl = BUILD_ESTATE.pages[0]!.url;
    const source = await database(ESTATE);
    const target = await database({
      ...ESTATE,
      pages: [...ESTATE.pages, page(seedUrl)],
    });
    const [record] = await rows<{ collection_key: string; record_key: string }>(
      source,
      sql`select collection_key, record_key from collection_records order by 1, 2 limit 1`,
    );
    // The source never had the record: remove it and its history there.
    await source.execute(sql`alter table change_events disable trigger user`);
    await source.execute(
      sql`delete from change_events where entity_kind = 'collection_record' and snapshot->>'record_key' = ${record!.record_key}`,
    );
    await source.execute(sql`alter table change_events enable trigger user`);
    await source.execute(
      sql`alter table collection_records disable trigger user`,
    );
    await source.execute(
      sql`delete from collection_records where collection_key = ${record!.collection_key} and record_key = ${record!.record_key}`,
    );
    await source.execute(
      sql`alter table collection_records enable trigger user`,
    );

    const report = await applyContent(
      target,
      await exportContent(source, { name: "prod" }),
      { dryRun: false },
    );

    expect(report.kept_ahead_of_source.pages).toEqual([seedUrl]);
    expect(report.kept_ahead_of_source.records).toEqual([
      `${record!.collection_key}/${record!.record_key}`,
    ]);
    expect(
      await rows(
        target,
        sql`select 1 from content_pages where url = ${seedUrl}`,
      ),
    ).toHaveLength(1);
    expect(
      await rows(
        target,
        sql`select 1 from collection_records where collection_key = ${record!.collection_key} and record_key = ${record!.record_key}`,
      ),
    ).toHaveLength(1);
  });
});

describe("collections made in the source's editor", () => {
  it("creates a collection the target lacks from the snapshot, with its records", async () => {
    const source = await database(ESTATE);
    const target = await database(ESTATE);
    await source.execute(sql`
      insert into data_collections (key, title, record_key, schema)
      values ('clinics', 'Clinics', 'key',
        '{"fields":[{"key":"key","label":"Key","type":"slug"},{"key":"name","label":"Name","type":"text"}]}'::jsonb)`);
    await source.execute(
      sql`insert into collection_records (collection_key, record_key, data) values ('clinics', 'oistins', '{"key":"oistins","name":"Oistins"}'::jsonb)`,
    );

    const report = await applyContent(
      target,
      await exportContent(source, { name: "prod" }),
      { dryRun: false },
    );

    expect(report.collections_skipped).toEqual([]);
    expect(report.collections_created).toEqual(["clinics"]);
    expect(
      await rows(
        target,
        sql`select c.title, r.record_key from data_collections c join collection_records r on r.collection_key = c.key where c.key = 'clinics'`,
      ),
    ).toEqual([{ title: "Clinics", record_key: "oistins" }]);
  });
});

describe("a copy that would delete a lot", () => {
  it("refuses, and leaves the target as it was, when it would delete more pages than the limit", async () => {
    const source = await database({
      ...ESTATE,
      pages: [ESTATE.pages[0]!],
    });
    const target = await database(ESTATE);
    const before = await events(target);

    await expect(
      applyContent(target, await exportContent(source, { name: "prod" }), {
        dryRun: false,
        maxPageDeleteShare: 0.1,
      }),
    ).rejects.toThrow("would delete 3 of 4 pages");
    expect(await events(target)).toBe(before);
  });

  it("only reports it on a dry run", async () => {
    const source = await database({ ...ESTATE, pages: [ESTATE.pages[0]!] });
    const target = await database(ESTATE);

    const report = await applyContent(
      target,
      await exportContent(source, { name: "prod" }),
      { dryRun: true, maxPageDeleteShare: 0.1 },
    );

    expect(report.over_delete_limit).toBe(true);
  });
});

describe("applyContent", () => {
  it("fills a database that has no content with the source's", async () => {
    const source = await database(ESTATE);
    // Its collections are there already: they arrive with the code.
    const target = await database({ categories: [], pages: [] });
    const snapshot = await exportContent(source, { name: "prod" });

    const report = await applyContent(target, snapshot, { dryRun: false });

    expect(report.pages).toMatchObject({ created: 4, updated: 0, deleted: 0 });
    expect(report.categories).toMatchObject({ created: 2 });
    expect(content(await exportContent(target, { name: "staging" }))).toEqual(
      content(snapshot),
    );
  });

  it("writes nothing when the two already match", async () => {
    const source = await database(ESTATE);
    const target = await database(ESTATE);
    const before = await events(target);

    const report = await applyContent(
      target,
      await exportContent(source, { name: "prod" }),
      { dryRun: false },
    );

    expect(report.pages).toEqual({
      created: 0,
      updated: 0,
      deleted: 0,
      unchanged: 4,
    });
    expect(await events(target)).toBe(before);
  });

  it("replaces what the target wrote with what the source has", async () => {
    const source = await database(ESTATE);
    const target = await database({
      ...ESTATE,
      pages: [...ESTATE.pages, page("/money/only-in-staging")],
    });
    await source.execute(
      sql`update content_pages set title = 'Pay your tax', body_markdown = 'New body from prod.' where url = '/money/pay-tax'`,
    );
    await source.execute(sql`
      insert into content_pages (url, slug, category_id, title, body_markdown, visibility)
      select '/money/new-in-prod', 'new-in-prod', id, 'New in prod', 'Hello.', 'public' from categories where slug = 'money'`);
    await target.execute(
      sql`update content_pages set title = 'A staging test edit' where url = '/money/get-a-refund'`,
    );
    const [kept] = await rows<{ id: string }>(
      target,
      sql`select id from content_pages where url = '/money/pay-tax'`,
    );

    const report = await applyContent(
      target,
      await exportContent(source, { name: "prod" }),
      { dryRun: false },
    );

    expect(report.pages).toEqual({
      created: 1,
      updated: 2,
      deleted: 1,
      unchanged: 2,
    });
    expect(content(await exportContent(target, { name: "staging" }))).toEqual(
      content(await exportContent(source, { name: "prod" })),
    );
    // The same page keeps its id, so links into the editor still work.
    expect(
      await rows(
        target,
        sql`select id from content_pages where url = '/money/pay-tax'`,
      ),
    ).toEqual([kept]);
    // Search follows the new body.
    expect(
      await rows(
        target,
        sql`select c.body from search_chunks c join content_pages p on p.id = c.page_id where p.url = '/money/pay-tax'`,
      ),
    ).toEqual([
      expect.objectContaining({
        body: expect.stringContaining("New body from prod"),
      }),
    ]);
  });

  it("records every change it makes as system", async () => {
    const source = await database(ESTATE);
    const target = await database(ESTATE);
    await source.execute(
      sql`update content_pages set title = 'Pay your tax' where url = '/money/pay-tax'`,
    );
    const before = await events(target);

    await applyContent(target, await exportContent(source, { name: "prod" }), {
      dryRun: false,
    });

    expect(
      await rows(
        target,
        sql`select action::text, actor from change_events order by event_order desc limit ${(await events(target)) - before}`,
      ),
    ).toEqual([{ action: "updated", actor: "system" }]);
  });

  it("throws away the target's pending changes", async () => {
    const source = await database(ESTATE);
    const target = await database(ESTATE);
    await target.execute(sql`
      insert into page_revisions (page_id, status, fields, live_updated_at, created_by, contributors)
      select id, 'draft', '{}'::jsonb, updated_at, 'tester', array['tester']
        from content_pages where url = '/money/pay-tax'`);

    const report = await applyContent(
      target,
      await exportContent(source, { name: "prod" }),
      { dryRun: false },
    );

    expect(report.pending_changes_removed).toBe(1);
    expect(
      await rows(
        target,
        sql`select 1 from page_revisions where status in ('draft', 'submitted')`,
      ),
    ).toEqual([]);
  });

  it("moves a page under another parent and category", async () => {
    const source = await database(ESTATE);
    const target = await database(ESTATE);
    await source.execute(sql`
      update content_pages set category_id = (select id from categories where slug = 'tax')
       where url = '/money/pay-tax'`);
    await source.execute(sql`
      update content_pages
         set parent_id = (select id from content_pages where url = '/money/pay-tax'),
             category_id = (select id from categories where slug = 'tax')
       where url = '/money/get-a-refund'`);

    await applyContent(target, await exportContent(source, { name: "prod" }), {
      dryRun: false,
    });

    expect(content(await exportContent(target, { name: "staging" }))).toEqual(
      content(await exportContent(source, { name: "prod" })),
    );
  });

  it("follows a page that was renamed in the source, with its sub-pages", async () => {
    const source = await database(ESTATE);
    const target = await database(ESTATE);
    // A rename keeps the row: its sub-page still points at it.
    await source.execute(sql`
      update content_pages set url = '/money/pay-your-tax'
       where url = '/money/pay-tax'`);
    await source.execute(sql`
      update content_pages set url = '/money/pay-your-tax/start'
       where url = '/money/pay-tax/start'`);

    const report = await applyContent(
      target,
      await exportContent(source, { name: "prod" }),
      { dryRun: false },
    );

    expect(report.pages).toMatchObject({ created: 2, deleted: 2 });
    expect(content(await exportContent(target, { name: "staging" }))).toEqual(
      content(await exportContent(source, { name: "prod" })),
    );
  });

  it("copies two pages that swapped addresses and categories", async () => {
    const source = await database(ESTATE);
    const target = await database(ESTATE);
    await source.execute(sql`
      update content_pages set url = '/money/swap' where url = '/money/get-a-refund'`);
    await source.execute(sql`
      update content_pages
         set url = '/money/get-a-refund',
             category_id = (select id from categories where slug = 'tax')
       where url = '/money/unannounced'`);
    await source.execute(sql`
      update content_pages set url = '/money/unannounced' where url = '/money/swap'`);

    await applyContent(target, await exportContent(source, { name: "prod" }), {
      dryRun: false,
    });

    expect(content(await exportContent(target, { name: "staging" }))).toEqual(
      content(await exportContent(source, { name: "prod" })),
    );
  });

  it("moves a category under another category", async () => {
    const source = await database(ESTATE);
    const target = await database({
      ...ESTATE,
      categories: [
        ...ESTATE.categories,
        {
          slug: "benefits",
          title: "Benefits",
          description: null,
          parent: null,
          position: 1,
        },
      ],
    });
    await source.execute(sql`
      insert into categories (slug, title, parent_id, position)
      values ('benefits', 'Benefits', (select id from categories where slug = 'tax'), 0)`);

    await applyContent(target, await exportContent(source, { name: "prod" }), {
      dryRun: false,
    });

    expect(content(await exportContent(target, { name: "staging" }))).toEqual(
      content(await exportContent(source, { name: "prod" })),
    );
  });

  it("removes a category only the target has, and its sub-pages first", async () => {
    const source = await database(ESTATE);
    const target = await database({
      categories: [
        ...ESTATE.categories,
        {
          slug: "tests",
          title: "Tests",
          description: null,
          parent: null,
          position: 9,
        },
      ],
      pages: [
        ...ESTATE.pages,
        page("/tests/a", { category: "tests" }),
        page("/tests/a/b", { category: "tests", parent: "/tests/a" }),
      ],
    });

    const report = await applyContent(
      target,
      await exportContent(source, { name: "prod" }),
      { dryRun: false },
    );

    expect(report.pages.deleted).toBe(2);
    expect(report.categories.deleted).toBe(1);
  });

  it("copies redirects", async () => {
    const source = await database(ESTATE);
    const target = await database(ESTATE);
    await source.execute(
      sql`insert into page_redirects (source_url, destination_url) values ('/money/old', '/money/pay-tax')`,
    );
    await target.execute(
      sql`insert into page_redirects (source_url, destination_url) values ('/money/old', '/money/elsewhere'), ('/money/stale', '/money/pay-tax')`,
    );

    const report = await applyContent(
      target,
      await exportContent(source, { name: "prod" }),
      { dryRun: false },
    );

    expect(report.redirects).toEqual({
      created: 0,
      updated: 1,
      deleted: 1,
      unchanged: 0,
    });
    expect(
      await rows(
        target,
        sql`select source_url, destination_url from page_redirects`,
      ),
    ).toEqual([
      { source_url: "/money/old", destination_url: "/money/pay-tax" },
    ]);
  });

  it("copies a collection's records and skips a collection whose definition the target will not accept", async () => {
    const source = await database(ESTATE);
    const target = await database(ESTATE);
    await source.execute(sql`
      insert into data_collections (key, title, record_key, schema)
      values ('prod-only', 'Prod only', 'name', '{"fields":[]}'::jsonb)`);
    await source.execute(
      sql`insert into collection_records (collection_key, record_key, data) values ('prod-only', 'x', '{"name":"x"}'::jsonb)`,
    );
    const [first] = await rows<{ collection_key: string; record_key: string }>(
      source,
      sql`select collection_key, record_key from collection_records where collection_key <> 'prod-only' order by 1, 2 limit 1`,
    );
    await target.execute(
      sql`delete from collection_records where collection_key = ${first!.collection_key} and record_key = ${first!.record_key}`,
    );

    const report = await applyContent(
      target,
      await exportContent(source, { name: "prod" }),
      { dryRun: false },
    );

    expect(report.records.created).toBe(1);
    expect(report.collections_skipped).toEqual(["prod-only"]);
    expect(
      await rows(
        target,
        sql`select 1 from collection_records where collection_key = ${first!.collection_key} and record_key = ${first!.record_key}`,
      ),
    ).toHaveLength(1);
  });

  it("leaves a record the target will not accept as it was, and says so", async () => {
    const source = await database(ESTATE);
    const target = await database(ESTATE);
    const [first] = await rows<{
      collection_key: string;
      record_key: string;
      data: Record<string, unknown>;
    }>(
      source,
      sql`select collection_key, record_key, data from collection_records order by 1, 2 limit 1`,
    );
    // Prod's record changes into a shape the target's field list refuses.
    await source.execute(
      sql`update collection_records set data = '{"not_a_field": true}'::jsonb
           where collection_key = ${first!.collection_key} and record_key = ${first!.record_key}`,
    );

    const report = await applyContent(
      target,
      await exportContent(source, { name: "prod" }),
      { dryRun: false },
    );

    expect(report.records_refused).toHaveLength(1);
    expect(report.records_refused[0]).toContain(first!.record_key);
    expect(
      await rows(
        target,
        sql`select data from collection_records where collection_key = ${first!.collection_key} and record_key = ${first!.record_key}`,
      ),
    ).toEqual([{ data: first!.data }]);
  });

  it("never touches people, roles or history already written", async () => {
    const source = await database(ESTATE);
    const target = await database(ESTATE);
    await target.execute(
      sql`insert into auth_user (id, name, email, "emailVerified") values ('u1', 'Tester', 't@example.com', true)`,
    );
    await target.execute(
      sql`insert into user_roles (user_id, role) values ('u1', 'approver')`,
    );
    await source.execute(
      sql`delete from content_pages where url = '/money/pay-tax/start'`,
    );
    const before = await events(target);

    await applyContent(target, await exportContent(source, { name: "prod" }), {
      dryRun: false,
    });

    expect(
      await rows(target, sql`select user_id, role from user_roles`),
    ).toEqual([{ user_id: "u1", role: "approver" }]);
    expect(await events(target)).toBe(before + 1);
  });

  it("reports a dry run and leaves the database as it was", async () => {
    const source = await database(ESTATE);
    const target = await database();

    const report = await applyContent(
      target,
      await exportContent(source, { name: "prod" }),
      { dryRun: true },
    );

    expect(report.pages.created).toBe(4);
    expect(await rows(target, sql`select 1 from content_pages`)).toEqual([]);
  });

  it("refuses a snapshot in a format it does not know", async () => {
    const target = await database();
    await expect(
      applyContent(target, { format: 1 } as unknown as ContentSnapshot, {
        dryRun: false,
      }),
    ).rejects.toThrow(/format/);
  });
});

const CLINICS = sql`
  insert into data_collections (key, title, record_key, schema)
  values ('clinics', 'Clinics', 'key',
    '{"fields":[{"key":"key","label":"Key","type":"slug"},{"key":"name","label":"Name","type":"text"}]}'::jsonb)`;

describe("going back to an earlier snapshot", () => {
  it("removes a collection a later snapshot brought, with its records", async () => {
    const source = await database(ESTATE);
    const target = await database(ESTATE);
    const earlier = await exportContent(source, { name: "prod" });
    await source.execute(CLINICS);
    await source.execute(
      sql`insert into collection_records (collection_key, record_key, data) values ('clinics', 'oistins', '{"key":"oistins","name":"Oistins"}'::jsonb)`,
    );
    await applyContent(target, await exportContent(source, { name: "prod" }), {
      dryRun: false,
    });

    const report = await applyContent(target, earlier, { dryRun: false });

    expect(report.collections_deleted).toEqual(["clinics"]);
    expect(report.records.deleted).toBe(1);
    expect(
      await rows(
        target,
        sql`select 1 from data_collections where key = 'clinics'`,
      ),
    ).toHaveLength(0);
    expect(
      await rows(
        target,
        sql`select 1 from collection_records where collection_key = 'clinics'`,
      ),
    ).toHaveLength(0);
    expect(content(await exportContent(target, { name: "x" }))).toEqual(
      content(earlier),
    );
  });

  it("keeps a collection this build's seed defines that the source does not have yet", async () => {
    const key = COLLECTIONS[0]!.key;
    const source = await database(ESTATE);
    const target = await database(ESTATE);
    await source.execute(
      sql`delete from collection_records where collection_key = ${key}`,
    );
    await source.execute(sql`delete from data_collections where key = ${key}`);

    const report = await applyContent(
      target,
      await exportContent(source, { name: "prod" }),
      { dryRun: false },
    );

    expect(report.collections_deleted).toEqual([]);
    expect(
      await rows(
        target,
        sql`select 1 from data_collections where key = ${key}`,
      ),
    ).toHaveLength(1);
  });
});

describe("a seed collection the source does not have yet", () => {
  it("keeps its seed records and removes the ones an editor here added", async () => {
    const key = "contacts";
    const source = await database(ESTATE);
    const target = await database(ESTATE);
    // The source has never had the collection: remove it and its history.
    await source.execute(sql`alter table change_events disable trigger user`);
    await source.execute(
      sql`delete from change_events where entity_kind = 'collection_record'`,
    );
    await source.execute(sql`alter table change_events enable trigger user`);
    await source.execute(
      sql`alter table collection_records disable trigger user`,
    );
    await source.execute(
      sql`delete from collection_records where collection_key = ${key}`,
    );
    await source.execute(
      sql`alter table collection_records enable trigger user`,
    );
    await source.execute(sql`delete from data_collections where key = ${key}`);
    const seeded = (
      await rows<{ record_key: string }>(
        target,
        sql`select record_key from collection_records where collection_key = ${key} order by 1`,
      )
    ).map((row) => `${key}/${row.record_key}`);
    await target.execute(
      sql`insert into collection_records (collection_key, record_key, data)
          select collection_key, 'added-here', data from collection_records
           where collection_key = ${key} order by record_key limit 1`,
    );

    const report = await applyContent(
      target,
      await exportContent(source, { name: "prod" }),
      {
        dryRun: false,
        seed: {
          pages: new Set(ESTATE.pages.map(({ url }) => url)),
          records: new Set(seeded),
          collections: new Set([key]),
        },
      },
    );

    expect(seeded.length).toBeGreaterThan(0);
    expect(report.collections_deleted).toEqual([]);
    expect(report.kept_ahead_of_source.records).toEqual(seeded);
    expect(report.records.deleted).toBe(1);
    expect(
      (
        await rows<{ record_key: string }>(
          target,
          sql`select record_key from collection_records where collection_key = ${key} order by 1`,
        )
      ).map((row) => `${key}/${row.record_key}`),
    ).toEqual(seeded);
  });
});

describe("a change an approver rejected", () => {
  it("goes with the draft that replaced it, so the copy cannot bring it back", async () => {
    const source = await database(ESTATE);
    const target = await database(ESTATE);
    await target.execute(sql`
      insert into page_revisions (page_id, status, fields, live_updated_at, created_by, contributors, decided_by, decided_at, comment, created_at)
      select id, 'rejected', '{"title":"Rejected title"}'::jsonb, updated_at, 'editor', array['editor'], 'approver', now() - interval '1 hour', 'No', now() - interval '2 hours'
        from content_pages where url = '/money/pay-tax'`);
    await target.execute(sql`
      insert into page_revisions (page_id, status, fields, live_updated_at, created_by, contributors)
      select id, 'draft', '{"title":"Revised title"}'::jsonb, updated_at, 'editor', array['editor']
        from content_pages where url = '/money/pay-tax'`);

    const report = await applyContent(
      target,
      await exportContent(source, { name: "prod" }),
      { dryRun: false },
    );

    expect(report.pending_changes_removed).toBe(2);
    expect(
      await rows(
        target,
        sql`select status from page_revisions where status in ('draft', 'submitted', 'rejected')`,
      ),
    ).toEqual([]);
  });
});

describe("an editor changing a record while a copy runs", () => {
  it("waits for the copy, so the report says what the copy left", async () => {
    const source = await database(ESTATE);
    const target = await database(ESTATE);
    const [record] = await rows<{
      id: string;
      collection_key: string;
      record_key: string;
    }>(
      target,
      sql`select id, collection_key, record_key from collection_records where collection_key = 'contacts' order by record_key limit 1`,
    );
    // The source's copy of the record differs, so the copy has to write it.
    await source.execute(
      sql`alter table collection_records disable trigger user`,
    );
    await source.execute(
      sql`update collection_records set data = jsonb_set(data, '{name}', '"A changed name"') where collection_key = ${record!.collection_key} and record_key = ${record!.record_key}`,
    );
    await source.execute(
      sql`alter table collection_records enable trigger user`,
    );
    const snapshot = await exportContent(source, { name: "prod" });

    // An editor's delete, not yet committed when the copy starts.
    const editor = await pools.get(target)!.connect();
    try {
      await editor.query("begin");
      await editor.query("delete from collection_records where id = $1", [
        record!.id,
      ]);
      const copying = applyContent(target, snapshot, { dryRun: false });
      // Commit only once the copy is waiting on the editor, however long
      // that takes: on the table when it holds writes off, on the row when
      // it does not.
      await expect
        .poll(
          async () =>
            (
              await rows(
                target,
                sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
              )
            ).length,
          { timeout: 5000, interval: 10 },
        )
        .toBe(1);
      await editor.query("commit");
      const report = await copying;

      const left = await rows(
        target,
        sql`select 1 from collection_records where collection_key = ${record!.collection_key} and record_key = ${record!.record_key}`,
      );
      // Whatever the copy says it wrote is there once it has finished.
      expect(report.records_refused).toEqual([]);
      expect(report.records.created + report.records.updated).toBe(1);
      expect(left).toHaveLength(1);
    } finally {
      editor.release();
    }
  });
});
