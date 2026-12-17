import { z } from "zod";
import { TOOL_ROUTES } from "../modules/category";
import {
  groupServices,
  serviceAt,
  type IndexedPage,
  type ServiceDetail,
  type ServiceSummary,
} from "../modules/estate-services";
import type {
  ContentStoreUnavailable,
  PageId,
  ReviewQueueEntry,
  SitePageSummary,
} from "../modules/page";
import {
  historyOf,
  type PageChangeEvent,
  type PageHistoryEntry,
} from "../modules/page-history";
import { ok, type Result } from "../modules/result";

/** The change log's size and newest timestamp. */
export const EstateVersion = z.object({
  count: z.int(),
  latest: z.iso.datetime().nullable(),
});

/** The change log's size and newest timestamp. */
export type EstateVersion = z.infer<typeof EstateVersion>;

/** The reads the editor's index needs from content storage. */
export interface IndexReads {
  /** Every page with its category, as the service index groups them. */
  indexedPages(): Promise<
    Result<readonly IndexedPage[], ContentStoreUnavailable>
  >;
  /** The change log's size and newest timestamp. */
  changeLogVersion(): Promise<Result<EstateVersion, ContentStoreUnavailable>>;
  /** Every revision waiting for review, the longest-waiting first. */
  submittedRevisions(): Promise<
    Result<ReviewQueueEntry[], ContentStoreUnavailable>
  >;
  /** A page's change events, oldest first, with each actor's name. */
  pageEvents(
    id: PageId,
  ): Promise<Result<PageChangeEvent[], ContentStoreUnavailable>>;
}

/** What the editor's index lists, and the token it polls to know when to refetch. */
export class EditorIndex {
  /** The root supplies content storage's index reads. */
  constructor(private readonly reads: IndexReads) {}

  /** The estate grouped into services, ordered by title. */
  async listServices(): Promise<
    Result<ServiceSummary[], ContentStoreUnavailable>
  > {
    const pages = await this.reads.indexedPages();
    return pages.ok ? ok(groupServices(pages.value)) : pages;
  }

  /** Uncategorised root pages, in every visibility, ordered by title. */
  async listSitePages(): Promise<
    Result<SitePageSummary[], ContentStoreUnavailable>
  > {
    const pages = await this.reads.indexedPages();
    if (!pages.ok) return pages;
    return ok(
      pages.value
        .filter((page) => page.parentId === null && page.category === null)
        .map(({ id, title, url, visibility }) => ({
          id,
          title,
          url,
          visibility,
        }))
        .sort((a, b) => a.title.localeCompare(b.title)),
    );
  }

  /** All stored page paths, unambiguous bare-slug redirects and the tool routes whose page is stored, regardless of visibility or category. */
  async pagePaths(): Promise<Result<string[], ContentStoreUnavailable>> {
    const pages = await this.reads.indexedPages();
    if (!pages.ok) return pages;
    const slugs = new Map<string, number>();
    for (const page of pages.value)
      slugs.set(page.slug, (slugs.get(page.slug) ?? 0) + 1);
    const stored = new Set(pages.value.map((page) => page.url));
    return ok(
      [
        ...new Set([
          ...pages.value.flatMap((page) =>
            slugs.get(page.slug) === 1
              ? [page.url, `/${page.slug}`]
              : [page.url],
          ),
          ...TOOL_ROUTES.filter((tool) => stored.has(tool.page)).map(
            (tool) => tool.route,
          ),
        ]),
      ].sort(),
    );
  }

  /** The service whose entry page this is, with every page in it, or null. */
  async service(
    id: PageId,
  ): Promise<Result<ServiceDetail | null, ContentStoreUnavailable>> {
    const pages = await this.reads.indexedPages();
    return pages.ok ? ok(serviceAt(pages.value, id)) : pages;
  }

  /**
   * A cheap token for "has anything changed". `change_events` is append-only
   * and gets a row on every page and category change.
   * Clients poll this and refetch only when it moves.
   */
  version(): Promise<Result<EstateVersion, ContentStoreUnavailable>> {
    return this.reads.changeLogVersion();
  }

  /** The changes waiting for an approver, the longest-waiting first. */
  reviewQueue(): Promise<Result<ReviewQueueEntry[], ContentStoreUnavailable>> {
    return this.reads.submittedRevisions();
  }

  /** What happened to a page, newest first; empty when it has no history. */
  async history(
    id: PageId,
  ): Promise<Result<PageHistoryEntry[], ContentStoreUnavailable>> {
    const events = await this.reads.pageEvents(id);
    return events.ok ? ok(historyOf(events.value)) : events;
  }
}
