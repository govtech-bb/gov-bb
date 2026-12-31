/**
 * Copy-down: content is written in one environment (prod) and copied to the
 * others, never the other way (code moves up, content moves down).
 *
 * `exportContent()` reads an environment's live content into a snapshot.
 * `applyContent()` makes another database match a snapshot: it creates what
 * is missing, updates what differs, deletes what the snapshot lacks and
 * throws away the target's pending changes. Rows are matched by what an
 * editor would call them (a page's url, a category's slug, a record's key),
 * so a page that did not change keeps its id and writes no history.
 *
 * A collection the snapshot lacks goes too, with its records, unless this
 * build's seed defines it.
 *
 * What travels: categories, live pages, redirects, collection records, and
 * the definition of a collection the target does not have (one made in the
 * source's editor). What never does: people, sessions, roles, history,
 * pending changes, form recipes, and the field list of a collection the
 * target already has. Those belong to the environment or arrive with the
 * code.
 *
 * The target's code is at the source's release or ahead of it, so it can
 * hold pages and records that arrived with code the source does not run
 * yet. The copy keeps those: a page or record that this build's seed has and
 * the source has never had (`gone` in the snapshot says what it once had).
 */

import { createHash } from "node:crypto";
import { and, eq, inArray, sql, TransactionRollbackError } from "drizzle-orm";
import { z } from "zod";
import { writeSearchChunks } from "./adapters/postgres-pages";
import { CONTENT_LOCK_KEY } from "./adapters/postgres-transaction";
import type { Database } from "./db";
import {
  parseNewCollection,
  parseRecord,
  type CollectionSchema,
} from "./modules/collection";
import {
  OPEN_REVISION_STATUSES,
  PageUrl,
  Visibility,
  type Frontmatter,
  type PageId,
} from "./modules/page";
import { chunkMarkdown } from "./modules/search-text";
import {
  categories,
  collectionRecords,
  contentPages,
  dataCollections,
  pageRedirects,
  pageRevisions,
} from "./schema";
import { ESTATE } from "./seed-data";
import { COLLECTIONS } from "./seed-data/collections";

const SnapshotCategory = z.object({
  slug: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  /** The parent category's slug, for a subcategory. */
  parent: z.string().nullable(),
  position: z.int(),
});
type SnapshotCategory = z.infer<typeof SnapshotCategory>;

const SnapshotPage = z.object({
  url: PageUrl,
  slug: z.string(),
  /** A category slug. */
  category: z.string().nullable(),
  /** The parent page's url. */
  parent: z.string().nullable(),
  title: z.string(),
  description: z.string().nullable(),
  visibility: Visibility,
  form_id: z.string().nullable(),
  published_at: z.string().nullable(),
  body_markdown: z.string(),
  // Carried as stored, so a field this version doesn't know still travels.
  frontmatter: z.record(z.string(), z.unknown()),
});
type SnapshotPage = z.infer<typeof SnapshotPage>;

const SnapshotRedirect = z.object({
  source_url: z.string(),
  destination_url: z.string(),
});

const SnapshotRecord = z.object({
  record_key: z.string(),
  data: z.record(z.string(), z.unknown()),
});

/** One environment's live content, as `exportContent()` writes it. */
export const ContentSnapshot = z.object({
  format: z.literal(2, { error: "Unknown snapshot format; expected 2" }),
  /** The environment it was read from, as the operator named it. */
  source: z.string().min(1),
  exported_at: z.string(),
  categories: z.array(SnapshotCategory),
  pages: z.array(SnapshotPage),
  redirects: z.array(SnapshotRedirect),
  /**
   * Each collection's records, and its definition. The definition is only
   * used to create a collection the target lacks: the field list of one it
   * already has arrives with the code.
   */
  collections: z.array(
    z.object({
      key: z.string(),
      title: z.string(),
      record_key: z.string(),
      schema: z.record(z.string(), z.unknown()),
      records: z.array(SnapshotRecord),
    }),
  ),
  /**
   * `goneKey()` of each page url and record in the source build's seed that
   * the source's history shows and the snapshot does not hold: deleted,
   * moved, or held back. A target only ever asks about a name in its own
   * seed, so nothing written in the source's editor is named here. Hashed,
   * so a held-back page's content and a list of names do not travel. The
   * hash is unsalted, because the target computes the same key from its own
   * seed, so someone who can read the snapshot can confirm that a seed url
   * they guess is gone. The target keeps a seed page or record only when it
   * is absent from here.
   */
  gone: z.array(z.string()),
});
export type ContentSnapshot = z.infer<typeof ContentSnapshot>;

/** sha1 of what a snapshot holds, whenever and wherever it was exported. */
export function snapshotHash(snapshot: ContentSnapshot): string {
  const { categories, pages, redirects, collections, gone } = snapshot;
  return createHash("sha1")
    .update(JSON.stringify({ categories, pages, redirects, collections, gone }))
    .digest("hex");
}

/** Parents before their children, then by `tiebreak`. */
export function parentsFirst<T>(
  items: readonly T[],
  key: (item: T) => string,
  parent: (item: T) => string | null,
  tiebreak: (a: T, b: T) => number,
): T[] {
  const placed = new Set<string>();
  const ordered: T[] = [];
  let pending = [...items].sort(tiebreak);
  while (pending.length > 0) {
    const ready = pending.filter((item) => {
      const above = parent(item);
      return above === null || placed.has(above);
    });
    if (ready.length === 0) {
      throw new Error(
        `No parent in the snapshot for: ${pending.map(key).join(", ")}`,
      );
    }
    for (const item of ready) placed.add(key(item));
    ordered.push(...ready);
    pending = pending.filter((item) => !ready.includes(item));
  }
  return ordered;
}

export const byString =
  <T>(key: (item: T) => string) =>
  (a: T, b: T) =>
    key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;

type Stored<T> = T & { id: string };

export async function readCategories(
  db: Database,
): Promise<Stored<SnapshotCategory>[]> {
  const rows = await db.select().from(categories);
  const slugs = new Map(rows.map((row) => [row.id, row.slug]));
  return parentsFirst(
    rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      title: row.title,
      description: row.description,
      parent: row.parentId ? (slugs.get(row.parentId) ?? null) : null,
      position: row.position,
    })),
    (category) => category.slug,
    (category) => category.parent,
    (a, b) =>
      a.position - b.position ||
      byString<{ slug: string }>((c) => c.slug)(a, b),
  );
}

export async function readPages(db: Database): Promise<Stored<SnapshotPage>[]> {
  const rows = await db.select().from(contentPages);
  const urls = new Map<string, string>(rows.map((row) => [row.id, row.url]));
  const slugs = new Map(
    (
      await db
        .select({ id: categories.id, slug: categories.slug })
        .from(categories)
    ).map((row) => [row.id, row.slug]),
  );
  return rows
    .map((row) => ({
      id: row.id as string,
      url: row.url,
      slug: row.slug,
      category: row.categoryId ? (slugs.get(row.categoryId) ?? null) : null,
      parent: row.parentId ? (urls.get(row.parentId) ?? null) : null,
      title: row.title,
      description: row.description,
      visibility: row.visibility,
      form_id: row.formId,
      published_at: row.publishedAt?.toISOString() ?? null,
      body_markdown: row.bodyMarkdown,
      frontmatter: row.frontmatter as Record<string, unknown>,
    }))
    .sort(byString((page) => page.url));
}

/** Drops `id`, so a stored row compares with a snapshot one. */
const bare = <T extends { id: string }>({ id: _id, ...rest }: T) => rest;

/**
 * Reads the live content. A pending change to a page is left out: it is not
 * live, and in prod it may be an announcement nobody has made yet.
 * `leaveOut` holds pages back, and any page under one: `"drafts"` holds back
 * drafts, and `"unpublished"` every page the public cannot already read.
 * Preview pages are not confidential (ADR 0028), so `"drafts"` is what keeps
 * an unannounced page in prod without emptying the copy.
 */
/**
 * The exit code of a finished copy. 2 means the copy was applied, but some
 * records were refused and left as they were: the task then stops with an
 * error, which is what raises the alarm. A dry run only reports.
 */
export function copyExitCode(
  report: Pick<
    CopyReport,
    "records_refused" | "collections_skipped" | "dry_run"
  >,
): 0 | 2 {
  if (report.dry_run) return 0;
  return report.records_refused.length + report.collections_skipped.length > 0
    ? 2
    : 0;
}

/** Where a copy runs: the environment's `CONTENT_COPIED_FROM`, if it has one. */
type CopiedFrom = { readonly contentCopiedFrom?: string | undefined };

/**
 * Why an import may not run here at all, or nothing. Content is written
 * where `CONTENT_COPIED_FROM` is unset (prod), so nothing may replace it.
 */
export function refuseImportInto(config: CopiedFrom): string | undefined {
  if (config.contentCopiedFrom === undefined)
    return "CONTENT_COPIED_FROM is not set, so this environment's content is not a copy and nothing may replace it. Refusing.";
  return undefined;
}

/**
 * Why this snapshot may not be applied here, or nothing. `expect` ties a
 * copy to the snapshot a dry run reported on: an export can land between
 * the two.
 */
export function refuseSnapshot(
  snapshot: ContentSnapshot,
  target: CopiedFrom & { readonly expect?: string | undefined },
): string | undefined {
  const notACopy = refuseImportInto(target);
  if (notACopy !== undefined) return notACopy;
  if (snapshot.source !== target.contentCopiedFrom)
    return `The snapshot is from ${snapshot.source}; this environment copies from ${target.contentCopiedFrom}. Refusing.`;
  const hash = snapshotHash(snapshot);
  if (target.expect !== undefined && target.expect !== hash)
    return `The snapshot is ${hash}, not ${target.expect}: it has changed since it was checked. Run a dry run again. Refusing.`;
  if (snapshot.pages.length === 0)
    return "The snapshot has no pages; applying it would delete every page here. Refusing.";
  return undefined;
}

/** Why an export may not run here, or nothing: a copy is not a source. */
export function refuseExportFrom(config: CopiedFrom): string | undefined {
  if (config.contentCopiedFrom !== undefined)
    return `This environment's content is a copy of ${config.contentCopiedFrom}'s (CONTENT_COPIED_FROM); export from there instead.`;
  return undefined;
}

/** How `gone` names a page url or a `collection/record_key`. */
export function goneKey(kind: "page" | "record", name: string): string {
  return createHash("sha256").update(`${kind}:${name}`).digest("hex");
}

/** The pages and records this build's seed data holds. */
export type SeedNames = {
  pages: ReadonlySet<string>;
  /** `collection/record_key`. */
  records: ReadonlySet<string>;
  /** Collection keys. */
  collections: ReadonlySet<string>;
};

/** What an export may hold back. */
export type LeaveOut = "drafts" | "unpublished";
const HELD_BACK: Record<LeaveOut, readonly string[]> = {
  drafts: ["draft"],
  unpublished: ["draft", "preview"],
};

export async function exportContent(
  db: Database,
  {
    name,
    leaveOut,
    seed = buildSeed(),
  }: {
    name: string;
    leaveOut?: LeaveOut;
    /** What this build's seed data holds. Tests pass their own. */
    seed?: SeedNames;
  },
): Promise<ContentSnapshot> {
  return db.transaction(
    async (tx) => {
      let pages = (await readPages(tx)).map(bare);
      let heldBack = new Set<string>();
      if (leaveOut) {
        const held = HELD_BACK[leaveOut];
        const kept = new Set<string>();
        for (const page of parentsFirst(
          pages,
          (p) => p.url,
          (p) => p.parent,
          byString((p) => p.url),
        )) {
          if (
            !held.includes(page.visibility) &&
            (page.parent === null || kept.has(page.parent))
          ) {
            kept.add(page.url);
          }
        }
        const all = new Set(pages.map((page) => page.url));
        pages = pages.filter((page) => kept.has(page.url));
        for (const url of kept) all.delete(url);
        heldBack = all;
      }
      // A redirect to a page that was held back would name that page.
      const redirects = (
        await tx
          .select({
            source_url: pageRedirects.sourceUrl,
            destination_url: pageRedirects.destinationUrl,
          })
          .from(pageRedirects)
      ).filter((redirect) => !heldBack.has(redirect.destination_url));
      const keys = await tx
        .select({
          key: dataCollections.key,
          title: dataCollections.title,
          record_key: dataCollections.recordKey,
          schema: dataCollections.schema,
        })
        .from(dataCollections);
      // Every url and record the history has seen. Whatever of those the
      // snapshot does not hold is gone from the source, or held back. Only
      // the ones in this build's seed are named: a target looks up nothing
      // else, and a name an editor here made up stays here.
      const { rows: seenPages } = await tx.execute<{ url: string | null }>(
        sql`select distinct snapshot->>'url' as url from change_events
             where entity_kind = 'content_page'`,
      );
      const { rows: seenRecords } = await tx.execute<{
        collection: string | null;
        record_key: string | null;
      }>(
        sql`select distinct snapshot->>'collection_key' as collection,
                   snapshot->>'record_key' as record_key
              from change_events where entity_kind = 'collection_record'`,
      );
      const records = await tx
        .select({
          collection: collectionRecords.collectionKey,
          record_key: collectionRecords.recordKey,
          data: collectionRecords.data,
        })
        .from(collectionRecords);
      const exported = new Set(pages.map((page) => page.url));
      const stored = new Set(
        records.map((record) => `${record.collection}/${record.record_key}`),
      );
      return {
        format: 2 as const,
        source: name,
        exported_at: new Date().toISOString(),
        categories: (await readCategories(tx)).map(bare),
        pages,
        redirects: redirects.sort(byString((r) => r.source_url)),
        collections: keys
          .map((collection) => ({
            key: collection.key,
            title: collection.title,
            record_key: collection.record_key,
            schema: collection.schema as Record<string, unknown>,
            records: records
              .filter((record) => record.collection === collection.key)
              .map(({ record_key, data }) => ({
                record_key,
                data: data as Record<string, unknown>,
              }))
              .sort(byString((r) => r.record_key)),
          }))
          .sort(byString((c) => c.key)),
        gone: [
          ...seenPages
            .map((row) => row.url)
            .filter((url): url is string => !!url && !exported.has(url))
            .filter((url) => seed.pages.has(url))
            .map((url) => goneKey("page", url)),
          ...seenRecords
            .filter((row) => row.collection && row.record_key)
            .map((row) => `${row.collection}/${row.record_key}`)
            .filter((name) => !stored.has(name) && seed.records.has(name))
            .map((name) => goneKey("record", name)),
        ].sort(),
      };
    },
    // One consistent read, so a save mid-export can't split a page from its parent.
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/** How many rows of one kind a copy created, changed, removed or left alone. */
export type Tally = {
  created: number;
  updated: number;
  deleted: number;
  unchanged: number;
};
const tally = (): Tally => ({
  created: 0,
  updated: 0,
  deleted: 0,
  unchanged: 0,
});

/** What a copy wrote, or would have written on a dry run. */
export type CopyReport = {
  /** The environment the snapshot was read from. */
  source: string;
  exported_at: string;
  /** sha1 of the snapshot's content (`snapshotHash`). */
  snapshot: string;
  dry_run: boolean;
  /**
   * Drafts, submitted changes and rejected changes the target held, now
   * gone. A rejected one goes too: the editor shows it again once the draft
   * that replaced it is removed.
   */
  pending_changes_removed: number;
  categories: Tally;
  pages: Tally;
  redirects: Tally;
  records: Tally;
  /** Collections the target lacked, created from the snapshot's definition. */
  collections_created: string[];
  /** Collections the target lacks whose definition it would not accept. */
  collections_skipped: string[];
  /**
   * Collections the target had and the snapshot lacks, removed with their
   * records. One this build's seed defines is kept: it arrived with code.
   */
  collections_deleted: string[];
  /**
   * What the target has, the snapshot lacks, and the copy left alone: it is
   * in this build's seed and the source has never had it, so it arrived
   * with code the source does not run yet.
   */
  kept_ahead_of_source: {
    pages: string[];
    categories: string[];
    records: string[];
  };
  /** A dry run found more page deletes than the limit; a real run refuses. */
  over_delete_limit: boolean;
  /** `collection/record` the target's field list refused; left as they were. */
  records_refused: string[];
};

/** A copy that stopped before changing anything, for a reason to read. */
export class CopyRefused extends Error {}

let buildSeedCache: SeedNames | undefined;
/** The seed this build carries: the estate's pages and the seed collections' records. */
function buildSeed(): SeedNames {
  buildSeedCache ??= {
    pages: new Set(ESTATE.pages.map((page) => page.url)),
    records: new Set(
      COLLECTIONS.flatMap((collection) =>
        collection.records.map(
          (record) =>
            `${collection.key}/${String(record[collection.record_key])}`,
        ),
      ),
    ),
    collections: new Set(COLLECTIONS.map((collection) => collection.key)),
  };
  return buildSeedCache;
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * Makes the database's content match the snapshot, in one transaction, so a
 * failure leaves the target as it was. Nothing here names a user, so the
 * history records each change as `system`. `dryRun` does the real work and
 * rolls it back.
 *
 * Whatever the target's editors wrote is replaced: that is the point. Run it
 * only against an environment whose content is a copy.
 */
export async function applyContent(
  db: Database,
  input: ContentSnapshot,
  {
    dryRun,
    seed = buildSeed(),
    maxPageDeleteShare,
  }: {
    dryRun: boolean;
    /** What this build's seed holds; the default is the build's own. */
    seed?: SeedNames;
    /** Refuse when more than this share of the target's pages would go. */
    maxPageDeleteShare?: number;
  },
): Promise<CopyReport> {
  const snapshot = ContentSnapshot.parse(input);
  const report: CopyReport = {
    source: snapshot.source,
    exported_at: snapshot.exported_at,
    snapshot: snapshotHash(snapshot),
    dry_run: dryRun,
    pending_changes_removed: 0,
    categories: tally(),
    pages: tally(),
    redirects: tally(),
    records: tally(),
    collections_created: [],
    collections_skipped: [],
    collections_deleted: [],
    kept_ahead_of_source: { pages: [], categories: [], records: [] },
    over_delete_limit: false,
    records_refused: [],
  };
  const gone = new Set(snapshot.gone);
  const ahead = (kind: "page" | "record", name: string) =>
    (kind === "page" ? seed.pages : seed.records).has(name) &&
    !gone.has(goneKey(kind, name));
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${CONTENT_LOCK_KEY})`);
      await tx.execute(
        sql`lock table content_pages in share row exclusive mode`,
      );
      // Record and collection writes take no content lock, so hold the
      // editor's off until this commits, as `importCollections` does and in
      // its order. Otherwise a record an editor deletes while the copy
      // updates it is reported as written and is not there.
      await tx.execute(
        sql`lock table collection_records, data_collections in exclusive mode`,
      );

      const removed = await tx
        .delete(pageRevisions)
        .where(
          inArray(pageRevisions.status, [
            ...OPEN_REVISION_STATUSES,
            "rejected",
          ]),
        )
        .returning({ id: pageRevisions.id });
      report.pending_changes_removed = removed.length;

      // Categories, parents first, so a subcategory's parent is already there.
      const haveCategories = new Map(
        (await readCategories(tx)).map((category) => [category.slug, category]),
      );
      const categoryIds = new Map(
        [...haveCategories].map(([slug, category]) => [slug, category.id]),
      );
      const wantCategories = parentsFirst(
        snapshot.categories,
        (category) => category.slug,
        (category) => category.parent,
        (a, b) =>
          a.position - b.position ||
          byString<SnapshotCategory>((c) => c.slug)(a, b),
      );
      for (const category of wantCategories) {
        const values = {
          title: category.title,
          description: category.description,
          position: category.position,
          parentId: category.parent ? categoryIds.get(category.parent)! : null,
        };
        const have = haveCategories.get(category.slug);
        if (!have) {
          const [row] = await tx
            .insert(categories)
            .values({ slug: category.slug, ...values })
            .returning({ id: categories.id });
          categoryIds.set(category.slug, row!.id);
          report.categories.created += 1;
        } else if (same(bare(have), category)) {
          report.categories.unchanged += 1;
        } else {
          await tx
            .update(categories)
            .set(values)
            .where(eq(categories.id, have.id));
          report.categories.updated += 1;
        }
      }

      // Pages, parents first. A sub-page shares its parent's category, and by
      // the time a page is written its parent already matches the snapshot.
      const havePages = new Map(
        (await readPages(tx)).map((page) => [page.url, page]),
      );
      const pageIds = new Map<string, PageId>(
        [...havePages].map(([url, page]) => [url, page.id as PageId]),
      );
      const wantPages = parentsFirst(
        snapshot.pages,
        (page) => page.url,
        (page) => page.parent,
        byString((page) => page.url),
      );
      for (const page of wantPages) {
        if (page.category !== null && !categoryIds.has(page.category)) {
          throw new Error(
            `${page.url} is filed under ${page.category}, which the snapshot does not have`,
          );
        }
        const values = {
          slug: page.slug,
          categoryId: page.category ? categoryIds.get(page.category)! : null,
          parentId: page.parent ? pageIds.get(page.parent)! : null,
          title: page.title,
          description: page.description,
          visibility: page.visibility,
          formId: page.form_id,
          bodyMarkdown: page.body_markdown,
          // SAFETY: stored as the source stored it; the column is jsonb.
          frontmatter: page.frontmatter as Frontmatter,
          publishedAt: page.published_at ? new Date(page.published_at) : null,
        };
        const have = havePages.get(page.url);
        if (!have) {
          const [row] = await tx
            .insert(contentPages)
            .values({ url: page.url, ...values })
            .returning({ id: contentPages.id });
          pageIds.set(page.url, row!.id);
          await writeSearchChunks(
            tx,
            row!.id,
            chunkMarkdown(page.body_markdown),
          );
          report.pages.created += 1;
        } else if (same(bare(have), page)) {
          report.pages.unchanged += 1;
        } else {
          await tx
            .update(contentPages)
            .set(values)
            .where(eq(contentPages.id, have.id as PageId));
          if (have.body_markdown !== page.body_markdown) {
            await writeSearchChunks(
              tx,
              have.id,
              chunkMarkdown(page.body_markdown),
            );
          }
          report.pages.updated += 1;
        }
      }

      // What the snapshot lacks goes, sub-pages before their parents. Every
      // kept page now sits under a kept page, so only doomed pages are left
      // under a doomed one.
      const wantedUrls = new Set(snapshot.pages.map((page) => page.url));
      // A page that arrived with this build's code stays, as long as the
      // page it sits under stays too.
      const staying = new Set(wantedUrls);
      for (const page of parentsFirst(
        [...havePages.values()],
        (p) => p.url,
        (p) => p.parent,
        byString((p) => p.url),
      )) {
        if (
          !wantedUrls.has(page.url) &&
          ahead("page", page.url) &&
          (page.parent === null || staying.has(page.parent))
        ) {
          staying.add(page.url);
          report.kept_ahead_of_source.pages.push(page.url);
        }
      }
      let doomed = [...havePages.values()]
        .filter((page) => !staying.has(page.url))
        .map((page) => page.id as PageId);
      if (
        maxPageDeleteShare !== undefined &&
        doomed.length > havePages.size * maxPageDeleteShare
      ) {
        report.over_delete_limit = true;
        if (!dryRun)
          throw new CopyRefused(
            `The copy would delete ${doomed.length} of ${havePages.size} pages here, more than the limit. Read a dry run, then allow it.`,
          );
      }
      while (doomed.length > 0) {
        const gone = await tx
          .delete(contentPages)
          .where(
            and(
              inArray(contentPages.id, doomed),
              sql`not exists (select 1 from content_pages child where child.parent_id = ${contentPages.id})`,
            ),
          )
          .returning({ id: contentPages.id });
        if (gone.length === 0) {
          throw new Error("Pages to delete still have sub-pages that are kept");
        }
        report.pages.deleted += gone.length;
        const ids = new Set<string>(gone.map((row) => row.id));
        doomed = doomed.filter((id) => !ids.has(id));
      }

      const wantedSlugs = new Set(snapshot.categories.map((c) => c.slug));
      let doomedCategories = [...haveCategories.values()]
        .filter((category) => !wantedSlugs.has(category.slug))
        .map((category) => category.id);
      while (doomedCategories.length > 0) {
        const gone = await tx
          .delete(categories)
          .where(
            and(
              inArray(categories.id, doomedCategories),
              sql`not exists (select 1 from categories child where child.parent_id = ${categories.id})`,
              sql`not exists (select 1 from content_pages page where page.category_id = ${categories.id})`,
            ),
          )
          .returning({ id: categories.id });
        // What is left holds a page that stayed, or a category that does.
        if (gone.length === 0) {
          const left = new Set(doomedCategories);
          report.kept_ahead_of_source.categories = [...haveCategories.values()]
            .filter((category) => left.has(category.id))
            .map((category) => category.slug)
            .sort();
          break;
        }
        report.categories.deleted += gone.length;
        const ids = new Set(gone.map((row) => row.id));
        doomedCategories = doomedCategories.filter((id) => !ids.has(id));
      }

      const haveRedirects = new Map(
        (await tx.select().from(pageRedirects)).map((row) => [
          row.sourceUrl,
          row,
        ]),
      );
      for (const redirect of snapshot.redirects) {
        const have = haveRedirects.get(redirect.source_url);
        haveRedirects.delete(redirect.source_url);
        if (!have) {
          await tx.insert(pageRedirects).values({
            sourceUrl: redirect.source_url,
            destinationUrl: redirect.destination_url,
          });
          report.redirects.created += 1;
        } else if (have.destinationUrl === redirect.destination_url) {
          report.redirects.unchanged += 1;
        } else {
          await tx
            .update(pageRedirects)
            .set({ destinationUrl: redirect.destination_url })
            .where(eq(pageRedirects.id, have.id));
          report.redirects.updated += 1;
        }
      }
      for (const stale of haveRedirects.values()) {
        await tx.delete(pageRedirects).where(eq(pageRedirects.id, stale.id));
        report.redirects.deleted += 1;
      }

      // Records, for the collections this database's code defines. The
      // target is ahead of the source, so its field list decides what fits.
      const haveCollections = new Map(
        (await tx.select().from(dataCollections)).map((row) => [row.key, row]),
      );
      // A collection the snapshot lacks was made in an editor and is gone
      // from the source, or came with an earlier copy that is being undone.
      const wanted = new Set(snapshot.collections.map(({ key }) => key));
      for (const key of [...haveCollections.keys()].sort()) {
        if (wanted.has(key)) continue;
        if (seed.collections.has(key)) {
          // It came with this build and the source does not run it yet. It
          // stays, and so do its seed records; one an editor here added is
          // in nobody's seed and goes, as it would from any collection.
          const kept = await tx
            .select()
            .from(collectionRecords)
            .where(eq(collectionRecords.collectionKey, key))
            .orderBy(collectionRecords.recordKey);
          for (const stale of kept) {
            const name = `${key}/${stale.recordKey}`;
            if (ahead("record", name)) {
              report.kept_ahead_of_source.records.push(name);
              continue;
            }
            await tx
              .delete(collectionRecords)
              .where(eq(collectionRecords.id, stale.id));
            report.records.deleted += 1;
          }
          continue;
        }
        const records = await tx
          .delete(collectionRecords)
          .where(eq(collectionRecords.collectionKey, key))
          .returning({ id: collectionRecords.id });
        report.records.deleted += records.length;
        await tx.delete(dataCollections).where(eq(dataCollections.key, key));
        report.collections_deleted.push(key);
      }
      for (const collection of snapshot.collections) {
        let target = haveCollections.get(collection.key);
        if (!target) {
          // One made in the source's editor: no code here defines it, so
          // the snapshot's definition is the only one there is.
          const definition = parseNewCollection({
            key: collection.key,
            title: collection.title,
            record_key: collection.record_key,
            schema: collection.schema as unknown as CollectionSchema,
          });
          if (!definition.ok) {
            report.collections_skipped.push(collection.key);
            continue;
          }
          [target] = await tx
            .insert(dataCollections)
            .values({
              key: definition.value.key,
              title: definition.value.title,
              recordKey: definition.value.record_key,
              schema: definition.value.schema,
            })
            .returning();
          if (!target) throw new Error(`Could not create ${collection.key}`);
          report.collections_created.push(collection.key);
        }
        const haveRecords = new Map(
          (
            await tx
              .select()
              .from(collectionRecords)
              .where(eq(collectionRecords.collectionKey, collection.key))
          ).map((row) => [row.recordKey, row]),
        );
        for (const record of collection.records) {
          const have = haveRecords.get(record.record_key);
          haveRecords.delete(record.record_key);
          if (have && same(have.data, record.data)) {
            report.records.unchanged += 1;
            continue;
          }
          const fits = parseRecord(
            {
              key: target.key,
              record_key: target.recordKey,
              schema: target.schema as CollectionSchema,
            },
            record.record_key,
            record.data,
          );
          if (!fits.ok) {
            report.records_refused.push(
              `${collection.key}/${record.record_key}`,
            );
            continue;
          }
          if (!have) {
            await tx.insert(collectionRecords).values({
              collectionKey: collection.key,
              recordKey: record.record_key,
              data: fits.value,
            });
            report.records.created += 1;
          } else {
            await tx
              .update(collectionRecords)
              .set({ data: fits.value })
              .where(eq(collectionRecords.id, have.id));
            report.records.updated += 1;
          }
        }
        for (const stale of haveRecords.values()) {
          const name = `${collection.key}/${stale.recordKey}`;
          if (ahead("record", name)) {
            report.kept_ahead_of_source.records.push(name);
            continue;
          }
          await tx
            .delete(collectionRecords)
            .where(eq(collectionRecords.id, stale.id));
          report.records.deleted += 1;
        }
      }

      if (dryRun) tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
  return report;
}
