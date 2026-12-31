/**
 * What a site reader may see. A page is visible only when it and every page
 * above it, by `parent_id`, are visible to that reader: the public sees
 * public pages, and a reviewer with the preview token sees preview ones too.
 * A page's Start link hides when it has `start` sub-pages and none of them
 * is visible.
 *
 * The API serves the content and decides what may be seen; rendering the
 * markdown is the site's job.
 */

import { z } from "zod";
import {
  changesOf,
  FieldChange,
  Frontmatter,
  OPEN_REVISION_STATUSES,
  type PageFields,
  type PageId,
  type Visibility,
} from "./page";

/** Who is reading: the public, or a reviewer holding the preview token. */
export type Viewer = "public" | "preview";

const VISIBLE_TO: Record<Viewer, readonly Visibility[]> = {
  public: ["public"],
  preview: ["public", "preview"],
};

/** The visibilities a viewer may see. */
export function visibleTo(viewer: Viewer): readonly Visibility[] {
  return VISIBLE_TO[viewer];
}

/** Whether a viewer may see a page of this visibility. */
export function canSee(viewer: Viewer, visibility: Visibility): boolean {
  return VISIBLE_TO[viewer].includes(visibility);
}

/** A page as public resolution reads it. */
export interface ResolvablePage {
  readonly id: PageId;
  readonly url: string;
  readonly title: string;
  readonly description: string | null;
  readonly visibility: Visibility;
  readonly categoryId: string | null;
  readonly parentId: PageId | null;
  readonly formId: string | null;
  readonly bodyMarkdown: string;
  readonly frontmatter: Frontmatter;
  readonly publishedAt: Date | null;
  readonly contentUpdatedAt: Date;
  readonly updatedAt: Date;
}

/** A page's open change, a draft or one waiting for review, as a reviewer's read needs it. */
export interface OpenRevision {
  readonly status: (typeof OPEN_REVISION_STATUSES)[number];
  readonly fields: PageFields;
  readonly updatedAt: Date;
}

/** The fields whose change moves a page's `content_updated_at`. */
const CONTENT_FIELDS: readonly (keyof PageFields)[] = [
  "title",
  "description",
  "body_markdown",
  "frontmatter",
  "form_id",
];

/** The fields an author sets, as the live page has them. */
export function liveFieldsOf(page: ResolvablePage): PageFields {
  return {
    url: page.url,
    category_id: page.categoryId,
    parent_id: page.parentId,
    title: page.title,
    description: page.description,
    visibility: page.visibility,
    form_id: page.formId,
    body_markdown: page.bodyMarkdown,
    frontmatter: page.frontmatter,
  };
}

/**
 * The page as publishing `revision` would make it, kept at its live url: a
 * reviewer opens the change where the page is now, even when it moves it.
 */
export function withRevision(
  page: ResolvablePage,
  revision: OpenRevision,
): ResolvablePage {
  const { fields } = revision;
  // As the database's trigger moves it: only for a change to the content.
  const contentChanged = changesOf(liveFieldsOf(page), fields).some(
    ({ field }) => CONTENT_FIELDS.includes(field),
  );
  return {
    ...page,
    title: fields.title,
    description: fields.description,
    visibility: fields.visibility,
    categoryId: fields.category_id,
    parentId: fields.parent_id,
    formId: fields.form_id,
    bodyMarkdown: fields.body_markdown,
    frontmatter: fields.frontmatter,
    contentUpdatedAt: contentChanged
      ? revision.updatedAt
      : page.contentUpdatedAt,
    updatedAt: revision.updatedAt,
  };
}

/** A page above another, as its trail and its visibility need it. */
export interface Ancestor {
  readonly url: string;
  readonly title: string;
  readonly visibility: Visibility;
}

/** One level of the trail to a page. */
export const Breadcrumb = z.object({ name: z.string(), url: z.string() });

/** One level of the trail to a page. */
export type Breadcrumb = z.infer<typeof Breadcrumb>;

/** A page's open change, as a reviewer's read of the live page carries it. */
export const ReviewedRevision = z
  .object({
    status: z.enum(OPEN_REVISION_STATUSES),
    updated_at: z.iso.datetime().describe("When the change was last saved."),
    changes: z
      .array(FieldChange)
      .describe(
        "The fields whose proposed value differs from the live page's, in " +
          "field order, as the editor's `GET /pages/{id}/revision` lists them.",
      ),
  })
  .describe(
    "Set only for a reviewer, when the page has a change that is a draft or " +
      "waiting for review. The page's other fields are then the change's, " +
      "served at the live url even when the change moves the page.",
  );

/** A page's open change, as a reviewer sees it. */
export type ReviewedRevision = z.infer<typeof ReviewedRevision>;

/** A page as the site reads it. */
export const PublicPage = z.object({
  url: z.string(),
  frontmatter: Frontmatter.extend({
    title: z.string(),
    description: z.string().optional(),
  }).describe(
    "The stored frontmatter, with the page's title and description " +
      "(columns of their own) put back.",
  ),
  body_markdown: z
    .string()
    .describe("The page body as written. The site sanitises and renders it."),
  form_id: z
    .string()
    .nullable()
    .describe(
      "The form a Start link with no href of its own opens, or null. " +
        "Whether the form is open is the forms API's to say.",
    ),
  hide_start_links: z
    .boolean()
    .describe(
      "True when the page has `start` sub-pages and this viewer can see " +
        "none of them: " +
        'the site removes the Start link and counts "There are N ways…" down.',
    ),
  breadcrumbs: z
    .array(Breadcrumb)
    .describe(
      "The full trail, current page included, Home not: the category " +
        "(and its parent, for a subcategory), then the pages above this one.",
    ),
  category: z
    .string()
    .nullable()
    .describe(
      "The slug of the category the page is filed under, or null for a " +
        "page outside the taxonomy.",
    ),
  subcategory: z
    .string()
    .nullable()
    .describe("The slug of its subcategory, or null."),
  visibility: z
    .enum(["public", "preview"])
    .describe(
      "Effective visibility: the most restrictive of the page and the pages " +
        "above it. preview reaches only a reviewer; the site shows its review " +
        "banner and noindex from it.",
    ),
  published_at: z.iso
    .datetime()
    .nullable()
    .describe(
      "Landing's `publish_date` for an imported page, else when the page " +
        "first went public; null until it has one.",
    ),
  content_updated_at: z.iso
    .datetime()
    .describe(
      "When the title, description, body, frontmatter or form last changed, " +
        'visibility changes not included: the site\'s "Last updated" line.',
    ),
  updated_at: z.iso
    .datetime()
    .describe("The page's last save, visibility changes included."),
  revision: ReviewedRevision.optional(),
});

/** A page as the site reads it. */
export type PublicPage = z.infer<typeof PublicPage>;

/** What reading a url comes to. */
export type Resolution =
  | { readonly kind: "page"; readonly page: PublicPage }
  | { readonly kind: "redirect"; readonly url: string }
  | { readonly kind: "not_found" };

/** Effective visibility: a page is as hidden as anything above it. */
export function hiddenFrom(
  viewer: Viewer,
  page: ResolvablePage,
  ancestors: readonly Ancestor[],
): boolean {
  return (
    !canSee(viewer, page.visibility) ||
    ancestors.some((ancestor) => !canSee(viewer, ancestor.visibility))
  );
}

/** The page as the site reads it: its category's crumbs, then the pages above, then itself. */
export function toPublicPage(
  page: ResolvablePage,
  view: {
    readonly ancestors: readonly Ancestor[];
    readonly categoryCrumbs: readonly Breadcrumb[];
    readonly category: string | null;
    readonly subcategory: string | null;
    readonly hideStartLinks: boolean;
  },
): PublicPage {
  return {
    url: page.url,
    frontmatter: {
      ...page.frontmatter,
      title: page.title,
      ...(page.description ? { description: page.description } : {}),
    },
    body_markdown: page.bodyMarkdown,
    form_id: page.formId,
    hide_start_links: view.hideStartLinks,
    breadcrumbs: [
      ...view.categoryCrumbs,
      ...view.ancestors.map((ancestor) => ({
        name: ancestor.title,
        url: ancestor.url,
      })),
      { name: page.title, url: page.url },
    ],
    category: view.category,
    subcategory: view.subcategory,
    visibility: hiddenFrom("public", page, view.ancestors)
      ? "preview"
      : "public",
    published_at: page.publishedAt?.toISOString() ?? null,
    content_updated_at: page.contentUpdatedAt.toISOString(),
    updated_at: page.updatedAt.toISOString(),
  };
}
