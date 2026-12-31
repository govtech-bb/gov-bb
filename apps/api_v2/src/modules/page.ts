/**
 * A content page: what it is, what the editor may send, and the rules every
 * layer shares about its url, its place in the hierarchy and its publication.
 */

import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { isSitePath } from "@govtech-bb/govbbmarkd/content-url";
import { LastEditedBy } from "./content-attribution";
import { EditVersion } from "./edit-concurrency";

/** Who may see a page, in the database enum's order. */
export const VISIBILITIES = ["public", "preview", "draft"] as const;

/** Parses who may see a page. */
export const Visibility = z.enum(VISIBILITIES);

/** Who may see a page. */
export type Visibility = z.infer<typeof Visibility>;

/**
 * What is left of a page's frontmatter once the fields with columns of their
 * own are taken out: title, description, category, visibility and form_id
 * are columns so filters need no JSON lookup, and are not repeated here.
 */
export const Frontmatter = z.object({
  lede: z.string().optional(),
  stage: z.string().optional(),
  service_type: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  source_url: z.string().optional(),
});

/** The frontmatter fields that did not become columns. */
export type Frontmatter = z.infer<typeof Frontmatter>;

/** Parses a content page's id, a UUID. */
export const PageId = z.guid().brand<"PageId">();

/** A parsed content page id. */
export type PageId = z.infer<typeof PageId>;

/** Parses a page's url: a path with no trailing slash, query or fragment. */
export const PageUrl = z
  .string()
  .max(512)
  .regex(
    /^(?:\/[^/?#]+)+$/,
    "Use / followed by non-empty path segments, without a trailing slash, query or fragment.",
  )
  .refine(
    isSitePath,
    "Use a site path without backslashes, whitespace or control characters.",
  )
  .refine(
    (url) => (segmentsOf(url).at(-1) ?? "").length <= 200,
    "The url's last segment, its slug, can be at most 200 characters.",
  )
  .describe("The site's routing key.");

/** Parses every field of a page its author sets. */
export const PageFields = z.object({
  url: PageUrl,
  category_id: z.guid().nullable(),
  parent_id: PageId.nullable().describe(
    "The page this one sits beneath, in the same category; null for a " +
      "page at the root of its category, which is what the category lists.",
  ),
  title: z.string().min(1).max(300),
  description: z.string().nullable(),
  visibility: Visibility,
  form_id: z.string().max(100).nullable(),
  body_markdown: z.string(),
  frontmatter: Frontmatter,
});

/** Every field of a page its author sets. */
export type PageFields = z.infer<typeof PageFields>;

/** Parses what a write sends: url, title and body, an optional id, and other fields that default when left out. */
export const NewPage = PageFields.partial({
  category_id: true,
  parent_id: true,
  description: true,
  visibility: true,
  form_id: true,
  frontmatter: true,
}).extend({ id: PageId.optional() });

/** A page as the editor sends it. The slug is derived from the url, never sent. */
export type NewPage = z.infer<typeof NewPage>;

/** A page as the editor reads it: its fields, plus what storage records. */
export const PageDocument = PageFields.extend({
  id: PageId,
  slug: z.string().describe("The url's last segment."),
  published_at: z.iso
    .datetime()
    .nullable()
    .describe(
      "Landing's `publish_date` for an imported page, else when the page " +
        "first went public; null until it has one.",
    ),
  created_at: z.iso.datetime(),
  updated_at: z.iso
    .datetime()
    .describe(
      "Content timestamp at millisecond precision; use version for write preconditions.",
    ),
});

/** A page as the editor reads it. */
export type PageDocument = z.infer<typeof PageDocument>;

/** An uncategorised root page as the editor's site pages list shows it. */
export const SitePageSummary = PageDocument.pick({
  id: true,
  title: true,
  url: true,
  visibility: true,
});

/** An uncategorised root page in the editor's site pages list. */
export type SitePageSummary = z.infer<typeof SitePageSummary>;

/**
 * Where a pending revision stands: an editor submits a `draft`, and an
 * approver rejects or publishes a `submitted` one (#3199). Taking the page
 * out of public view while it waits closes it as `discarded` (#3203), and so
 * does its submitter or a contributor taking it back (#4160).
 */
export const REVISION_STATUSES = [
  "draft",
  "submitted",
  "rejected",
  "published",
  "discarded",
] as const;

/** The statuses of a page's one open revision. */
export const OPEN_REVISION_STATUSES = ["draft", "submitted"] as const;

/**
 * What a revision asks for. An `edit` is a change someone made to a public
 * page. `visibility` and `removal` are requests from `import-pages`, for a
 * page a merged PR hid, showed or took out of the markdown (ADR 0129,
 * #4570). A request can wait on a page of any visibility, and approving one
 * changes nothing else about the page.
 */
export const REVISION_KINDS = ["edit", "visibility", "removal"] as const;

/** Parses where a pending revision stands. */
export const RevisionStatus = z.enum(REVISION_STATUSES);

/**
 * A change to a public page, saved apart from the live page, which citizens
 * keep seeing until an approver publishes the change.
 */
export const PendingRevision = z.object({
  id: z.guid(),
  page_id: PageId,
  status: RevisionStatus,
  kind: z
    .enum(REVISION_KINDS)
    .describe(
      "What it asks for: an `edit` to a public page, or a request from the " +
        "deploy import to change only the page's `visibility`, or for its " +
        "`removal`: publishing that deletes the page.",
    ),
  fields: PageFields.describe("The page as the change would make it."),
  live_updated_at: z.iso
    .datetime()
    .describe(
      "The live page's `updated_at` this revision was last saved over.",
    ),
  created_by: z.string().describe("The user id of whoever started it."),
  contributors: z
    .array(z.string())
    .describe(
      "The user id of everyone who saved to it, and of whoever submitted " +
        "an earlier, rejected round of it; none of them may approve it.",
    ),
  submitted_by: z
    .string()
    .nullable()
    .describe("The user id of whoever submitted it for review."),
  submitted_at: z.iso.datetime().nullable(),
  decided_by: z
    .string()
    .nullable()
    .describe(
      "The user id of the approver who rejected or published it, or of " +
        "whoever discarded it.",
    ),
  decided_at: z.iso.datetime().nullable(),
  comment: z.string().nullable().describe("Why the approver rejected it."),
  created_at: z.iso.datetime(),
  updated_at: z.iso
    .datetime()
    .describe(
      "Revision content timestamp; use the enclosing page version for write preconditions.",
    ),
});

/** A change to a public page, waiting for an approver. */
export type PendingRevision = z.infer<typeof PendingRevision>;

/** Parses why an approver rejected a revision. */
export const RevisionComment = z.string().trim().min(1).max(2000);

/** One field a revision changes, as the live page has it and as the revision would make it. */
export const FieldChange = z.object({
  field: PageFields.keyof(),
  live: z.unknown(),
  proposed: z.unknown(),
});

/** One field a revision changes. */
export type FieldChange = z.infer<typeof FieldChange>;

/**
 * The site's preview token, for an editor to build a page's review link
 * (#4335). Only an editor's read of an open (`draft` or `submitted`) change
 * carries it, and only when the site has one.
 */
const PreviewToken = z
  .string()
  .optional()
  .describe(
    "The site's preview token, for the page's review link: its live url " +
      "with `?preview=<token>`. Present only while the change is a draft or " +
      "waits for review, and the site has a preview token. It is the one " +
      "token the whole site shares: anyone holding it can see every " +
      "preview page and form, and every open change. Share it only with " +
      "the reviewer.",
  );

/** A pending revision, with what it changes against the live page. */
export const RevisionView = PendingRevision.extend({
  version: EditVersion,
  changes: z
    .array(FieldChange)
    .describe(
      "The fields whose proposed value differs from the live page's, in " +
        "field order. Empty when the revision matches the live page.",
    ),
  preview_token: PreviewToken,
});

/** A pending revision, with what it changes. */
export type RevisionView = z.infer<typeof RevisionView>;

/** A revision waiting for review, as the review queue lists it (#3202). */
export const ReviewQueueEntry = z.object({
  id: z.guid(),
  page_id: PageId,
  kind: PendingRevision.shape.kind,
  title: z.string().describe("The page's title as the change would make it."),
  url: z.string().describe("The page's url as the change would make it."),
  submitted_by: z.string().describe("The user id of whoever submitted it."),
  submitted_by_name: z
    .string()
    .nullable()
    .describe("Their name, or null when their account is gone."),
  submitted_at: z.iso.datetime(),
  updated_at: z.iso
    .datetime()
    .describe("The revision's version, as `GET /pages/{id}/revision` has it."),
});

/** A revision waiting for review. */
export type ReviewQueueEntry = z.infer<typeof ReviewQueueEntry>;

/** A page as the editor opens and saves it: the live page with its pending revision, if any, laid over it. */
export const EditorPage = PageDocument.extend({
  version: EditVersion,
  last_edited_by: LastEditedBy,
  pending_revision: z
    .object({
      status: RevisionStatus.exclude(["published", "discarded"]),
      comment: z
        .string()
        .nullable()
        .describe("Why an approver rejected it; null unless rejected."),
      preview_token: PreviewToken,
    })
    .nullable()
    .describe(
      "Set when the page is public and has a change waiting for an approver, " +
        "or a rejected one that has not been replaced. The fields and " +
        "`updated_at` are then the revision's, and citizens still see the " +
        "live page.",
    ),
});

/** A page as the editor opens and saves it. */
export type EditorPage = z.infer<typeof EditorPage>;

/**
 * Parses what a save sends: every field, since a save replaces the page and
 * defaults none, except `parent_id`. Leaving that out keeps the page's parent,
 * so a client that does not know about the hierarchy cannot detach a
 * sub-page, and so publish it, by omission.
 */
export const SaveFields = PageFields.partial({ parent_id: true });

/** What a save sends. */
export type SaveFields = z.infer<typeof SaveFields>;

/** A page's stored values, as a write sets them. */
export interface PageValues {
  readonly url: string;
  readonly slug: string;
  readonly categoryId: string | null;
  readonly parentId: PageId | null;
  readonly title: string;
  readonly description: string | null;
  readonly visibility: Visibility;
  readonly formId: string | null;
  readonly bodyMarkdown: string;
  readonly frontmatter: Frontmatter;
}

/** A url's path segments: `/a/b` → `["a", "b"]`. */
export function segmentsOf(url: string): string[] {
  return url.split("/").filter(Boolean);
}

/** The slug a bare `/<slug>` url names, or null for a url of more levels. */
export function bareSlugOf(url: string): string | null {
  const segments = segmentsOf(url);
  return segments.length === 1 ? (segments[0] ?? null) : null;
}

/** A page's fields with what a write left out filled in: an unfiled, formless draft at its category's root. */
export function withDefaults(page: NewPage): PageFields {
  return {
    url: page.url,
    category_id: page.category_id ?? null,
    parent_id: page.parent_id ?? null,
    title: page.title,
    description: page.description ?? null,
    visibility: page.visibility ?? "draft",
    form_id: page.form_id ?? null,
    body_markdown: page.body_markdown,
    frontmatter: page.frontmatter ?? {},
  };
}

/** A page's fields as storage keeps them, the slug derived from the url. */
export function pageValues(fields: PageFields): PageValues {
  return {
    url: fields.url,
    slug: segmentsOf(fields.url).at(-1) ?? "",
    categoryId: fields.category_id,
    parentId: fields.parent_id,
    title: fields.title,
    description: fields.description,
    visibility: fields.visibility,
    formId: fields.form_id,
    bodyMarkdown: fields.body_markdown,
    frontmatter: fields.frontmatter,
  };
}

/** A sub-page that names no category takes its parent's. */
export function placedUnder(
  fields: PageFields,
  parentCategoryId: string | null,
): PageFields {
  return fields.parent_id !== null && fields.category_id === null
    ? { ...fields, category_id: parentCategoryId }
    : fields;
}

/** A page cannot sit beneath itself, directly or further down. */
export function cycleOf(
  id: PageId,
  parentId: PageId,
  ancestorIds: readonly string[],
): PageRejected | null {
  return parentId === id || ancestorIds.includes(id)
    ? new PageRejected([
        { field: "parent_id", message: "A page cannot be its own sub-page." },
      ])
    : null;
}

/** What creating a page writes: published now if it starts public. */
export function creationOf(
  id: PageId | undefined,
  fields: PageFields,
  now: Date,
) {
  return {
    id,
    values: pageValues(fields),
    publishedAt: fields.visibility === "public" ? now : null,
  };
}

/**
 * What saving `fields` over the stored page writes. The version moves
 * strictly forward, so two saves in one millisecond still differ, and
 * publication is stamped the first time the page goes public and never moves
 * after that.
 */
export function revisionOf(
  current: PageDocument,
  fields: PageFields,
  now: Date,
) {
  const updatedAt = new Date(
    Math.max(now.getTime(), Date.parse(current.updated_at) + 1),
  );
  const publishedAt =
    current.published_at !== null
      ? new Date(current.published_at)
      : fields.visibility === "public"
        ? updatedAt
        : null;
  return { values: pageValues(fields), updatedAt, publishedAt };
}

/**
 * What the editor works on: the live page, or its current revision laid over
 * it. A published revision is the live page, and a discarded one is gone, so
 * neither is laid over. Nor is an import's request: it is not an edit to
 * carry on with.
 */
export function workingCopy(
  live: PageDocument,
  revision: PendingRevision | null,
): Omit<EditorPage, "last_edited_by" | "version"> {
  if (
    revision === null ||
    revision.kind !== "edit" ||
    revision.status === "published" ||
    revision.status === "discarded"
  )
    return { ...live, pending_revision: null };
  return {
    ...live,
    ...revision.fields,
    slug: segmentsOf(revision.fields.url).at(-1) ?? "",
    updated_at: revision.updated_at,
    pending_revision: { status: revision.status, comment: revision.comment },
  };
}

/** A page's own fields, without what storage records. */
export function fieldsOf(page: PageDocument): PageFields {
  return {
    url: page.url,
    category_id: page.category_id,
    parent_id: page.parent_id,
    title: page.title,
    description: page.description,
    visibility: page.visibility,
    form_id: page.form_id,
    body_markdown: page.body_markdown,
    frontmatter: page.frontmatter,
  };
}

/**
 * The page as publishing the revision would make it. An import's request
 * changes at most the visibility, of the page as it stands now: its content
 * may have been updated since the request was made.
 */
export function proposedFields(
  live: PageDocument,
  { kind, fields }: Pick<PendingRevision, "kind" | "fields">,
): PageFields {
  if (kind === "edit") return fields;
  return kind === "visibility"
    ? { ...fieldsOf(live), visibility: fields.visibility }
    : fieldsOf(live);
}

/** The fields a revision changes against the live page, in field order. */
export function changesOf(live: PageFields, fields: PageFields): FieldChange[] {
  return PageFields.keyof()
    .options.filter((field) => !isDeepStrictEqual(live[field], fields[field]))
    .map((field) => ({ field, live: live[field], proposed: fields[field] }));
}

/**
 * What saving `fields` into a public page's pending revision writes. Its
 * version moves strictly past both the live page's and the revision's, so a
 * client holding either one conflicts rather than overwriting the other. A
 * save over a rejected revision starts a new draft by the saver, which keeps
 * the rejected one's contributors, and its submitter, as `inheritedFrom`
 * says: it starts from their content.
 */
export function pendingRevisionOf(
  live: PageDocument,
  revision: PendingRevision | null,
  fields: PageFields,
  actorId: string,
  now: Date,
) {
  const versions = [live.updated_at, revision?.updated_at ?? live.updated_at];
  const updatedAt = new Date(
    Math.max(now.getTime(), ...versions.map((at) => Date.parse(at) + 1)),
  );
  const contributors =
    revision?.status === "rejected"
      ? inheritedFrom(revision)
      : (revision?.contributors ?? []);
  return {
    fields,
    liveUpdatedAt: new Date(live.updated_at),
    updatedAt,
    createdBy:
      revision === null || revision.status === "rejected"
        ? actorId
        : revision.created_by,
    contributors: contributors.includes(actorId)
      ? contributors
      : [...contributors, actorId],
  };
}

/**
 * Who a revision started from a rejected one counts as having changed it:
 * the rejected one's contributors and its submitter. None of them may
 * approve the new round (ADR 0134), so resubmitting it under someone else's
 * name can't let its earlier submitter approve it.
 */
export function inheritedFrom(rejected: PendingRevision): string[] {
  const { contributors, submitted_by: submitter } = rejected;
  return submitter === null || contributors.includes(submitter)
    ? [...contributors]
    : [...contributors, submitter];
}

/** One field a write cannot have as sent. */
export interface FieldError {
  readonly field: string;
  readonly message: string;
}

/** A write the rules or the database refused: an unknown category or parent, a taken url, a loop. */
export class PageRejected extends Error {
  /** Stable protocol-projection discriminator. */
  readonly _tag = "PageRejected" as const;
  /** The refused fields, each with what the editor can do about it. */
  constructor(readonly errors: readonly FieldError[]) {
    super(`${errors.length} validation error(s)`);
  }
}

/** A save named a page that does not exist. */
export class PageNotFound extends Error {
  /** Stable protocol-projection discriminator. */
  readonly _tag = "PageNotFound" as const;
  /** The id that matched nothing. */
  constructor(readonly id: PageId) {
    super(`No document with id ${id}`);
  }
}

/** A save lost to a write its caller had not read. */
export class PageConflict extends Error {
  /** Stable protocol-projection discriminator. */
  readonly _tag = "PageConflict" as const;
  /** The page that changed underneath the caller. */
  constructor(readonly documentId: PageId) {
    super(
      "This page was changed somewhere else since you opened it. Reload to see the current version.",
    );
  }
}

/** There is no revision in the state the operation acts on. */
export class RevisionNotFound extends Error {
  /** Stable protocol-projection discriminator. */
  readonly _tag = "RevisionNotFound" as const;
}

/**
 * A revision is not in the state the operation needs: a submission of one
 * already waiting for review, or a decision on one never submitted.
 */
export class RevisionStateConflict extends Error {
  /** Stable protocol-projection discriminator. */
  readonly _tag = "RevisionStateConflict" as const;
  /** `reason` is the 409's `error`. */
  constructor(
    readonly reason: "under_review" | "not_submitted",
    message: string,
  ) {
    super(message);
  }
}

/** An editor tried to discard a revision they neither changed nor submitted (#4160). */
export class NotRevisionAuthor extends Error {
  /** Stable protocol-projection discriminator. */
  readonly _tag = "NotRevisionAuthor" as const;
  constructor() {
    super("You can only discard a change you made or submitted.");
  }
}

/** Content storage could not complete an operation. The cause can carry SQL parameters, so it is never logged or sent. */
export class ContentStoreUnavailable extends Error {
  /** Stable protocol-projection discriminator. */
  readonly _tag = "ContentStoreUnavailable" as const;
  /** The storage operation that failed, safe to log. */
  constructor(
    readonly operation: string,
    cause: unknown,
  ) {
    super(`Content storage failed during ${operation}.`, { cause });
  }
}
