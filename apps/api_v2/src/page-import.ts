/**
 * Writes the merged markdown (`seed-data/estate.json`) into a database that
 * already has content. `import-pages` runs it in sandbox and staging, whose
 * landing reads api_v2 while content is still written as markdown PRs; it
 * goes once prod's content is in api_v2 (ADR 0129, #4556).
 *
 * The markdown wins: a page or category that differs from it is replaced,
 * even one an editor changed, and the page's pending change goes with it.
 * Two things are left alone and reported: the visibility of a page already
 * here, because the estate's import applied `service_status` to it (ADR
 * 0110), and what only this database has. Nothing is deleted.
 */

import { isDeepStrictEqual } from "node:util";
import { and, eq, inArray, sql, TransactionRollbackError } from "drizzle-orm";
import { PostgresPages, writeSearchChunks } from "./adapters/postgres-pages";
import { CONTENT_LOCK_KEY } from "./adapters/postgres-transaction";
import {
  byString,
  parentsFirst,
  readCategories,
  readPages,
} from "./content-copy";
import type { Database } from "./db";
import {
  OPEN_REVISION_STATUSES,
  type PageId,
  type Visibility,
} from "./modules/page";
import { chunkMarkdown } from "./modules/search-text";
import { categories, contentPages, pageRevisions } from "./schema";
import { ESTATE, ESTATE_SOURCE, type SeedEstate } from "./seed-data";

/** What an import wrote, or would have written on a dry run. */
export type PageImportReport = {
  /** sha1 of the build's estate (`ESTATE_SOURCE`). */
  source: string;
  dry_run: boolean;
  /** Category slugs. */
  categories: { created: string[]; updated: string[]; unchanged: number };
  /** Page urls. */
  pages: { created: string[]; updated: string[]; unchanged: number };
  /** The updated pages that a person had changed here. */
  edited_here: string[];
  /** The updated pages whose draft, submitted or rejected change was removed. */
  pending_changes_removed: string[];
  /** Pages whose visibility here is not the markdown's. */
  visibility_kept: { url: string; here: Visibility; markdown: Visibility }[];
  /** What the markdown does not have: made here, or since moved or removed. */
  only_here: { pages: string[]; categories: string[] };
};

/** In one transaction, so a failure leaves the database as it was. */
export async function importPages(
  db: Database,
  { dryRun, estate = ESTATE }: { dryRun: boolean; estate?: SeedEstate },
): Promise<PageImportReport> {
  const report: PageImportReport = {
    source: ESTATE_SOURCE,
    dry_run: dryRun,
    categories: { created: [], updated: [], unchanged: 0 },
    pages: { created: [], updated: [], unchanged: 0 },
    edited_here: [],
    pending_changes_removed: [],
    visibility_kept: [],
    only_here: { pages: [], categories: [] },
  };
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${CONTENT_LOCK_KEY})`);
      await tx.execute(
        sql`lock table content_pages in share row exclusive mode`,
      );
      await importCategories(tx, estate, report);
      await importEstatePages(tx, estate, report);
      if (dryRun) tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
  return report;
}

async function importCategories(
  tx: Database,
  estate: SeedEstate,
  report: PageImportReport,
): Promise<void> {
  const stored = new Map((await readCategories(tx)).map((c) => [c.slug, c]));
  const ids = new Map([...stored].map(([slug, c]) => [slug, c.id]));
  for (const category of parentsFirst(
    estate.categories,
    (c) => c.slug,
    (c) => c.parent,
    byString((c) => c.slug),
  )) {
    const { slug, parent, ...fields } = category;
    const values = { ...fields, parentId: parent ? ids.get(parent)! : null };
    const have = stored.get(slug);
    if (!have) {
      const [row] = await tx
        .insert(categories)
        .values({ slug, ...values })
        .returning({ id: categories.id });
      ids.set(slug, row!.id);
      report.categories.created.push(slug);
    } else if (isDeepStrictEqual(have, { id: have.id, ...category })) {
      report.categories.unchanged += 1;
    } else {
      await tx.update(categories).set(values).where(eq(categories.id, have.id));
      report.categories.updated.push(slug);
    }
  }
  const wanted = new Set(estate.categories.map((c) => c.slug));
  report.only_here.categories = [...stored.keys()]
    .filter((slug) => !wanted.has(slug))
    .sort();
}

async function importEstatePages(
  tx: Database,
  estate: SeedEstate,
  report: PageImportReport,
): Promise<void> {
  const categoryIds = new Map(
    (await readCategories(tx)).map((c) => [c.slug, c.id]),
  );
  const stored = new Map((await readPages(tx)).map((p) => [p.url, p]));
  const ids = new Map([...stored].map(([url, p]) => [url, p.id as PageId]));
  const edited = new Set(
    (
      await tx.execute<{ id: string }>(
        sql`select distinct entity_id as id from change_events
             where entity_kind = 'content_page' and actor <> 'system'`,
      )
    ).rows.map((row) => row.id),
  );

  // Parents first: a sub-page needs its parent's id, and its category.
  for (const page of parentsFirst(
    estate.pages,
    (p) => p.url,
    (p) => p.parent,
    byString((p) => p.url),
  )) {
    if (page.category !== null && !categoryIds.has(page.category)) {
      throw new Error(
        `${page.url} is filed under ${page.category}, which is not a category`,
      );
    }
    const have = stored.get(page.url);
    const visibility = have?.visibility ?? page.visibility;
    // As the seed does: a public page the markdown does not date is dated
    // now. One already here keeps the date it has.
    const publishedAt = page.published_at
      ? new Date(page.published_at)
      : have?.published_at
        ? new Date(have.published_at)
        : visibility === "public"
          ? new Date()
          : null;
    const slug = page.url.split("/").at(-1) ?? "";
    const values = {
      slug,
      categoryId: page.category ? categoryIds.get(page.category)! : null,
      parentId: page.parent ? ids.get(page.parent)! : null,
      title: page.title,
      description: page.description,
      visibility,
      formId: page.form_id,
      bodyMarkdown: page.body_markdown,
      frontmatter: page.frontmatter,
      publishedAt,
    };

    if (!have) {
      const [row] = await tx
        .insert(contentPages)
        .values({ url: page.url, ...values })
        .returning({ id: contentPages.id });
      const id = row!.id;
      ids.set(page.url, id);
      await writeSearchChunks(tx, id, chunkMarkdown(page.body_markdown));
      // A redirect is read before a page, so one left here would hide it.
      const pages = new PostgresPages(tx);
      const reachable = await pages.publicPagesInSubtree(id);
      if (!reachable.ok) throw reachable.error;
      for (const { url } of reachable.value) {
        const cleared = await pages.removePageRedirectAt(url);
        if (!cleared.ok) throw cleared.error;
      }
      report.pages.created.push(page.url);
      continue;
    }

    if (have.visibility !== page.visibility) {
      report.visibility_kept.push({
        url: page.url,
        here: have.visibility,
        markdown: page.visibility,
      });
    }
    const { content_slug: _notStored, ...fields } = page;
    const wanted = {
      ...fields,
      id: have.id,
      slug,
      visibility,
      published_at: publishedAt?.toISOString() ?? null,
    };
    // Not by JSON text: jsonb gives the frontmatter's keys its own order.
    if (isDeepStrictEqual(have, wanted)) {
      report.pages.unchanged += 1;
      continue;
    }
    const id = have.id as PageId;
    await tx.update(contentPages).set(values).where(eq(contentPages.id, id));
    if (have.body_markdown !== page.body_markdown) {
      await writeSearchChunks(tx, id, chunkMarkdown(page.body_markdown));
    }
    // A change made over the old text must not be published over the new. A
    // rejected one goes too: the editor shows it again without the draft.
    const removed = await tx
      .delete(pageRevisions)
      .where(
        and(
          eq(pageRevisions.pageId, id),
          inArray(pageRevisions.status, [
            ...OPEN_REVISION_STATUSES,
            "rejected",
          ]),
        ),
      )
      .returning({ id: pageRevisions.id });
    if (removed.length > 0) report.pending_changes_removed.push(page.url);
    if (edited.has(id)) report.edited_here.push(page.url);
    report.pages.updated.push(page.url);
  }
  const wanted = new Set<string>(estate.pages.map((p) => p.url));
  report.only_here.pages = [...stored.keys()].filter((url) => !wanted.has(url));
}
