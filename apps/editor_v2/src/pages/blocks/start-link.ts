import { actionLabel } from "@govtech-bb/govbbmarkd";
import {
  parseLegacyPageStartLink,
  serializeLegacyPageStartLink,
} from "@govtech-bb/govbbmarkd/legacy";
import { $isQuoteNode } from "@lexical/rich-text";
import type { LexicalNode } from "lexical";
import { phrasing, UnsupportedPageContent } from "../markdown";
import { safePageUrl } from "../modules/text";
import { decorateButton } from "./actions";
import { defineBlock } from "./define-block";
import { PageComponentNode } from "./node";
import "./buttons.css";

declare module "./node" {
  interface PageComponentKinds {
    start: true;
  }

  /** Without an href, a Start marker goes to the page's linked form. */
  interface PageComponentAttributes {
    href?: string;
  }
}

/**
 * An existing `<a data-start-link>` marker, kept as it was written: retained only for existing serialized editor states
 * and HTML markers. New Start buttons are actions taking readers to the linked form (see ./actions). A marker with an
 * `href` opens and saves as `:::action{target="form" href="…"}`, and one without saves as `:::action{target="form"}`, as a
 * new Start button is (#4134), unless it can't be one: as a quotation's own line, which holds only inline content, or
 * without a valid label. An empty `href` stays a marker too.
 */
export const startLink = defineBlock({
  key: "page-start-link",
  kinds: [{ kind: "start", shadowRoot: false, traits: ["button"], decorate: decorateButton }],
  markdown: [
    {
      accepts: (node) => !!parseLegacyPageStartLink(node),
      // A Start button read from a quoted marker is written back as one (see ./index.ts: this comes before actions)
      owns: (node) =>
        node instanceof PageComponentNode &&
        (node.getKind() === "start" ||
          (node.getKind() === "action" &&
            node.getAttributes().target === "form" &&
            $isQuoted(node))),
      $import(node, context) {
        const start = parseLegacyPageStartLink(node);

        if (!start) throw new UnsupportedPageContent(node);

        if (start.href !== undefined && !safePageUrl(start.href))
          throw new UnsupportedPageContent(node, "This link destination needs source editing");

        // A marker with an address and a label is the action form's Start button to that address. One with an empty
        // address or no label can't be written as an action, so it stays a marker until it is corrected.
        const action = !!start.href && actionLabel(start.label);

        return [
          new PageComponentNode(
            action ? "action" : "start",
            start.href === undefined ? {} : { ...(action && { target: "form" }), href: start.href },
          ).append(...start.label.flatMap((child) => context.$import(child))),
        ];
      },
      $export(node, context) {
        if (!(node instanceof PageComponentNode)) throw new Error("Expected a Start button");
        const label = phrasing(node.getChildren().flatMap((child) => context.$export(child)));
        const { href } = node.getAttributes();

        if (href !== "" && !$isQuoted(node) && actionLabel(label))
          return [
            {
              type: "containerDirective",
              name: "action",
              attributes: { target: "form", ...(href && { href }) },
              children: [{ type: "paragraph", children: label }],
            },
          ];

        return [{ type: "html", value: serializeLegacyPageStartLink(label, href) }];
      },
    },
  ],
});

// Only a quotation's own lines are inline: a list or an action group in one holds blocks, so its buttons stay actions
function $isQuoted(node: LexicalNode) {
  return $isQuoteNode(node.getParent());
}
