import { isSitePath } from "@govtech-bb/govbbmarkd/content-url";
import { pageCategory, type CategoryRecord } from "../modules/navigation";
import {
  bareSlugOf,
  changesOf,
  type ContentStoreUnavailable,
  type PageId,
  type Visibility,
} from "../modules/page";
import {
  canSee,
  hiddenFrom,
  liveFieldsOf,
  toPublicPage,
  visibleTo,
  withRevision,
  type Ancestor,
  type OpenRevision,
  type ResolvablePage,
  type Resolution,
  type Viewer,
} from "../modules/page-visibility";
import { ok, type Result } from "../modules/result";

/** A stored redirect or exact page from one database snapshot. */
export type PageRoute =
  | { readonly kind: "redirect"; readonly destinationUrl: string }
  | { readonly kind: "page"; readonly page: ResolvablePage };

/** The reads public page resolution needs from content storage. */
export interface PublicPageReads {
  /** A stored rule takes precedence over the exact page, even for preview readers. */
  pageOrRedirectAt(
    url: string,
  ): Promise<Result<PageRoute | null, ContentStoreUnavailable>>;
  /** The pages above this one, root first; a loop in the data ends rather than repeating. */
  ancestorsOf(
    pageId: PageId,
  ): Promise<Result<Ancestor[], ContentStoreUnavailable>>;
  /** The page's open revision, a draft or one waiting for review; null when it has none. */
  openRevisionOf(
    pageId: PageId,
  ): Promise<Result<OpenRevision | null, ContentStoreUnavailable>>;
  /** The visibility of each of a page's `start` sub-pages; none when it has none. */
  startStepVisibilities(
    pageId: PageId,
  ): Promise<Result<Visibility[], ContentStoreUnavailable>>;
  /** Every category, in the order the site lists them. */
  categories(): Promise<Result<CategoryRecord[], ContentStoreUnavailable>>;
  /** The url of every page with this slug and one of these visibilities. */
  urlsWithSlug(
    slug: string,
    visibilities: readonly Visibility[],
  ): Promise<Result<string[], ContentStoreUnavailable>>;
}

const NOT_FOUND: Resolution = { kind: "not_found" };

/** The site's read: a url resolved under the hierarchy's visibility rules. */
export class PageResolution {
  /** The root supplies content storage's public reads. */
  constructor(private readonly reads: PublicPageReads) {}

  /**
   * The page at `url` if it and every page above it are visible to
   * `viewer`, flagged to hide its Start link when it has a `start` sub-page
   * and `viewer` can see none of them. A reviewer is served a page with an
   * open change as the change would make it, still at its live url, with
   * what the change does; the public always gets the live page.
   */
  async resolve(
    url: string,
    viewer: Viewer,
  ): Promise<Result<Resolution, ContentStoreUnavailable>> {
    const found = await this.reads.pageOrRedirectAt(url);
    if (!found.ok) return found;
    const route = found.value;
    if (route === null) return this.redirectFor(url, viewer);
    if (route.kind === "redirect") {
      const target = route.destinationUrl;
      return ok(
        isSitePath(target) && target !== url
          ? { kind: "redirect", url: target }
          : NOT_FOUND,
      );
    }
    const live = route.page;

    const liveAncestors =
      live.parentId === null
        ? ok([])
        : await this.reads.ancestorsOf(live.parentId);
    if (!liveAncestors.ok) return liveAncestors;
    if (hiddenFrom(viewer, live, liveAncestors.value)) return ok(NOT_FOUND);

    // A reviewer sees the page as its open change would make it (#4332).
    // Only a public page has an edit open; an import's request is not shown.
    const revision =
      viewer === "preview" && live.visibility === "public"
        ? await this.reads.openRevisionOf(live.id)
        : ok(null);
    if (!revision.ok) return revision;
    const page =
      revision.value === null ? live : withRevision(live, revision.value);
    // The trail follows the change when it moves the page under another,
    // leaving out a page the reviewer may not see, and the page itself if
    // the live tree has since put the proposed parent beneath it.
    const ancestors =
      page.parentId === live.parentId
        ? liveAncestors
        : page.parentId === null
          ? ok([])
          : await this.reads.ancestorsOf(page.parentId);
    if (!ancestors.ok) return ancestors;
    const trail =
      ancestors === liveAncestors
        ? ancestors.value
        : ancestors.value.filter(
            (ancestor) =>
              canSee(viewer, ancestor.visibility) && ancestor.url !== live.url,
          );

    const start = await this.reads.startStepVisibilities(page.id);
    if (!start.ok) return start;
    const categories =
      page.categoryId === null ? ok([]) : await this.reads.categories();
    if (!categories.ok) return categories;
    const { crumbs, category, subcategory } = pageCategory(
      page.categoryId,
      categories.value,
    );
    const view = toPublicPage(page, {
      ancestors: trail,
      categoryCrumbs: crumbs,
      category,
      subcategory,
      hideStartLinks:
        start.value.length > 0 &&
        !start.value.some((visibility) => canSee(viewer, visibility)),
    });
    return ok({
      kind: "page",
      page:
        revision.value === null
          ? view
          : {
              ...view,
              // Hidden from the public once published, if the change puts it
              // beneath a page the public can't see, though the trail leaves
              // that page out.
              visibility: hiddenFrom("public", page, ancestors.value)
                ? "preview"
                : view.visibility,
              revision: {
                status: revision.value.status,
                updated_at: revision.value.updatedAt.toISOString(),
                changes: changesOf(liveFieldsOf(live), revision.value.fields),
              },
            },
    });
  }

  /**
   * A bare `/<slug>` with no page of its own redirects to the one visible
   * page that slug names. A slug more than one visible page shares (every
   * `start`, say) is ambiguous and resolves to nothing rather than to the
   * wrong page. Only pages `viewer` can see count, so a hidden page never
   * changes the answer.
   */
  private async redirectFor(
    url: string,
    viewer: Viewer,
  ): Promise<Result<Resolution, ContentStoreUnavailable>> {
    const slug = bareSlugOf(url);
    if (slug === null) return ok(NOT_FOUND);

    const candidates = await this.reads.urlsWithSlug(slug, visibleTo(viewer));
    if (!candidates.ok) return candidates;
    // A page beneath one the viewer can't see is hidden too; a second
    // visible page settles it, so stop there.
    const visible: string[] = [];
    for (const candidate of candidates.value) {
      const resolved = await this.resolve(candidate, viewer);
      if (!resolved.ok) return resolved;
      if (resolved.value.kind === "page") visible.push(candidate);
      if (visible.length > 1) return ok(NOT_FOUND);
    }
    const [target] = visible;
    return ok(
      target === undefined || !isSitePath(target)
        ? NOT_FOUND
        : { kind: "redirect", url: target },
    );
  }
}
