import type { Root as HtmlRoot, RootContent } from "hast";
import type { Root as MarkdownRoot } from "mdast";
import type { Handlers } from "mdast-util-to-hast";
import { unified } from "unified";
import remarkRehype from "remark-rehype";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, {
  defaultSchema,
  type Options as Schema,
} from "rehype-sanitize";
import rehypeSlug from "rehype-slug";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import {
  parseContentMarkdown,
  type PageMarkdownError,
  type MarkdownParseOptions,
} from "#govbbmarkd/page-markdown";
import {
  readMarkdownDocument,
  type MarkdownDocument,
} from "#govbbmarkd/markdown-document";
import componentDirectives from "#govbbmarkd/plugins/component-directives";
import contentUrls from "#govbbmarkd/plugins/content-urls";
import tableScopes from "#govbbmarkd/plugins/table-scopes";

/** @deprecated Raw HTML passthrough is only for existing pages; omit this option for escaped HTML. */
export interface LegacyMarkdownHtml {
  /** @deprecated Preserves legacy HTML that the legacy HTML schema allows; anything else is removed. */
  readonly html: "legacy";
}

/** Raw HTML is escaped unless a host explicitly opts into its legacy trusted-content policy. */
export type MarkdownCompileOptions = MarkdownParseOptions &
  ({ readonly html?: "escape" } | LegacyMarkdownHtml);

/** A validated document's renderable HTML tree and readable structure. */
export interface CompiledContentMarkdown extends MarkdownDocument {
  readonly hast: HtmlRoot;
}

/** Invalid authoring is a located diagnostic, not a thrown exception. */
export type MarkdownCompileResult =
  | { readonly ok: true; readonly value: CompiledContentMarkdown }
  | { readonly ok: false; readonly errors: readonly PageMarkdownError[] };

function escapeHtml() {
  return (tree: HtmlRoot) => {
    function visit(node: HtmlRoot | RootContent): void {
      if (!("children" in node)) return;
      node.children = node.children.map((child) =>
        child.type === "raw"
          ? { type: "text", value: child.value, position: child.position }
          : child,
      );
      for (const child of node.children) visit(child);
    }
    visit(tree);
  };
}

/**
 * What `legacy` keeps of raw HTML (#4296). After rehype-raw, component output
 * and authored HTML look the same, so this allows every element and attribute
 * the components compile to, and the legacy tags pages still use. It runs
 * before the plugins that add ids, classes and ARIA of their own. `label`,
 * `summary` and `title` are allowed on every element by the default schema.
 */
const legacyHtmlSchema: Schema = {
  ...defaultSchema,
  // Ids stay as authored, as before: footnotes, the outline and in-page links
  // depend on them. Prefixing them is GitHub's guard against DOM clobbering,
  // and #3609's `escape` is the real fix. `name` is still prefixed, because a
  // named `img` can override `document` properties.
  clobber: ["name"],
  tagNames: [
    ...(defaultSchema.tagNames ?? []),
    // Components
    "buttons",
    "collection-fact",
    "contact-record",
    "link-button",
    "notice",
    "show-hide",
    "summary-item",
    "summary-list",
    // Legacy HTML
    "contact",
    "contacts",
    "highlight",
    "highlights",
    "muted",
  ],
  attributes: {
    ...defaultSchema.attributes,
    a: [
      ...(defaultSchema.attributes?.a ?? []),
      "dataStartLink",
      "dataFormId",
      "variant",
    ],
    // A legacy contact draws its `tel` as a link
    contact: ["number", ["tel", /^tel:/i], "emergency"],
    "collection-fact": ["collection", "record", "field", "plain"],
    "contact-record": ["collection", "record", "fields"],
    "link-button": ["href", "variant"],
    muted: ["caption"],
    "summary-item": ["dataSummaryKey"],
    table: [
      ...(defaultSchema.attributes?.table ?? []),
      "dataCaption",
      "dataRowHeaders",
      "dataNumericColumns",
    ],
  },
  // `href` and `src` are left to contentUrls, which blanks unsafe ones as it
  // always has.
  protocols: {
    cite: defaultSchema.protocols?.cite ?? [],
    longDesc: defaultSchema.protocols?.longDesc ?? [],
  },
  strip: [...(defaultSchema.strip ?? []), "style"],
};

/** The editor's legacy preview marks the elements its own renderers replace. */
const legacyPreviewSchema: Schema = {
  ...legacyHtmlSchema,
  attributes: {
    ...legacyHtmlSchema.attributes,
    "*": [
      ...(legacyHtmlSchema.attributes?.["*"] ?? []),
      "dataGovbbmarkdRenderer",
    ],
  },
};

function markdownCompiler(
  html: "escape" | "legacy",
  handlers?: Handlers,
  sanitize = true,
) {
  return unified()
    .use(componentDirectives, handlers)
    .use(remarkRehype, { allowDangerousHtml: true, handlers })
    .use(
      html === "escape"
        ? [escapeHtml]
        : sanitize
          ? [
              rehypeRaw,
              [
                rehypeSanitize,
                handlers ? legacyPreviewSchema : legacyHtmlSchema,
              ],
            ]
          : [rehypeRaw],
    )
    .use(contentUrls)
    .use(tableScopes)
    .use(rehypeSlug)
    .use(rehypeAutolinkHeadings, {
      behavior: "append",
      content: { type: "text", value: "#" },
      properties: {
        ariaHidden: "true",
        className: ["anchor-heading"],
        tabIndex: -1,
      },
    })
    .freeze();
}

const escapedCompiler = markdownCompiler("escape");
const legacyCompiler = markdownCompiler("legacy");

/** @internal Compiles an already parsed tree; legacy React adapters may retain node renderers. */
export function compileMarkdownTree(
  root: MarkdownRoot,
  html: "escape" | "legacy",
  handlers?: Handlers,
): HtmlRoot {
  const compiler = handlers
    ? markdownCompiler(html, handlers)
    : html === "legacy"
      ? legacyCompiler
      : escapedCompiler;
  return compiler.runSync(root);
}

/**
 * @internal Test only: `legacy` without the sanitiser, so a test can prove the
 * sanitiser changes no page (#4296). Never render this tree.
 */
export function compileUnsanitizedLegacyMarkdown(
  source: string,
  options: MarkdownParseOptions = {},
): HtmlRoot {
  return markdownCompiler("legacy", undefined, false).runSync(
    parseContentMarkdown(source, options).root,
  );
}

/** Compiles validated Markdown without loading React, resolving references, or changing source bytes. */
export function compileContentMarkdown(
  source: string,
  options: MarkdownCompileOptions = {},
): MarkdownCompileResult {
  const parsed = parseContentMarkdown(source, options);
  if (parsed.errors.length) return { ok: false, errors: parsed.errors };
  const hast = compileMarkdownTree(parsed.root, options.html ?? "escape");
  return { ok: true, value: { hast, ...readMarkdownDocument(hast) } };
}

/**
 * Reads text and headings, including legacy HTML text, without executing or returning HTML.
 * Incomplete drafts retain their diagnostics; this analysis does not authorize publication.
 */
export function analyzeContentMarkdown(
  source: string,
  options: MarkdownParseOptions = {},
): MarkdownDocument & { readonly errors: readonly PageMarkdownError[] } {
  const parsed = parseContentMarkdown(source, options);
  const hast = compileMarkdownTree(parsed.root, "legacy");
  return { ...readMarkdownDocument(hast), errors: parsed.errors };
}
