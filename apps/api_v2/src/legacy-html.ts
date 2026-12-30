/**
 * Raw HTML left in page bodies (#4312). Landing will escape it (#3609), so
 * every deployed database must hold none first; the editor re-saves the pages
 * this lists (#4313), since only the editor writes there (ADR 0129).
 */
import { parseContentMarkdown } from "@govtech-bb/govbbmarkd";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "./db";
import { OPEN_REVISION_STATUSES } from "./modules/page";

/** One raw HTML node, which may be a whole block of lines: where it starts and ends, and its first line. */
export interface RawHtml {
  readonly line: number;
  readonly column: number;
  readonly end_line: number;
  readonly html: string;
}

type Root = ReturnType<typeof parseContentMarkdown>["root"];
type Node = Root | Root["children"][number];

/** Raw HTML nodes in a body, as govbbmarkd parses it; code and `<` in text are not HTML. */
export function findRawHtml(body: string): RawHtml[] {
  const { root } = parseContentMarkdown(body, { frontmatter: false });
  const found: RawHtml[] = [];
  const visit = (node: Node) => {
    if (node.type === "html") {
      found.push({
        line: node.position?.start.line ?? 0,
        column: node.position?.start.column ?? 0,
        end_line: node.position?.end.line ?? 0,
        html: (node.value.split("\n")[0] ?? "").slice(0, 120),
      });
    }
    if ("children" in node) node.children.forEach(visit);
  };
  visit(root);
  return found;
}

/** A raw HTML node in a live body (`live`) or a revision that can still be published. */
export interface LegacyHtml extends RawHtml {
  readonly url: string;
  readonly visibility: string;
  readonly source: "live" | "draft" | "submitted" | "rejected";
  readonly revision_id: string | null;
}

const Row = z.object({
  url: z.string(),
  visibility: z.string(),
  source: z.enum(["live", "draft", "submitted", "rejected"]),
  revision_id: z.string().nullable(),
  body: z.string(),
});

/** What a check read: how many bodies, and the raw HTML found in them. */
export interface LegacyHtmlScan {
  readonly bodies: number;
  readonly found: LegacyHtml[];
}

/**
 * Every live body and revision holding raw HTML, read in one read-only
 * transaction. Revisions are the open ones, and a rejected one the editor
 * still offers (the rule in `PostgresPages.editorSnapshot`), since it can be
 * submitted again as it is.
 */
export async function listLegacyHtml(db: Database): Promise<LegacyHtmlScan> {
  const rows = await db.transaction(
    async (tx) =>
      (
        await tx.execute(sql`
          select url, visibility::text, 'live' as source, null as revision_id,
            body_markdown as body
          from content_pages
          union all
          select * from (
            -- One revision per page, chosen as the editor chooses it: an open
            -- one first, then the last decided rejection.
            select distinct on (r.page_id) p.url, p.visibility::text, r.status,
              r.id::text, coalesce(r.fields->>'body_markdown', '')
            from page_revisions r join content_pages p on p.id = r.page_id
            -- An import's request (#4570) publishes no body.
            where r.kind = 'edit' and (r.status in ${OPEN_REVISION_STATUSES}
              or (r.status = 'rejected'
                and r.live_updated_at = p.updated_at
                and not exists (select 1 from page_revisions newer
                  where newer.page_id = p.id and newer.created_at > r.created_at)))
            order by r.page_id, r.status = 'rejected', r.decided_at desc
          ) as offered
          order by url, source`)
      ).rows,
    { accessMode: "read only" },
  );
  const bodies = z.array(Row).parse(rows);
  return {
    bodies: bodies.length,
    found: bodies.flatMap(({ body, ...where }) =>
      findRawHtml(body).map((html) => ({ ...where, ...html })),
    ),
  };
}

/**
 * What the command prints, one string per line, and its exit code: 0 when nothing is found, 1 when something is.
 * It says how many bodies it read, since an empty database also finds nothing.
 */
export function report(
  { bodies, found }: LegacyHtmlScan,
  { json }: { readonly json: boolean },
): { out: string[]; code: 0 | 1 } {
  const pages = new Set(found.map((item) => item.url)).size;
  const code = found.length ? 1 : 0;
  if (json) return { out: [JSON.stringify({ bodies, pages, found })], code };
  const out = found.map((item) => {
    const source =
      item.source === "live"
        ? "live"
        : `${item.source} revision ${item.revision_id}`;
    const lines =
      item.end_line > item.line
        ? `lines ${item.line}-${item.end_line}`
        : `line ${item.line}`;
    return `${item.url} (${item.visibility}, ${source}) ${lines}: ${item.html}`;
  });
  out.push(
    `${found.length} raw HTML nodes in ${pages} pages, from ${bodies} bodies read`,
  );
  return { out, code };
}
