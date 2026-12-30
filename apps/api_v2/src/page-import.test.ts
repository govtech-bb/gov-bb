/**
 * The merged markdown written into a database that already has content: what
 * is created, what is replaced, and what is only reported.
 */

import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import type { Database } from "./db";
import { importPages } from "./page-import";
import { seed } from "./seed";
import { ESTATE as BUILD_ESTATE } from "./seed-data";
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

const MONEY = {
  slug: "money",
  title: "Money",
  description: "Tax and benefits",
  parent: null,
  position: 0,
};
const ESTATE: SeedEstate = {
  categories: [MONEY],
  pages: [
    page("/money/pay-tax"),
    page("/money/pay-tax/start", { parent: "/money/pay-tax" }),
    page("/money/get-a-refund", { visibility: "preview" }),
  ],
};

/** The estate with one page's fields changed, as a merged PR would leave it. */
const edited = (url: string, over: Partial<SeedPage>): SeedEstate => ({
  ...ESTATE,
  pages: ESTATE.pages.map((p) => (p.url === url ? { ...p, ...over } : p)),
});

const open: TestDb[] = [];
async function database(estate: SeedEstate = ESTATE): Promise<Database> {
  const created = await createTestDb();
  open.push(created);
  await seed(created.db, estate);
  return created.db;
}
afterEach(async () => {
  await Promise.all(open.splice(0).map((db) => db.close()));
});

const rows = async <T>(db: Database, query: ReturnType<typeof sql>) =>
  (await db.execute(query)).rows as T[];

const stored = async (db: Database, url: string) =>
  (
    await rows<{
      title: string;
      body_markdown: string;
      visibility: string;
      published_at: Date | null;
      category: string | null;
      parent: string | null;
    }>(
      db,
      sql`select p.title, p.body_markdown, p.visibility, p.published_at,
                 c.slug as category, parent.url as parent
            from content_pages p
            left join categories c on c.id = p.category_id
            left join content_pages parent on parent.id = p.parent_id
           where p.url = ${url}`,
    )
  )[0];

const searchText = async (db: Database, url: string) =>
  JSON.stringify(
    await rows(
      db,
      sql`select to_jsonb(s) as chunk from search_chunks s
            join content_pages p on p.id = s.page_id where p.url = ${url}`,
    ),
  );

const events = async (db: Database) =>
  (
    await rows<{ n: number }>(
      db,
      sql`select count(*)::int as n from change_events`,
    )
  )[0]!.n;

/** Runs one statement as a person, as the editor's writes are recorded. */
async function asEditor(db: Database, statement: ReturnType<typeof sql>) {
  await db.execute(
    sql`insert into auth_user (id, name, email, "emailVerified")
        values ('editor-1', 'Editor', 'editor@example.test', true)
        on conflict do nothing`,
  );
  await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.user_id', 'editor-1', true)`);
    await tx.execute(statement);
  });
}

const revise = (db: Database, url: string, status: string) =>
  db.execute(sql`
    insert into page_revisions (page_id, status, fields, live_updated_at, created_by, contributors)
    select id, ${status}, '{"title":"Pending title"}'::jsonb, updated_at, 'someone', array['someone']
      from content_pages where url = ${url}`);

const revisions = (db: Database) =>
  rows<{ url: string; status: string }>(
    db,
    sql`select p.url, r.status from page_revisions r
          join content_pages p on p.id = r.page_id order by p.url, r.status`,
  );

/** The page revisions with what each asks for, as an approver's queue has them. */
const requests = (db: Database) =>
  rows<Record<string, string>>(
    db,
    sql`select p.url, r.kind, r.status, r.submitted_by,
               r.fields->>'visibility' as visibility
          from page_revisions r
          join content_pages p on p.id = r.page_id order by p.url, r.created_at`,
  );

describe("importPages", () => {
  it("creates a new page, its category and its sub-page, and indexes them", async () => {
    const db = await database();
    const estate: SeedEstate = {
      categories: [
        ...ESTATE.categories,
        { ...MONEY, slug: "youth", title: "Youth", position: 1 },
      ],
      pages: [
        page("/youth/training/start", {
          category: "youth",
          parent: "/youth/training",
        }),
        page("/youth/training", {
          category: "youth",
          visibility: "preview",
          body_markdown: "Learn stilt walking.",
        }),
        ...ESTATE.pages,
      ],
    };

    const report = await importPages(db, { dryRun: false, estate });

    expect(report.categories.created).toEqual(["youth"]);
    expect(report.pages.created).toEqual([
      "/youth/training",
      "/youth/training/start",
    ]);
    expect(await stored(db, "/youth/training")).toMatchObject({
      visibility: "preview",
      category: "youth",
      parent: null,
    });
    expect(await stored(db, "/youth/training/start")).toMatchObject({
      parent: "/youth/training",
    });
    expect(await searchText(db, "/youth/training")).toContain("stilt walking");
  });

  it("dates a new public page that has no publish date", async () => {
    const db = await database();
    const estate = {
      ...ESTATE,
      pages: [...ESTATE.pages, page("/money/new", { published_at: null })],
    };
    await importPages(db, { dryRun: false, estate });
    expect((await stored(db, "/money/new"))!.published_at).not.toBeNull();
    // The date it was given is not a difference from the markdown.
    const again = await importPages(db, { dryRun: false, estate });
    expect(again.pages.updated).toEqual([]);
  });

  it("lets a new public page answer at an address that redirected", async () => {
    const db = await database();
    await db.execute(
      sql`insert into page_redirects (source_url, destination_url)
          values ('/money/new', '/money/pay-tax'), ('/money/old', '/money/pay-tax')`,
    );
    await importPages(db, {
      dryRun: false,
      estate: { ...ESTATE, pages: [...ESTATE.pages, page("/money/new")] },
    });
    expect(await rows(db, sql`select source_url from page_redirects`)).toEqual([
      { source_url: "/money/old" },
    ]);
  });

  it("replaces a changed page and its search text, recorded as system", async () => {
    const db = await database();
    const report = await importPages(db, {
      dryRun: false,
      estate: edited("/money/pay-tax", { body_markdown: "Pay at the kiosk." }),
    });
    expect(report.pages.updated).toEqual(["/money/pay-tax"]);
    expect(report.pages.unchanged).toBe(2);
    expect((await stored(db, "/money/pay-tax"))!.body_markdown).toBe(
      "Pay at the kiosk.",
    );
    const text = await searchText(db, "/money/pay-tax");
    expect(text).toContain("kiosk");
    expect(text).not.toContain("Body of");
    expect(
      await rows(
        db,
        sql`select actor, action from change_events order by event_order desc limit 1`,
      ),
    ).toEqual([{ actor: "system", action: "updated" }]);
  });

  it("replaces an editor's change and names the page", async () => {
    const db = await database();
    await asEditor(
      db,
      sql`update content_pages set title = 'The editor''s title' where url = '/money/pay-tax'`,
    );
    const report = await importPages(db, { dryRun: false, estate: ESTATE });
    expect((await stored(db, "/money/pay-tax"))!.title).toBe(
      "Title of /money/pay-tax",
    );
    expect(report.edited_here).toEqual(["/money/pay-tax"]);

    // That edit is already gone, so a later update does not name it again.
    const later = await importPages(db, {
      dryRun: false,
      estate: edited("/money/pay-tax", { title: "New title" }),
    });
    expect(later.pages.updated).toEqual(["/money/pay-tax"]);
    expect(later.edited_here).toEqual([]);
  });

  it("names a page it brings back after an editor deleted or moved it", async () => {
    const db = await database();
    await asEditor(
      db,
      sql`delete from content_pages where url = '/money/pay-tax/start'`,
    );
    await asEditor(
      db,
      sql`update content_pages set url = '/money/refunds' where url = '/money/get-a-refund'`,
    );
    const report = await importPages(db, {
      dryRun: false,
      estate: { ...ESTATE, pages: [...ESTATE.pages, page("/money/new")] },
    });
    expect(report.pages.created).toEqual([
      "/money/get-a-refund",
      "/money/new",
      "/money/pay-tax/start",
    ]);
    expect(report.edited_here).toEqual([
      "/money/get-a-refund",
      "/money/pay-tax/start",
    ]);
    expect(report.only_here.pages).toEqual(["/money/refunds"]);
  });

  it("replaces a changed category, and names one only the database has", async () => {
    const db = await database({
      ...ESTATE,
      categories: [MONEY, { ...MONEY, slug: "old", title: "Old", position: 5 }],
    });
    await asEditor(
      db,
      sql`update categories set title = 'The editor''s title', position = 9 where slug = 'money'`,
    );
    const report = await importPages(db, { dryRun: false, estate: ESTATE });
    expect(
      await rows(
        db,
        sql`select slug, title, position from categories order by slug`,
      ),
    ).toEqual([
      { slug: "money", title: "Money", position: 0 },
      { slug: "old", title: "Old", position: 5 },
    ]);
    expect(report.categories).toEqual({
      created: [],
      updated: ["money"],
      unchanged: 0,
    });
    expect(report.only_here.categories).toEqual(["old"]);
  });

  it("files a sub-page only the database has when its parent gains a category", async () => {
    const db = await database({
      ...ESTATE,
      pages: [
        page("/about", { category: null }),
        page("/about/team", { category: null, parent: "/about" }),
      ],
    });
    await importPages(db, {
      dryRun: false,
      estate: { ...ESTATE, pages: [page("/about")] },
    });
    expect((await stored(db, "/about/team"))!.category).toBe("money");
  });

  it("clears a redirect that would hide a page moved out from under a preview one", async () => {
    const guide = page("/money/guide", { parent: "/money/get-a-refund" });
    const db = await database({ ...ESTATE, pages: [...ESTATE.pages, guide] });
    await db.execute(
      sql`insert into page_redirects (source_url, destination_url)
          values ('/money/guide', '/money/pay-tax')`,
    );
    await importPages(db, {
      dryRun: false,
      estate: {
        ...ESTATE,
        pages: [...ESTATE.pages, { ...guide, parent: null }],
      },
    });
    expect(await rows(db, sql`select source_url from page_redirects`)).toEqual(
      [],
    );
  });

  it("removes the pending change on a page it replaces, and no other", async () => {
    const db = await database();
    await revise(db, "/money/pay-tax", "rejected");
    await revise(db, "/money/pay-tax", "submitted");
    await revise(db, "/money/pay-tax", "published");
    await revise(db, "/money/get-a-refund", "draft");
    const report = await importPages(db, {
      dryRun: false,
      estate: edited("/money/pay-tax", { title: "New title" }),
    });
    expect(await revisions(db)).toEqual([
      { url: "/money/get-a-refund", status: "draft" },
      { url: "/money/pay-tax", status: "published" },
    ]);
    expect(report.pending_changes_removed).toEqual(["/money/pay-tax"]);
  });

  it("keeps a stored page's visibility, and says where it differs", async () => {
    const db = await database();
    await db.execute(
      sql`update content_pages set visibility = 'public' where url = '/money/get-a-refund'`,
    );
    const report = await importPages(db, {
      dryRun: false,
      estate: edited("/money/get-a-refund", {
        visibility: "preview",
        title: "Refunds",
      }),
    });
    expect(await stored(db, "/money/get-a-refund")).toMatchObject({
      title: "Refunds",
      visibility: "public",
    });
    expect(report.visibility_kept).toEqual([
      { url: "/money/get-a-refund", here: "public", markdown: "preview" },
    ]);
  });

  it("moves a page to another category with its sub-page", async () => {
    const db = await database();
    const youth = { ...MONEY, slug: "youth", title: "Youth", position: 1 };
    await importPages(db, {
      dryRun: false,
      estate: {
        categories: [MONEY, youth],
        pages: ESTATE.pages.map((p) =>
          p.url.startsWith("/money/pay-tax") ? { ...p, category: "youth" } : p,
        ),
      },
    });
    expect((await stored(db, "/money/pay-tax"))!.category).toBe("youth");
    expect((await stored(db, "/money/pay-tax/start"))!.category).toBe("youth");
  });

  it("never deletes: names what only the database has", async () => {
    const db = await database();
    const report = await importPages(db, {
      dryRun: false,
      estate: { categories: [MONEY], pages: [ESTATE.pages[2]!] },
    });
    expect(report.only_here.pages).toEqual([
      "/money/pay-tax",
      "/money/pay-tax/start",
    ]);
    expect(await stored(db, "/money/pay-tax/start")).toBeDefined();
  });

  it("asks for nothing on the first run, whatever differs", async () => {
    const db = await database();
    const report = await importPages(db, {
      dryRun: false,
      estate: {
        categories: [MONEY],
        pages: [page("/money/pay-tax", { visibility: "preview" })],
      },
    });
    expect(report.submitted_for_review).toEqual({
      visibility: [],
      removals: [],
    });
    expect(await requests(db)).toEqual([]);
  });

  it("submits a merged visibility change once, and leaves the live page alone", async () => {
    const db = await database();
    await importPages(db, { dryRun: false, estate: ESTATE });
    const estate = edited("/money/pay-tax", { visibility: "preview" });

    const dry = await importPages(db, { dryRun: true, estate });
    expect(await requests(db)).toEqual([]);
    const report = await importPages(db, { dryRun: false, estate });

    expect({ ...dry, dry_run: false }).toEqual(report);
    expect(report.submitted_for_review).toEqual({
      visibility: ["/money/pay-tax"],
      removals: [],
    });
    const waiting = {
      url: "/money/pay-tax",
      kind: "visibility",
      status: "submitted",
      submitted_by: "system",
      visibility: "preview",
    };
    expect(await requests(db)).toEqual([waiting]);
    expect((await stored(db, "/money/pay-tax"))!.visibility).toBe("public");

    const again = await importPages(db, { dryRun: false, estate });
    expect(again.submitted_for_review.visibility).toEqual([]);
    expect(again.requests_withdrawn).toEqual([]);
    expect(await requests(db)).toEqual([waiting]);
  });

  it("submits a merged removal, but not of a page made here", async () => {
    const db = await database();
    await importPages(db, { dryRun: false, estate: ESTATE });
    await asEditor(
      db,
      sql`insert into content_pages (url, slug, title, visibility, body_markdown)
          values ('/made-here', 'made-here', 'Made here', 'public', 'Hello')`,
    );
    const estate = {
      ...ESTATE,
      pages: ESTATE.pages.filter((p) => p.url !== "/money/get-a-refund"),
    };
    const report = await importPages(db, { dryRun: false, estate });
    expect(report.submitted_for_review.removals).toEqual([
      "/money/get-a-refund",
    ]);
    expect(report.only_here.pages.toSorted()).toEqual([
      "/made-here",
      "/money/get-a-refund",
    ]);
    expect(await requests(db)).toMatchObject([
      { url: "/money/get-a-refund", kind: "removal", status: "submitted" },
    ]);
    expect(await stored(db, "/money/get-a-refund")).toBeDefined();
  });

  it("does not ask again after a rejection until the markdown changes again", async () => {
    const db = await database();
    await importPages(db, { dryRun: false, estate: ESTATE });
    const hidden = edited("/money/pay-tax", { visibility: "preview" });
    await importPages(db, { dryRun: false, estate: hidden });
    await db.execute(sql`update page_revisions set status = 'rejected'`);

    const after = await importPages(db, { dryRun: false, estate: hidden });
    expect(after.submitted_for_review.visibility).toEqual([]);
    expect(after.visibility_kept).toHaveLength(1);

    await importPages(db, { dryRun: false, estate: ESTATE });
    const later = await importPages(db, { dryRun: false, estate: hidden });
    expect(later.submitted_for_review.visibility).toEqual(["/money/pay-tax"]);
  });

  it("keeps a waiting request when it updates the page's content", async () => {
    const db = await database();
    await importPages(db, { dryRun: false, estate: ESTATE });
    await importPages(db, {
      dryRun: false,
      estate: edited("/money/pay-tax", { visibility: "preview" }),
    });
    const report = await importPages(db, {
      dryRun: false,
      estate: edited("/money/pay-tax", {
        visibility: "preview",
        title: "New title",
      }),
    });
    expect(report.pages.updated).toEqual(["/money/pay-tax"]);
    expect(report.pending_changes_removed).toEqual([]);
    expect(await requests(db)).toMatchObject([
      { url: "/money/pay-tax", status: "submitted" },
    ]);
  });

  it("withdraws a request the markdown no longer makes", async () => {
    const db = await database();
    await importPages(db, { dryRun: false, estate: ESTATE });
    await importPages(db, {
      dryRun: false,
      estate: {
        ...ESTATE,
        pages: ESTATE.pages
          .filter((p) => p.url !== "/money/get-a-refund")
          .map((p) =>
            p.url === "/money/pay-tax" ? { ...p, visibility: "preview" } : p,
          ),
      },
    });
    const report = await importPages(db, { dryRun: false, estate: ESTATE });
    expect(report.requests_withdrawn).toEqual([
      "/money/get-a-refund",
      "/money/pay-tax",
    ]);
    expect(await requests(db)).toMatchObject([
      { url: "/money/get-a-refund", status: "discarded" },
      { url: "/money/pay-tax", status: "discarded" },
    ]);
  });

  it("replaces a waiting request when the markdown asks for another visibility", async () => {
    const db = await database();
    await importPages(db, { dryRun: false, estate: ESTATE });
    for (const visibility of ["preview", "draft"] as const)
      await importPages(db, {
        dryRun: false,
        estate: edited("/money/pay-tax", { visibility }),
      });
    expect(await requests(db)).toMatchObject([
      { kind: "visibility", status: "discarded", visibility: "preview" },
      { kind: "visibility", status: "submitted", visibility: "draft" },
    ]);
  });

  it.each(["waiting", "rejected"])(
    "asks for the visibility of a page that comes back while its removal is %s",
    async (removal) => {
      const db = await database();
      await importPages(db, { dryRun: false, estate: ESTATE });
      const without = {
        ...ESTATE,
        pages: ESTATE.pages.filter((p) => p.url !== "/money/pay-tax/start"),
      };
      await importPages(db, { dryRun: false, estate: without });
      if (removal === "rejected") {
        await db.execute(sql`update page_revisions set status = 'rejected'`);
        const again = await importPages(db, { dryRun: false, estate: without });
        expect(again.submitted_for_review.removals).toEqual([]);
      }

      await importPages(db, {
        dryRun: false,
        estate: edited("/money/pay-tax/start", { visibility: "preview" }),
      });
      expect(await requests(db)).toMatchObject([
        {
          kind: "removal",
          status: removal === "rejected" ? "rejected" : "discarded",
        },
        { kind: "visibility", status: "submitted", visibility: "preview" },
      ]);
    },
  );

  it("never asks to remove a page made here at the address of one it wrote", async () => {
    const db = await database();
    await importPages(db, { dryRun: false, estate: ESTATE });
    await asEditor(
      db,
      sql`delete from content_pages where url = '/money/get-a-refund'`,
    );
    await asEditor(
      db,
      sql`insert into content_pages (url, slug, title, visibility, body_markdown)
          values ('/money/get-a-refund', 'get-a-refund', 'Made here', 'draft', 'Hello')`,
    );
    const report = await importPages(db, {
      dryRun: false,
      estate: {
        ...ESTATE,
        pages: ESTATE.pages.filter((p) => p.url !== "/money/get-a-refund"),
      },
    });
    expect(report.submitted_for_review.removals).toEqual([]);
    expect(report.only_here.pages).toEqual(["/money/get-a-refund"]);
    expect(await requests(db)).toEqual([]);
  });

  it("withdraws a removal when its address comes back, though the page was moved", async () => {
    const db = await database();
    await importPages(db, { dryRun: false, estate: ESTATE });
    const without = {
      ...ESTATE,
      pages: ESTATE.pages.filter((p) => p.url !== "/money/get-a-refund"),
    };
    await importPages(db, { dryRun: false, estate: without });
    await asEditor(
      db,
      sql`update content_pages set url = '/money/refunds', slug = 'refunds'
           where url = '/money/get-a-refund'`,
    );
    // Moving the page does not settle the removal while the markdown lacks it.
    const moved = await importPages(db, { dryRun: false, estate: without });
    expect(moved.requests_withdrawn).toEqual([]);

    const report = await importPages(db, { dryRun: false, estate: ESTATE });
    expect(report.pages.created).toEqual(["/money/get-a-refund"]);
    expect(report.requests_withdrawn).toEqual(["/money/refunds"]);
    expect(await requests(db)).toMatchObject([
      { url: "/money/refunds", kind: "removal", status: "discarded" },
    ]);
  });

  it("replaces an editor's open change with its request, and names the page", async () => {
    const db = await database();
    await importPages(db, { dryRun: false, estate: ESTATE });
    await revise(db, "/money/pay-tax", "draft");
    const report = await importPages(db, {
      dryRun: false,
      estate: edited("/money/pay-tax", { visibility: "preview" }),
    });
    expect(report.pending_changes_removed).toEqual(["/money/pay-tax"]);
    expect(await requests(db)).toMatchObject([{ kind: "visibility" }]);
  });

  it("writes nothing on a second run", async () => {
    const db = await database();
    const estate = edited("/money/pay-tax", {
      title: "New title",
      // jsonb stores keys in its own order.
      frontmatter: { stage: "alpha", lede: "Pay", service_type: "digital" },
    });
    await importPages(db, { dryRun: false, estate });
    const before = await events(db);
    const report = await importPages(db, { dryRun: false, estate });
    expect(report.pages).toEqual({ created: [], updated: [], unchanged: 3 });
    expect(await events(db)).toBe(before);
  });

  it("finds nothing to do in a database loaded from this build's estate", async () => {
    const db = await database(BUILD_ESTATE);
    const report = await importPages(db, { dryRun: true });
    expect(report.pages.created).toEqual([]);
    expect(report.pages.updated).toEqual([]);
    expect(report.categories.updated).toEqual([]);
  });

  it("reports the same on a dry run, and writes nothing", async () => {
    const db = await database();
    await revise(db, "/money/pay-tax", "draft");
    const estate = edited("/money/pay-tax", { title: "New title" });
    estate.pages.push(page("/money/new"));
    const before = await events(db);

    const dry = await importPages(db, { dryRun: true, estate });

    expect((await stored(db, "/money/pay-tax"))!.title).toBe(
      "Title of /money/pay-tax",
    );
    expect(await stored(db, "/money/new")).toBeUndefined();
    expect(await revisions(db)).toHaveLength(1);
    expect(await events(db)).toBe(before);
    const real = await importPages(db, { dryRun: false, estate });
    expect({ ...dry, dry_run: false }).toEqual(real);
  });

  it("leaves the database as it was when it fails part-way", async () => {
    const db = await database();
    const estate = edited("/money/get-a-refund", { title: "New title" });
    // Written after the update above, and too long for its column.
    estate.pages.push(page("/money/new", { title: "x".repeat(301) }));
    const before = await events(db);
    await expect(importPages(db, { dryRun: false, estate })).rejects.toThrow();
    expect((await stored(db, "/money/get-a-refund"))!.title).toBe(
      "Title of /money/get-a-refund",
    );
    expect(await events(db)).toBe(before);
  });
});
