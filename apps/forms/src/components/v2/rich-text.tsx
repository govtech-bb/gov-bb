import { Fragment, type ReactNode } from "react";
import {
  resolveRichText,
  type RichTextContext,
  type Segment,
  type TextSegment,
} from "@govtech-bb/form-runtime";
import type { v2 } from "@govtech-bb/form-types";

// Responsible for showing a v2 rich text as React nodes (#4235). Resolution
// (references, fallbacks, link safety) is form-runtime's resolveRichText, so
// the page reads the same as the email; this only turns its segments into
// elements, the way segmentsToHtml turns them into HTML.

const TAGS = {
  bold: "strong",
  italic: "em",
  underline: "u",
  strikethrough: "s",
  code: "code",
} as const;

function renderText(segment: TextSegment, key: number): ReactNode {
  if ("break" in segment) return <br key={key} />;
  // The first mark is outermost, as in segmentsToHtml.
  const marked = (segment.marks ?? []).reduceRight<ReactNode>((inner, mark) => {
    const Tag = TAGS[mark];
    return <Tag>{inner}</Tag>;
  }, segment.text);
  return <Fragment key={key}>{marked}</Fragment>;
}

function renderSegment(segment: Segment, key: number): ReactNode {
  return "link" in segment ? (
    <a key={key} href={segment.link}>
      {segment.content.map(renderText)}
    </a>
  ) : (
    renderText(segment, key)
  );
}

export function RichText({
  value,
  context,
}: {
  value: v2.RichText;
  context: RichTextContext;
}) {
  return <>{resolveRichText(value, context).map(renderSegment)}</>;
}
