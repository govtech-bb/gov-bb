# 0146. Landing shows an api_v2 outage, never the static markdown

**Date:** 2026-12-16
**Status:** Accepted
**Related:** [#4337](https://github.com/govtech-bb/gov-bb/issues/4337) (this
decision), [#3220](https://github.com/govtech-bb/gov-bb/issues/3220) (split
from), [#3165](https://github.com/govtech-bb/gov-bb/issues/3165) (the epic),
[#2944](https://github.com/govtech-bb/gov-bb/issues/2944) (the rule this
replaces), [#4044](https://github.com/govtech-bb/gov-bb/issues/4044) (the
error page), [#4338](https://github.com/govtech-bb/gov-bb/issues/4338) and
[#4339](https://github.com/govtech-bb/gov-bb/issues/4339) (CDN caching),
[#4340](https://github.com/govtech-bb/gov-bb/issues/4340) (deleting the
markdown), [#4079](https://github.com/govtech-bb/gov-bb/issues/4079) (tool
data), [ADR 0132](./0132-category-write-rules.md),
[ADR 0140](./0140-interactive-tools-keep-their-code-in-landing-and-read-their-data-from-api-v2.md)

## Context

When `VITE_API_V2_URL` is set, landing reads each page from api_v2. Until
now, when that read failed, landing served the static markdown in
`apps/landing/src/content` with a normal 200 and
`x-content-source: static-fallback`. `/services` showed an empty list and
search answered from the static pages alone.

That rule came from #2944, when every page still had a static copy and pages
moved to api_v2 a few at a time. No ADR records it; it is written only in
`docs/summaries/2026-10-06-landing-api-v2-fallback.md`.

After cutover the markdown is not what editors publish. It has none of the
edits, takedowns, new pages or category changes made in editor_v2, and a page
hidden in editor_v2 comes back with its old static visibility. Visitors get a
200, so nothing tells them the page may be wrong.

Failures do happen. Landing's Amplify logs from 16 Nov to 16 Dec 2026 show
17,141 `timeout` lines on sandbox (most of them 24 to 27 Nov, before the
#3935 fix; since then 1 to 46 a day, plus 118 in one second on 16 Dec at
14:04 UTC) and 9,574 on staging (up to 65 a day since). `compile`,
`bad_redirect` and `preview_token` did not fire on either.

## Decision

**Once landing reads from api_v2, it never serves static content on an
api_v2 failure.** It shows that the page is not available.

| What happened | What the visitor gets |
| --- | --- |
| api_v2 failed, and landing has a kept copy of the page | The kept copy (`x-content-source: api_v2-stale`), as before |
| api_v2 failed (`status`, `timeout`, `network`, `malformed`, `no_target`, or the breaker is open), and no kept copy | The "temporarily unavailable" page: HTTP 503, `Cache-Control: no-store`, `Retry-After: 30` |
| api_v2 answered with something landing can't use (`compile`, `bad_redirect`, `preview_token`) | The error page (#4044): HTTP 500 |
| api_v2 answered 404 | A 404, as before (#4325) |

- **Retry once.** A `timeout` or `network` failure is tried once more before
  it counts. There is no retry while the breaker is open, and none for a
  `status` (a 5xx, 408 or 429): api_v2 answered. A read counts once toward the
  breaker and logs one `api_v2_fallback` line, whatever its attempts.
- **Every page read that a response needs follows the rule:** a content page,
  the parent page an old `/start` address redirects to, a category listing,
  `/services` (the catalog) and search (the search documents). The bare-slug
  redirect worked out from the static registry no longer runs on a failure.
- **A read that only feeds part of a page leaves that part out.** The page
  still shows. These are: the header's About Barbados link and the home
  page's category list (the category tree), the home page's suggestions and
  popular searches, the search box's suggestions (the search documents), a
  `/start` step's borrowed meta description, and contact blocks.
- **The 503 is set outside the router.** TanStack Router answers a failed
  loader with 500. A loader throws `apiV2Unavailable`, the root route adds
  `Retry-After`, and the server entry (`apps/landing/src/server.ts`) turns a
  500 with `Retry-After` into a 503 (`apps/landing/src/lib/api-v2-unavailable.ts`).
- **What does not change:**
  - With `VITE_API_V2_URL` unset, landing serves only the static content.
    The rollback in `docs/landing-api-v2-rollback.md` depends on it.
  - Interactive tools keep ADR 0140's fallback to their in-code data, and
    their `x-content-source` values, until #4079.
  - A url api_v2 `rejected` (a 4xx other than 404, 408 and 429) still falls
    back to the static registry.
  - The sitemap still lists the static pages when the catalog read fails.

This replaces #2944's fail-open rule.

## Consequences

- An outage is visible. A visitor sees that the page is not available, not
  a page that may be out of date. Crawlers get a 503 with `Retry-After`,
  which tells them to come back, not to drop the page.
- The #3364 alert on `api_v2_fallback` lines matters more: a failure is now
  something visitors see.
- A page view can wait longer during an outage. A read that times out takes
  two 750 ms attempts, so the #3148 budget for one page read is now
  2 × 750 + 300 ms. A page view can make four reads in a row: the
  site-version check (300 ms, not retried), the category tree, the category
  listing (asked directly when the tree read failed, for any one- or
  two-segment address) and the page. If every read times out, a visitor on
  an instance whose breaker is still closed waits about 0.3 + 3 × 1.5 =
  4.8 s for the unavailable page, up from about 2.55 s. The breaker doesn't
  shorten that view: its page read is the third failure, the one that
  opens it.
- A `compile` answer is cached like any answer, so it replaces the kept copy
  of that page: visitors get the error page until an editor fixes the
  markdown, where before they got the static copy. Before this change, none
  of these fired on sandbox or staging in a month.
- `static-fallback` now comes only from tool routes. The api_v2 smoke
  (#3140) reports a 503 as `HTTP 503`.
- Caching pages at the CDN (#4338, #4339) would let a visitor see a recent
  copy during an outage. Until then, the only copy is the kept copy in each
  server instance's memory.

## Alternatives considered

- **Keep serving the markdown.** Rejected: after cutover it shows content
  that editors changed or took down, with nothing to say it is out of date.
- **Show the markdown with a banner saying it may be out of date.** Rejected:
  a page an editor took down would still show, and visitors would still act
  on old content.
- **Drop the kept copy as well.** Rejected: the kept copy is api_v2's own
  content from minutes ago, and it keeps most pages up during a short
  outage.
