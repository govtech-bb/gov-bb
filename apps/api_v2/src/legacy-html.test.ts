import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { Database } from "./db";
import {
  findRawHtml,
  listLegacyHtml,
  report,
  type LegacyHtml,
} from "./legacy-html";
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
      { line: 1, column: 4, end_line: 1, html: "<br>" },
      {
        line: 3,
        column: 1,
        end_line: 3,
        html: '<a data-start-link href="/x/start">',
      },
      { line: 3, column: 45, end_line: 3, html: "</a>" },
      { line: 5, column: 1, end_line: 7, html: "<highlights>" },
      { line: 9, column: 1, end_line: 9, html: "<!-- note -->" },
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

const pageId = (n: number) => `aaaaaaaa-0000-4000-8000-00000000000${n}`;
const revisionId = (n: number) => `bbbbbbbb-0000-4000-8000-00000000000${n}`;

const page = (n: number, visibility: string, body: string) =>
  sql`insert into content_pages (id, url, slug, title, visibility, body_markdown)
    values (${pageId(n)}, ${`/p${n}`}, ${`p${n}`}, 'Title', ${visibility}, ${body})`;

/** A revision saved over its page's current version, or over an older one when `stale`. */
const revision = (n: number, status: string, body: string, stale = false) =>
  sql`insert into page_revisions (id, page_id, status, fields, live_updated_at, created_by, contributors)
    select ${revisionId(n)}, id, ${status}, ${JSON.stringify({ body_markdown: body })}::jsonb,
      ${stale ? sql`updated_at - interval '1 day'` : sql`updated_at`},
      'editor-test', array['editor-test']
    from content_pages where id = ${pageId(n)}`;

const CLEAN = "Clean\\\nbody";
const DISCARDED = "bbbbbbbb-0000-4000-8000-000000000099";

async function estate(db: Database) {
  await db.execute(page(1, "public", "Live<br>break"));
  await db.execute(page(2, "preview", "<!-- todo -->"));
  await db.execute(page(3, "draft", "Draft<br>page"));
  // One revision per page: a page has at most one open revision.
  for (const n of [4, 5, 6, 7, 8]) await db.execute(page(n, "public", CLEAN));
  await db.execute(revision(4, "draft", "Draft<br>revision"));
  await db.execute(revision(5, "submitted", "Submitted<br>revision"));
  await db.execute(revision(6, "rejected", "Rejected<br>revision"));
  await db.execute(revision(7, "rejected", "Stale<br>rejection", true));
  await db.execute(revision(8, "published", "Published<br>revision"));
  // A rejection followed by a draft that was then discarded: the editor no longer offers either.
  await db.execute(page(9, "public", CLEAN));
  await db.execute(revision(9, "rejected", "Superseded<br>rejection"));
  await db.execute(
    sql`insert into page_revisions (id, page_id, status, fields, live_updated_at, created_by, contributors, created_at)
      select ${DISCARDED}, page_id, 'discarded', ${JSON.stringify({ body_markdown: "Discarded<br>draft" })}::jsonb,
        live_updated_at, 'editor-test', array['editor-test'], created_at + interval '1 second'
      from page_revisions where id = ${revisionId(9)}`,
  );
}

const found = (
  n: number,
  visibility: string,
  source: string,
  revision: boolean,
  html = "<br>",
) => ({
  url: `/p${n}`,
  visibility,
  source,
  revision_id: revision ? revisionId(n) : null,
  line: 1,
  end_line: 1,
  html,
});

describe("listLegacyHtml", () => {
  it("lists live bodies, open revisions and a rejection the editor still offers", async () => {
    const { db, close } = await createTestDb();
    try {
      await estate(db);
      const { bodies, found: listed } = await listLegacyHtml(db);
      // 9 live bodies, and the revisions of pages 4, 5 and 6.
      expect(bodies).toBe(12);
      expect(listed.map(({ column: _, ...rest }) => rest)).toEqual([
        found(1, "public", "live", false),
        found(2, "preview", "live", false, "<!-- todo -->"),
        found(3, "draft", "live", false),
        found(4, "public", "draft", true),
        found(5, "public", "submitted", true),
        found(6, "public", "rejected", true),
      ]);
    } finally {
      await close();
    }
  });

  it("reads only the revision the editor offers for each page, even when revisions tie", async () => {
    const { db, close } = await createTestDb();
    const tied = (
      id: string,
      n: number,
      status: string,
      body: string,
      decided: string | null,
    ) =>
      sql`insert into page_revisions (id, page_id, status, fields, live_updated_at,
          created_by, contributors, created_at, decided_at)
        select ${id}, id, ${status}, ${JSON.stringify({ body_markdown: body })}::jsonb,
          updated_at, 'editor-test', array['editor-test'],
          '2026-12-01T00:00:00Z', ${decided}::timestamptz
        from content_pages where id = ${pageId(n)}`;
    try {
      for (const n of [1, 2]) await db.execute(page(n, "public", CLEAN));
      // An open draft wins over a rejection made at the same moment.
      await db.execute(tied(revisionId(1), 1, "draft", "Clean draft", null));
      await db.execute(
        tied(
          revisionId(2),
          1,
          "rejected",
          "Old<br>rejection",
          "2026-12-02T00:00:00Z",
        ),
      );
      // Of two rejections made at the same moment, the last decided wins.
      await db.execute(
        tied(
          revisionId(3),
          2,
          "rejected",
          "Earlier<br>decision",
          "2026-12-02T00:00:00Z",
        ),
      );
      await db.execute(
        tied(
          revisionId(4),
          2,
          "rejected",
          "Later decision",
          "2026-12-03T00:00:00Z",
        ),
      );
      expect((await listLegacyHtml(db)).found).toEqual([]);
    } finally {
      await close();
    }
  });

  it("skips the deploy import's request, which publishes no body", async () => {
    const { db, close } = await createTestDb();
    try {
      await db.execute(page(1, "public", CLEAN));
      await db.execute(revision(1, "submitted", "Copied<br>body"));
      await db.execute(sql`update page_revisions set kind = 'removal'`);
      expect(await listLegacyHtml(db)).toEqual({ bodies: 1, found: [] });
    } finally {
      await close();
    }
  });

  it("finds nothing in a clean database", async () => {
    const { db, close } = await createTestDb();
    try {
      await db.execute(page(1, "public", CLEAN));
      expect(await listLegacyHtml(db)).toEqual({ bodies: 1, found: [] });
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

  it("reads in a transaction that refuses writes", async () => {
    const { db, close } = await createTestDb();
    try {
      await estate(db);
      const transaction = db.transaction.bind(db);
      let refused: unknown;
      // Writes inside listLegacyHtml's own transaction, after its read.
      vi.spyOn(db, "transaction").mockImplementation((read, config) =>
        transaction(async (tx) => {
          const rows = await read(tx);
          refused = await tx
            .execute(sql`update content_pages set title = 'Changed'`)
            .then(
              () => null,
              (error: unknown) => error,
            );
          return rows;
        }, config),
      );
      await listLegacyHtml(db);
      expect(refused).toMatchObject({ cause: { code: "25006" } });
    } finally {
      await close();
    }
  });
});

const item = (
  url: string,
  overrides: Partial<LegacyHtml> = {},
): LegacyHtml => ({
  url,
  visibility: "public",
  source: "live",
  revision_id: null,
  line: 1,
  column: 1,
  end_line: 1,
  html: "<br>",
  ...overrides,
});

describe("report", () => {
  it("exits 0 when nothing is found", () => {
    expect(report({ bodies: 4, found: [] }, { json: false })).toEqual({
      out: ["0 raw HTML nodes in 0 pages, from 4 bodies read"],
      code: 0,
    });
    expect(report({ bodies: 4, found: [] }, { json: true }).code).toBe(0);
  });

  it("lists each node and exits 1 when something is found", () => {
    const found = [
      item("/a"),
      item("/a", { line: 5, end_line: 9, html: "<highlights>" }),
      item("/b", {
        visibility: "preview",
        source: "rejected",
        revision_id: "r1",
        line: 3,
        end_line: 3,
      }),
    ];
    expect(report({ bodies: 4, found }, { json: false })).toEqual({
      out: [
        "/a (public, live) line 1: <br>",
        "/a (public, live) lines 5-9: <highlights>",
        "/b (preview, rejected revision r1) line 3: <br>",
        "3 raw HTML nodes in 2 pages, from 4 bodies read",
      ],
      code: 1,
    });
  });

  it("prints one JSON line with the body and page counts and every node", () => {
    const found = [item("/a"), item("/a", { line: 2, end_line: 2 })];
    const { out, code } = report({ bodies: 4, found }, { json: true });
    expect(code).toBe(1);
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0] ?? "")).toEqual({ bodies: 4, pages: 1, found });
  });
});
