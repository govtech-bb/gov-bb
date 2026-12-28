# api_v2 and editor_v2 refuse raw HTML in page Markdown (#4297)

## Context

api_v2 stored raw HTML in `body_markdown` on public and preview writes. Once #3609 makes landing escape it, the tags would show as text to citizens. #4297 moves the failure to save time, so the editor hears about it and citizens never see it.

## What we did

- govbbmarkd: an opt-in `rawHtml: "error"` on `parseContentMarkdown`. It reports each `html` node as a `raw-html` `PageMarkdownError` at the node's start.
- api_v2: `markdownRejection` passes the option, which covers create, update and revision publish. Drafts are still not checked.
- editor_v2: `preparePageSave` passes the option for a changed body only.
- Tests: `page-markdown.spec.ts`, `markdown-pages.test.ts` (the old "preserves legacy HTML" test is now the refusal), the `review.test.ts` approval case, and `page-sync.test.ts`. `app.test.ts` seeds now use `:::action` blocks instead of `<a data-start-link>`.

## Why we did it that way

- **The rule lives in govbbmarkd, not in api_v2 with `findRawHtml`.** One rule and one message serve both callers, and the editor refuses before the round trip. The cost is a parse option the library didn't need before.
- **Opt-in, not the default.** Landing's `compileContentMarkdown` fails on any parse error, so a default-on rule would stop landing rendering any page that still holds HTML until #3609 switches it to escaping. `findRawHtml` and the re-save script also have to keep reading HTML.
- **The editor checks only a changed body. api_v2 checks every public or preview body.** The editor leaves an unchanged legacy body to the API. api_v2 exempts drafts (confirmed 21 Dec), so a draft holding HTML stays editable. api_v2 checks the whole body of a public or preview save, changed or not, so a public or preview page that still holds HTML can't be saved, not even for a title change or to be hidden to preview, until it's re-saved without the HTML. That is why #4360 must clean staging first. A changed body is checked in the editor at every visibility, drafts included, as all the editor's parse errors already are.
- **An element is reported once per tag.** `<a …>…</a>` gives two errors on one line. The user chose to keep this: not every tag has a closing tag, and seeing both is fine.
- **The revision-publish case is in `review.test.ts`.** A save can't create a revision holding HTML, so the test writes it into the revision row, and that file already has the helpers and the "live content unchanged" checks.
- **The error shows in the editor's banner, not on a line marker.** `Line X, column Y: …` takes the same path as the existing body errors, and nothing in the editor maps a save error onto a source line. The parser counts lines from the body, so `preparePageSave` adds the frontmatter's lines. The number then matches the line in the editor's Markdown source. This corrects every body error on that path, not only raw HTML. Shannon's review found that before this, the number was always too small by the frontmatter's length.

## What we almost got wrong

The visual editor writes raw HTML itself: `<muted>` for muted text in a quotation (`pages/modules/muted.tsx`), and `<a data-start-link>` for a Start button in a quotation, with an empty href or with an invalid label (`pages/blocks/start-link.ts`). Once this rule is live, those saves would be refused with no way to fix them in the visual editor. The fix needs a product decision, so it is a separate issue, #4443, and it must merge before this one.

## Open questions

- Merge order: #4360 (re-save staging's pages that hold HTML) and #4443 must both be done first.
- Should `rawHtml: "error"` become the default once #3609 lands? Not before, because landing would refuse to render instead of escaping.
- Is the wording final? A content designer may want the message to name the block to use.
