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
 * 0110), and what only this database has. Where a merged PR changed a
 * page's visibility or removed the page since the last import, that is
 * submitted for an approver to decide (#4570). Nothing is deleted.
 */

import { isDeepStrictEqual } from "node:util";
import {
  and,
  eq,
  inArray,
  ne,
  sql,
  TransactionRollbackError,
} from "drizzle-orm";
import {
  PostgresPages,
  toDocument,
  writeSearchChunks,
} from "./adapters/postgres-pages";
import { CONTENT_LOCK_KEY } from "./adapters/postgres-transaction";
import {
  byString,
  parentsFirst,
  readCategories,
  readPages,
} from "./content-copy";
import type { Database } from "./db";
import {
  fieldsOf,
  OPEN_REVISION_STATUSES,
  type PageId,
  type Visibility,
} from "./modules/page";
import { chunkMarkdown } from "./modules/search-text";
import {
  categories,
  contentPages,
  markdownPages,
  pageRevisions,
} from "./schema";
import { ESTATE, ESTATE_SOURCE, type SeedEstate } from "./seed-data";

/** The user every change no employee made is recorded against. */
const SYSTEM = "system";

/** What an import wrote, or would have written on a dry run. */
export type PageImportReport = {
  /** sha1 of the build's estate (`ESTATE_SOURCE`). */
  source: string;
  dry_run: boolean;
  /** Category slugs. */
  categories: { created: string[]; updated: string[]; unchanged: number };
  /** Page urls. */
  pages: { created: string[]; updated: string[]; unchanged: number };
  /**
   * The created and updated pages where a person made the last change here:
   * an edit that was replaced, or a page they deleted or moved away.
   */
  edited_here: string[];
  /** Pages whose draft, submitted or rejected change was removed, by an update or a request. */
  pending_changes_removed: string[];
  /** Pages whose visibility here is not the markdown's. */
  visibility_kept: { url: string; here: Visibility; markdown: Visibility }[];
  /** What the markdown does not have: made here, or since moved or removed. */
  only_here: { pages: string[]; categories: string[] };
  /** Page urls whose visibility change or removal now waits for an approver. */
  submitted_for_review: { visibility: string[]; removals: string[] };
  /** Pages whose earlier request was withdrawn: the markdown changed again. */
  requests_withdrawn: string[];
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
    submitted_for_review: { visibility: [], removals: [] },
    requests_withdrawn: [],
  };
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${CONTENT_LOCK_KEY})`);
      await tx.execute(
        sql`lock table content_pages in share row exclusive mode`,
      );
      await importCategories(tx, estate, report);
      await importEstatePages(tx, estate, report);
      await requestReviews(tx, estate, report);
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
  const lastChangedByPerson = await urlsLastChangedByPerson(tx);
  const pages = new PostgresPages(tx);
  // A redirect is read before a page, so one left at a public page's address
  // would hide it.
  const clearRedirects = async (id: PageId) => {
    const reachable = await pages.publicPagesInSubtree(id);
    if (!reachable.ok) throw reachable.error;
    for (const { url } of reachable.value) {
      const cleared = await pages.removePageRedirectAt(url);
      if (!cleared.ok) throw cleared.error;
    }
  };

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
      await clearRedirects(id);
      if (lastChangedByPerson.has(page.url)) report.edited_here.push(page.url);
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
    // The key that moves sub-pages with their parent skips uncategorised ones.
    if (have.category === null && values.categoryId !== null) {
      const filed = await pages.fileUncategorisedBelow(id, values.categoryId);
      if (!filed.ok) throw filed.error;
    }
    // Out from under a hidden page, it can become public.
    if (have.parent !== page.parent) await clearRedirects(id);
    if (have.body_markdown !== page.body_markdown) {
      await writeSearchChunks(tx, id, chunkMarkdown(page.body_markdown));
    }
    // A change made over the old text must not be published over the new. A
    // rejected one goes too: the editor shows it again without the draft.
    await removePendingEdits(tx, id, page.url, report);
    if (lastChangedByPerson.has(page.url)) report.edited_here.push(page.url);
    report.pages.updated.push(page.url);
  }
  const wanted = new Set<string>(estate.pages.map((p) => p.url));
  report.only_here.pages = [...stored.keys()].filter((url) => !wanted.has(url));
}

/** Takes away a page's draft, submitted or rejected edit, not an import's request. */
async function removePendingEdits(
  tx: Database,
  id: PageId,
  url: string,
  report: PageImportReport,
): Promise<void> {
  const removed = await tx
    .delete(pageRevisions)
    .where(
      and(
        eq(pageRevisions.pageId, id),
        eq(pageRevisions.kind, "edit"),
        inArray(pageRevisions.status, [...OPEN_REVISION_STATUSES, "rejected"]),
      ),
    )
    .returning({ id: pageRevisions.id });
  if (removed.length > 0) report.pending_changes_removed.push(url);
}

/**
 * Submits what an approver decides: a page's visibility, or its removal,
 * where the markdown changed it since the last import. That is compared with
 * what the last import recorded, so a difference older than the first one is
 * left alone, and a request someone rejected is not made again. A page that
 * was not in the last import but is in this one has come back, or is new to
 * the markdown, so its visibility counts as changed. Only the page the last
 * import wrote is asked to go, not one since made here at its address. A
 * request the markdown no longer asks for is withdrawn.
 */
async function requestReviews(
  tx: Database,
  estate: SeedEstate,
  report: PageImportReport,
): Promise<void> {
  const before = new Map(
    (await tx.select().from(markdownPages)).map((p) => [p.url, p]),
  );
  const firstImport = before.size === 0;
  const now = new Map(estate.pages.map((p) => [p.url, p.visibility]));
  const requests = new Map(
    (
      await tx
        .select()
        .from(pageRevisions)
        .where(
          and(
            ne(pageRevisions.kind, "edit"),
            inArray(pageRevisions.status, OPEN_REVISION_STATUSES),
          ),
        )
    ).map((request) => [request.pageId, request]),
  );
  const pages = new PostgresPages(tx);
  const mark = async (id: string, status: "submitted" | "discarded") => {
    const marked = await pages.markRevision(id, {
      status,
      by: SYSTEM,
      at: new Date(),
    });
    if (!marked.ok) throw marked.error;
  };

  const stored = await tx.select().from(contentPages).orderBy(contentPages.url);
  for (const row of stored) {
    const { url } = row;
    const visibility = now.get(url);
    const kind = visibility === undefined ? "removal" : "visibility";
    const request = requests.get(row.id);
    // A removal is asked of the address it was made for, wherever the page is now.
    const asked =
      request?.kind === kind &&
      (kind === "removal"
        ? !now.has(request.fields.url)
        : request.fields.visibility === visibility);
    // What the markdown says differs from the page here, and it changed.
    const differs = visibility !== row.visibility;
    const last = before.get(url);
    const changed =
      kind === "removal"
        ? last?.pageId === row.id
        : !firstImport && last?.visibility !== visibility;

    if (request && !(asked && differs)) {
      await mark(request.id, "discarded");
      report.requests_withdrawn.push(url);
    }
    if (!differs || !changed || asked) continue;
    await removePendingEdits(tx, row.id, url, report);
    const live = toDocument(row);
    const written = await pages.writeRevision(row.id, {
      kind,
      fields: { ...fieldsOf(live), visibility: visibility ?? live.visibility },
      liveUpdatedAt: row.updatedAt,
      updatedAt: new Date(),
      createdBy: SYSTEM,
      contributors: [SYSTEM],
    });
    if (!written.ok) throw written.error;
    await mark(written.value.id, "submitted");
    report.submitted_for_review[
      kind === "removal" ? "removals" : "visibility"
    ].push(url);
  }

  await tx.delete(markdownPages);
  const written = stored.flatMap(({ id, url }) => {
    const visibility = now.get(url);
    return visibility === undefined ? [] : [{ url, pageId: id, visibility }];
  });
  if (written.length > 0) await tx.insert(markdownPages).values(written);
}

/**
 * The urls where the last change was a person's. For a page that has left
 * its url, that is whoever moved or deleted it. Review steps are left out:
 * their snapshot is a revision, and the live page did not change.
 */
async function urlsLastChangedByPerson(tx: Database): Promise<Set<string>> {
  const { rows } = await tx.execute<{ url: string }>(sql`
    with changes as (
      select snapshot->>'url' as url, occurred_at, event_order, version_no,
             coalesce(lead(actor) over (partition by entity_id order by version_no), actor) as last_actor
        from change_events
       where entity_kind = 'content_page' and snapshot->>'url' is not null
    ), latest as (
      select distinct on (url) url, last_actor from changes
       order by url, occurred_at desc, event_order desc nulls last, version_no desc
    )
    select url from latest where last_actor <> 'system'`);
  return new Set(rows.map((row) => row.url));
}
