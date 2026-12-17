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
  type ContentSnapshot,
} from "./content-copy";
import type { Database } from "./db";
import { seed } from "./seed";
import type { SeedEstate, SeedPage } from "./seed-data";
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
async function database(estate?: SeedEstate): Promise<Database> {
  const created = await createTestDb();
  open.push(created);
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
    expect(snapshot.format).toBe(1);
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
    ({ records_refused: refused, dry_run }) as Parameters<
      typeof copyExitCode
    >[0];

  it("is 0 for a copy that applied everything", () => {
    expect(copyExitCode(report([]))).toBe(0);
  });

  it("is 2 for a copy that applied but left records as they were, so the run raises an alarm", () => {
    expect(copyExitCode(report(["contacts/police"]))).toBe(2);
  });

  it("is 0 for a dry run, which only reports", () => {
    expect(copyExitCode(report(["contacts/police"], true))).toBe(0);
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

  it("copies a collection's records and skips a collection the target lacks", async () => {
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
      applyContent(target, { format: 2 } as unknown as ContentSnapshot, {
        dryRun: false,
      }),
    ).rejects.toThrow(/format/);
  });
});
