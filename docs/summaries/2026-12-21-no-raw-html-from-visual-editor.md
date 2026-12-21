# editor_v2 never saves raw HTML from the visual editor (#4443)

## Context

#4297 (PR #4451) makes api_v2 and editor_v2 refuse raw HTML in a page body. The visual editor still wrote HTML itself in two cases: muted text that is a quotation's own line (`<muted>…</muted>`) and the legacy Start marker fallback (`<a data-start-link …>`) for a marker that was quoted, had an empty `href` or had a label `actionLabel` rejects. Once #4297 merges, an editor could build such a page and then be unable to save it. This must merge first.

## What we did

- `muted.tsx`: muted text whose direct parent is a quote saves as a plain paragraph. The `<muted>` writer is gone, and the legacy `<muted>` reader stays.
- `start-link.ts`: a marker with an empty `href` or an invalid label throws `UnsupportedPageContent` on import. Export always writes `:::action{target="form" …}`.
- `text.tsx`: the blockquote importer refuses a quotation whose own line is a legacy Start marker.
- Removed the code the change orphaned: `serializeLegacyPageStartLink` use, `$isQuoted`, `unquoted()` in `actions.tsx`, and the `<a data-start-link` branch in `lists.tsx`.

## Why we did it that way

- **Muted text drops its grey and keeps its text.** A quotation can't hold `:::muted`, there is no non-HTML Markdown form for it, and muted text is deprecated. The editor can build this shape (Turn into → Quote keeps a `PageMutedNode`), so the fix sits in `$export`, which covers Turn into, paste and drag alike. The check is the *direct* parent only, because muted text in a list in a quote is a list item's block and can still be `:::muted`.
- **Unconvertible Start markers open the page in source mode rather than being rewritten.** Moving a quoted marker out of its quote on import was rejected because opening a page would then change it. A pre-save error on the button was rejected because the visual editor can't build any of these shapes (quote insertion is limited to `quotable`), so it would be UI for nothing. After #4313 and #4360 no deployed database holds one.
- **The quoted check lives in the quote importer, not in `start-link.ts`.** `pageConversion.$import` passes no parent, so a handler can't tell that a marker is a quotation's own line. The blockquote importer already refuses children it can't hold, so the check sits beside that.
- **A quoted marker with no `href`** also opens in source mode. It is still a quotation's own line, and it would otherwise need the HTML writer this change removes.
- **The tests assert there is no `html` node**, not `rawHtml: "error"`, because that option only arrives with #4297. Once #4297 lands, the tests can switch to it.

## Open questions

- #4328 (a quote with a paragraph and a Start marker doesn't open in the visual editor) now opens in source mode, which doesn't meet its own acceptance criteria. The user chose to leave it open and close it as superseded after this merges.
- The `kept` branch in `scripts/legacy-html-resave.ts` is probably unreachable now. It was left in place.
