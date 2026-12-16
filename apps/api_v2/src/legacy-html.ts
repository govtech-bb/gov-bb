/**
 * Raw HTML left in page bodies (#4312). Landing will escape it (#3609), so
 * every deployed database must hold none first; the editor re-saves the pages
 * this lists (#4313), since only the editor writes there (ADR 0129).
 */
import { parseContentMarkdown } from "@govtech-bb/govbbmarkd";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "./db";

/** One raw HTML node: where it starts, and its first line. */
export interface RawHtml {
  readonly line: number;
  readonly column: number;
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
        html: (node.value.split("\n")[0] ?? "").slice(0, 120),
      });
    }
    if ("children" in node) node.children.forEach(visit);
  };
  visit(root);
  return found;
}

/** A raw HTML node in a live body (`live`) or an open revision's body. */
export interface LegacyHtml extends RawHtml {
  readonly url: string;
  readonly visibility: string;
  readonly source: "live" | "draft" | "submitted";
  readonly revision_id: string | null;
}

const Row = z.object({
  url: z.string(),
  visibility: z.string(),
  source: z.enum(["live", "draft", "submitted"]),
  revision_id: z.string().nullable(),
  body: z.string(),
});

/** Every live body and open revision holding raw HTML, read in one read-only transaction. */
export async function listLegacyHtml(db: Database): Promise<LegacyHtml[]> {
  const rows = await db.transaction(
    async (tx) =>
      (
        await tx.execute(sql`
          select url, visibility::text, 'live' as source, null as revision_id,
            body_markdown as body
          from content_pages
          union all
          select p.url, p.visibility::text, r.status, r.id::text,
            coalesce(r.fields->>'body_markdown', '')
          from page_revisions r join content_pages p on p.id = r.page_id
          where r.status in ('draft', 'submitted')
          order by url, source`)
      ).rows,
    { accessMode: "read only" },
  );
  return z
    .array(Row)
    .parse(rows)
    .flatMap(({ body, ...where }) =>
      findRawHtml(body).map((html) => ({ ...where, ...html })),
    );
}
