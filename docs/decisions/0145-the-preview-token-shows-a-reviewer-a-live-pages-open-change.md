# 0145. The preview token shows a reviewer a live page's open change

**Date:** 2026-12-16
**Status:** Accepted
**Related:** [#4331](https://github.com/govtech-bb/gov-bb/issues/4331) (the
story), [#4332](https://github.com/govtech-bb/gov-bb/issues/4332) (this
decision), [ADR 0028](./0028-content-preview-is-a-rollout-gate-not-a-confidentiality-boundary.md)
and [ADR 0099](./0099-shared-preview-cookie-unlocks-content-and-form-cross-app.md)
(the same position on the token), [ADR 0134](./0134-api-v2-roles-live-in-an-api-v2-table.md)
(who may approve a change)

## Context

When an editor saves a change to a public page, api_v2 keeps the change as the
page's open revision in `page_revisions`, as a `draft` or, once it is sent for
review, as `submitted`. Citizens keep seeing the live page until an approver
publishes the change.

Nobody outside editor_v2 can see that change. Editor_v2 needs a Google account
on the allow list. The site's preview link (the page's address with
`?preview=<PREVIEW_SECRET>`) makes landing send `x-preview-token` to api_v2,
but `GET /pages?url=` only read the live page, so the link only opened pages
that were entirely in Preview. An MDA reviewer, who has no editor account,
could not check a change to a live page before it was published.

## Decision

**With a valid `x-preview-token`, `GET /pages?url=` serves a public page's
open change: its `draft` or `submitted` revision, laid over the live page.**

- The page's fields are the revision's. The response adds
  `revision: { status, updated_at, changes }`. `changes` is the list of
  fields that differ from the live page, `{ field, live, proposed }` in field
  order: the same list, from the same function, that the editor's
  `GET /pages/{id}/revision` gives.
- The page is served at its **live** url, even when the revision changes the
  url. The new url is one of the `changes`, and nothing is served at it until
  the change is published.
- The breadcrumbs and category follow the revision, so the page reads as it
  will after it is published. A page above it that the reviewer may not see
  (a `draft` one) is left out of the trail. The response's `visibility` is
  then `preview`, because publishing the change would hide the page from the
  public.
- Whether the reviewer may see the page at all is decided on the live page
  and the pages above it now, not on where the change would put it.
- `updated_at` is the revision's. `content_updated_at` is the revision's only
  when it changes the title, description, body, frontmatter or form, as the
  database moves it when the change is published; otherwise it is the live
  page's.
- A `rejected`, `published` or `discarded` revision is not served. A reviewer
  then gets the live page, with no `revision` key.
- A read without the token does not read revisions. Its body, cache headers
  and ETag are the same as before.
- A reviewer's read stays `no-store`, as every preview read is.
- Only the page read changes. Category listings, navigation, the catalog,
  search and the sitemap keep the live values, and so do redirects and the
  trail shown on a page's sub-pages.

**The token stays a rollout gate, not a confidentiality boundary**, the
position ADRs 0028 and 0099 took. It already opened every page in Preview. It
now also opens every pending change to every live page, to anyone who holds
it. It is not tied to one page, one change or one person, and a link that is
forwarded keeps working until the secret is rotated.

## Consequences

- An MDA reviewer can check a change on the site, at the page's own address,
  with the link they already use and no sign-in.
- We accept that one leaked token shows every pending change on the site.
  Pending changes are "not published yet", not secret. Content that must stay
  secret until a set time must not be saved as a change to a live page.
- One-time links, each for one change, will replace the shared token for this
  use later. They are not part of #4331.
- A reviewer's read of a public page makes one more query, for its open
  revision, and one more for the trail when the revision moves the page under
  another parent. A read without the token makes no extra query.
- The page and its revision are read in separate queries. If the change is
  published or discarded between them, the reviewer gets the live page as it
  was read, which the next read corrects.
