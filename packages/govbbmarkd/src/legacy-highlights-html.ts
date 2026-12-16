import { decodeHTMLAttribute, decodeHTMLStrict } from "entities";
import type { PhrasingContent, RootContent } from "mdast";
import { HTML_BREAK } from "#govbbmarkd/html-break";

/** A retained highlight: its title, and its text with any line breaks. */
export interface LegacyHighlight {
  readonly title: string;
  readonly text: PhrasingContent[];
}

const HIGHLIGHT = new RegExp(
  String.raw`<highlight\s+title="([^"]*)"\s*>((?:[^<]|${HTML_BREAK.source})*)<\/highlight>`,
  "gi",
);

// HTML collapses these, as landing draws the text; a non-breaking space stays
const collapse = (value: string) => value.replace(/[\t\n\f\r ]+/g, " ");

function highlightText(body: string): PhrasingContent[] {
  return body.split(HTML_BREAK).flatMap((part, index) => {
    const value = collapse(decodeHTMLStrict(part));
    const text: PhrasingContent[] = value ? [{ type: "text", value }] : [];

    return index ? [{ type: "break" }, ...text] : text;
  });
}

/** @deprecated Reads highlights HTML so pages not yet rewritten stay editable; write `::::highlights` instead. */
export function parseLegacyHighlights(
  node: RootContent,
): LegacyHighlight[] | undefined {
  if (node.type !== "html") return;

  const inner = /^<highlights>([\s\S]*)<\/highlights>$/i.exec(node.value)?.[1];

  // Only highlights, with nothing but whitespace between them
  if (
    inner === undefined ||
    !/^[\t\n\f\r ]*$/.test(inner.replace(HIGHLIGHT, ""))
  )
    return;

  const highlights = [...inner.matchAll(HIGHLIGHT)].map(
    ([, title = "", body = ""]) => ({
      title: decodeHTMLAttribute(title),
      text: highlightText(body),
    }),
  );

  return highlights.length ? highlights : undefined;
}
