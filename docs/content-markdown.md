# govbbmarkd: GovBB content Markdown

Use ordinary Markdown for prose, headings, links, lists, quotations, images and code. Page metadata supplies the page title; normally start body headings at level 2.

Content components use named colon fences. Close every component. When nesting components, use a longer fence for the outer block.

| Component      | Rendering                                                         |
| -------------- | ----------------------------------------------------------------- |
| `actions`      | `ButtonGroup`                                                     |
| `action`       | `LinkButton`, or the existing form-start adapter for form targets |
| `details`      | `ShowHide`                                                        |
| `table`        | `Table`, `TableHeader`, `TableCell`                               |
| `summary-list` | `SummaryList`                                                     |
| `summary-item` | A summary row: label is the key, body is the value                |
| `contact`      | A collection record's selected details, read by the host          |
| `highlights`   | Teal cards, two to a row on wider screens                         |
| `highlight`    | A card: its `title` over its text                                 |
| `muted`        | A grey paragraph; smaller with the `caption` flag                 |

These mappings use `@govtech-bb/react@1.0.0-alpha.29`. Accordion authoring is not enabled: that package does not export the documented accordion components. There are no `start`, `service-list`, `service` or `faq` directives. Service listings belong to the application, not the page body.

## Actions

```md
::::actions
:::action{href="/apply"}
Apply now
:::

:::action{href="/guidance" variant="secondary"}
Read guidance
:::
::::
```

An action can also stand alone. Its body is one inline label: text, emphasis, strong text, deleted text, inline code or line breaks. Links, images, HTML and block content are not allowed inside the label.

`primary` is the default variant; `secondary` is the other supported variant. A group contains only actions and has at most one primary action.

Choose exactly one destination:

| Attribute                  | Destination                                     |
| -------------------------- | ----------------------------------------------- |
| `href="/apply"`            | A URL accepted by the shared content URL policy |
| `target="form"`            | The page's linked form                          |
| `form="birth-certificate"` | A registered form identified by that ID         |

```md
:::action{target="form"}
Start now
:::
```

The one pair allowed is `target="form"` with an `href`: the page's Start button, going to that address, usually the page's own `/start` page. It renders as the same Start link as `target="form"`, so it is hidden whenever the `/start` page or the form is.

```md
:::action{target="form" href="/family-birth-relationships/get-birth-certificate/start"}
Complete the online form
:::
```

Form identifiers start with an ASCII letter or number and contain only letters, numbers, `_` and `-`. The public renderer resolves form destinations and keeps the existing form availability checks, start-link visibility rules and analytics. An explicit form ID is not replaced by the page's linked form. The words “Start now” have no special behaviour.

## Details

```md
:::details[Accepted identification]
Bring a passport or national identity card.
:::
```

The summary is plain text. The body accepts Markdown. Details must not contain another details component. Use this for supporting information, not required instructions or the main action.

## Tables

```md
:::table[Application fees]{row-headers="first" numeric-columns="2"}
| Service | Fee (BBD) |
| --- | ---: |
| Certificate | 50 |
| Replacement | 25 |
:::
```

A table component requires a plain-text caption and exactly one GFM table. Every row must have the same number of cells.

- `row-headers="first"` makes the first cell of each body row a row header. Omit it, or use `none`, for ordinary cells.
- `numeric-columns="2,3"` identifies numeric columns, counting from 1. Each number must identify an existing column and must appear only once.

Column headers use `scope="col"`; row headers use `scope="row"`. The design-system table provides a keyboard-focusable scroll region labelled by the caption. Ordinary, uncaptioned Markdown tables retain their existing rendering for compatibility.

## Summary lists

```md
::::summary-list
:::summary-item[Fee]
BBD **50**
:::

:::summary-item[Documents]

- Identification
- Proof of address
  :::
  ::::
```

A summary list contains only summary items. Each item needs a plain-text key and belongs directly inside a summary list. Values accept Markdown. This is for authored facts; application-generated check-your-answers data remains application-owned.

## Contact details

```md
### DEM Emergency Line

::contact{collection="contacts" record="dem-emergency-line" fields="phone"}
```

Use a leaf `::contact` with `collection`, `record` and comma-separated `fields` in that order. The page owns the heading; the record owns its phone number, email and other details. An empty record or field list is allowed while setting up a block. A label, body or extra attribute is not allowed.

Landing reads the public collection at request time. A missing record or failed read renders nothing; the editor shows a warning. Phone, email and website links pass the shared content URL check. Ten-digit Barbados phone numbers get the international `+1` prefix; short codes such as `211` are left alone.

The editor and landing share `@govtech-bb/govbbmarkd/contact-record`. This replaces #3185's original `block-kit` reuse decision; that package was retired in #3589.

## Facts from a data collection

```md
Call :fact[the Barbados Drug Service]{collection="contacts" record="barbados-drug-service" field="phone"} for advice.
```

A fact is one value from a record in a data collection, such as a department's phone number, in a line of text. Change the record and every page that shows it changes, with no page edit. Use a fact in inline Markdown, except in an action's label. The text in its brackets is optional: it shows in place of the value if the record or field has gone, and without it nothing shows. Phone numbers, email addresses and websites are links, except inside link text. If a collection, record or field has surrounding spaces, edit that fact in Markdown source so the spaces are preserved.

## Highlights and muted text

```md
::::highlights
:::highlight{title="Water"}
Store at least 3 gallons of drinking water per person for 3 days.
:::
::::

:::muted{caption}
The checklist saves your progress on this device.
:::
```

Highlights contain only highlight blocks. Each highlight belongs directly inside highlights, needs a `title`, and holds at most one paragraph of plain text, which can have line breaks. Muted text holds one paragraph; its only attribute is the `caption` flag, which takes no value. Neither takes a label. Muted text is retained for StormReady; new content should use ordinary paragraphs.

## Validation and editing

Unknown components, unsupported attributes, unsafe action URLs, invalid nesting and unclosed fences produce diagnostics with a code, line and column. Attributes are not arbitrary React props: authors cannot set classes, styles or event handlers through these directives.

The visual editor keeps the original Markdown bytes until a visual edit. After an edit it writes fenced action bodies and bracketed component labels. It can round-trip all the components above. Block settings edit action destinations, variants, disclosure summaries, table captions and summary keys. Set table header/numeric-column attributes in Markdown source.

Invalid or unsupported content stays in source mode without being discarded. Drafts can store incomplete source. The API rejects invalid public and preview writes with a `422` error on `body_markdown`, including the source location, without updating the stored page.

## Existing content

- Leaf actions such as `::action[Continue]{href="/next"}` remain readable.
- `:::details{summary="Help"}` remains readable. Do not combine it with a bracketed summary.
- Existing `<a data-start-link>` markers retain their resolution, availability and analytics behaviour.
- Existing `notice` blocks retain the local notice renderer. They are not mapped to `StatusBanner`.
- Static legacy HTML and contact tiles are retained. Old `<highlights>` and `<muted>` HTML still renders, and the editor writes it back as the directives above (#4151), except muted text in a quotation, which keeps its HTML. StormReady's contacts are converted to record-backed blocks in the v2 import snapshot (#3261), not in the static page. See [the import decision](../apps/editor_v2/docs/MARKDOWN.md#contact-details-and-the-stormready-import-3185-3261).

`compileContentMarkdown` escapes raw HTML by default. Landing explicitly selects the deprecated `{ html: "legacy" }` policy for existing trusted pages. The visual editor uses that policy only after its supported-node checks pass. Forms are outside this integration and retain their existing React Markdown renderer and URL policy.

Legacy mode sanitises raw HTML (#4296) with `rehype-sanitize`'s default schema, extended with the elements and attributes the components compile to and the legacy tags above. It removes `<script>`, `<style>`, `<iframe>`, `on*` and `style` attributes. As before, the URL check blanks a `javascript:` `href` or `src`. It keeps authored ids as they are, so it does not guard against DOM clobbering, and it does not stop links to other sites. It is a stopgap: escaping raw HTML (#3609) is the fix. Do not use legacy mode for untrusted input.

## Compiler ownership

`@govtech-bb/govbbmarkd` is the browser-safe compiler package in `packages/govbbmarkd`. It extends the existing Remark parser rather than introducing another Markdown grammar. It is shared by the editor, API and public renderer; it does not import content files or application services.

`parseContentMarkdown` returns the MDAST tree and located diagnostics, retaining the tree even when content is invalid. `parsePageComponent` returns a typed result with a discriminated component and destination type, or a `PageMarkdownError`. `stringifyContentMarkdown` handles Markdown escaping and nested fences. Full editor documents accept YAML frontmatter; API and landing bodies pass `{ frontmatter: false }` to parsing, compilation and analysis because their metadata is already separate. Leading body rules must not become a second metadata block.

`compileContentMarkdown` returns a tagged result containing the HAST tree, readable text, heading outline and sections, or located diagnostics. `analyzeContentMarkdown` returns text and structure even for incomplete drafts, with their diagnostics, but no render tree. Heading ids come from the compiled tree, including duplicate-heading suffixes. Generated permalink and footnote controls are excluded from readable text.

The optional `@govtech-bb/govbbmarkd/react` entry point owns common design-system rendering. The editor and landing share it; host overrides retain routing, form availability and analytics. Overrides also apply inside summary values and tables. Existing editor `PageHandler.render` callbacks retain their recursive conversion context through a deprecated compatibility adapter. The main package does not load React.

MDAST and HAST are intentional low-level compiler interfaces. Hosts own conversion to editor nodes and publication policy. The Lexical and landing adapters translate diagnostics into their established source-mode/rejection contracts; the API returns its typed `PageRejected` result. No page-storage migration is part of this change.

The content package re-exports legacy authoring helpers from `@govtech-bb/govbbmarkd/legacy` and the URL helper from `@govtech-bb/govbbmarkd/content-url`. Compatibility APIs carry `@deprecated` JSDoc. Legacy editor capability checks stay in the host rather than becoming language validation. The language package does not depend on the content package.

Landing search and API search rows now use AST-derived text. Existing API rows need the explicit `reindex-search` check/apply command documented in the [package README](../packages/govbbmarkd/README.md#compatibility-and-indexing). No reindex runs at startup. The deprecated chat app is not integrated.

The API adds a TypeScript project reference to govbbmarkd without changing its existing compiler flags. Enabling `exactOptionalPropertyTypes` currently fails in older code, including `src/import-estate.ts` and the auth/route tests. That compiler-option migration is separate from the Markdown contract.
