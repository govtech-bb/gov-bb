import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Database } from "./db";
import { findRawHtml, listLegacyHtml } from "./legacy-html";
import { createTestDb } from "./test-db";

describe("findRawHtml", () => {
  it("finds line breaks, Start markers, highlights and comments", () => {
    const body = [
      "One<br>two",
      "",
      '<a data-start-link href="/x/start">Start now</a>',
      "",
      "<highlights>",
      '<highlight title="Water">Store water</highlight>',
      "</highlights>",
      "",
      "<!-- note -->",
    ].join("\n");
    expect(findRawHtml(body)).toEqual([
      { line: 1, column: 4, html: "<br>" },
      { line: 3, column: 1, html: '<a data-start-link href="/x/start">' },
      { line: 3, column: 45, html: "</a>" },
      { line: 5, column: 1, html: "<highlights>" },
      { line: 9, column: 1, html: "<!-- note -->" },
    ]);
  });

  it("ignores text that only looks like HTML", () => {
    const body = [
      "5 < 6, and `<br>` in code.",
      "",
      "```",
      "<br>",
      "```",
      "",
      '::::highlights\n:::highlight{title="Water"}\nStore water\n:::\n::::',
      "",
      ':::action{target="form"}\nStart now\n:::',
      "",
      "A hard break\\",
      "next line",
    ].join("\n");
    expect(findRawHtml(body)).toEqual([]);
  });
});

const PAGE_A = "aaaaaaaa-0000-4000-8000-000000000001";
const PAGE_B = "aaaaaaaa-0000-4000-8000-000000000002";
const PAGE_C = "aaaaaaaa-0000-4000-8000-000000000003";
const REVISION = "bbbbbbbb-0000-4000-8000-000000000001";
const CLOSED = "bbbbbbbb-0000-4000-8000-000000000002";

const page = (id: string, url: string, visibility: string, body: string) =>
  sql`insert into content_pages (id, url, slug, title, visibility, body_markdown)
    values (${id}, ${url}, ${url.slice(1)}, 'Title', ${visibility}, ${body})`;

const revision = (id: string, pageId: string, status: string, body: string) =>
  sql`insert into page_revisions (id, page_id, status, fields, live_updated_at, created_by, contributors)
    values (${id}, ${pageId}, ${status},
      ${JSON.stringify({ body_markdown: body })}::jsonb, now(), 'editor-test', array['editor-test'])`;

async function estate(db: Database) {
  await db.execute(page(PAGE_A, "/a", "public", "Clean\\\nbody"));
  await db.execute(page(PAGE_B, "/b", "preview", "Old<br>break"));
  await db.execute(page(PAGE_C, "/c", "draft", "<!-- todo -->"));
  await db.execute(revision(REVISION, PAGE_A, "submitted", "New<br>break"));
  await db.execute(revision(CLOSED, PAGE_B, "published", "Was<br>here"));
}

describe("listLegacyHtml", () => {
  it("lists raw HTML in every live body and every open revision", async () => {
    const { db, close } = await createTestDb();
    try {
      await estate(db);
      expect(await listLegacyHtml(db)).toEqual([
        {
          url: "/a",
          visibility: "public",
          source: "submitted",
          revision_id: REVISION,
          line: 1,
          column: 4,
          html: "<br>",
        },
        {
          url: "/b",
          visibility: "preview",
          source: "live",
          revision_id: null,
          line: 1,
          column: 4,
          html: "<br>",
        },
        {
          url: "/c",
          visibility: "draft",
          source: "live",
          revision_id: null,
          line: 1,
          column: 1,
          html: "<!-- todo -->",
        },
      ]);
    } finally {
      await close();
    }
  });

  it("finds nothing in a clean database", async () => {
    const { db, close } = await createTestDb();
    try {
      await db.execute(page(PAGE_A, "/a", "public", "Clean\\\nbody"));
      expect(await listLegacyHtml(db)).toEqual([]);
    } finally {
      await close();
    }
  });

  it("changes nothing", async () => {
    const { db, close } = await createTestDb();
    try {
      await estate(db);
      const snapshot = async () =>
        (
          await db.execute(sql`select
            (select count(*) from change_events) as events,
            (select json_agg(p order by p.id) from content_pages p) as pages,
            (select json_agg(r order by r.id) from page_revisions r) as revisions`)
        ).rows;
      const before = await snapshot();
      await listLegacyHtml(db);
      expect(await snapshot()).toEqual(before);
    } finally {
      await close();
    }
  });
});
