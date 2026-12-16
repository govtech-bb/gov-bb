import {
  parseLegacyPageStartLink,
  serializeLegacyPageStartLink,
} from "@govtech-bb/govbbmarkd/legacy";
import { parsePageComponent } from "@govtech-bb/govbbmarkd";
import { $isQuoteNode } from "@lexical/rich-text";
import { $findMatchingParent, type LexicalNode } from "lexical";
import type { MarkdownNode } from "../definition";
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
 * Whether a Start marker can be saved as this action. Otherwise it is kept as it was written: govbbmarkd refuses the
 * action's label (one with no text, or only spaces), or the marker is in a quote, which holds no actions.
 */
export function $savesAsAction(
  node: LexicalNode,
  action: Extract<MarkdownNode, { type: "containerDirective" }>,
) {
  return !$findMatchingParent(node, $isQuoteNode) && parsePageComponent(action).ok;
}

/**
 * An existing `<a data-start-link>` marker: retained only for existing serialized editor states and HTML markers. One with
 * an href is kept as it was written. New Start buttons are actions taking readers to the linked form (see ./actions).
 */
export const startLink = defineBlock({
  key: "page-start-link",
  kinds: [{ kind: "start", shadowRoot: false, traits: ["button"], decorate: decorateButton }],
  markdown: [
    {
      accepts: (node) => !!parseLegacyPageStartLink(node),
      owns: (node) => node instanceof PageComponentNode && node.getKind() === "start",
      $import(node, context) {
        const start = parseLegacyPageStartLink(node);

        if (!start) throw new UnsupportedPageContent(node);

        if (start.href !== undefined && !safePageUrl(start.href))
          throw new UnsupportedPageContent(node, "This link destination needs source editing");

        return [
          new PageComponentNode(
            "start",
            start.href === undefined ? {} : { href: start.href },
          ).append(...start.label.flatMap((child) => context.$import(child))),
        ];
      },
      $export(node, context) {
        if (!(node instanceof PageComponentNode)) throw new Error("Expected a Start button");

        const label = node.getChildren().flatMap((child) => context.$export(child));

        const action = {
          type: "containerDirective",
          name: "action",
          attributes: { target: "form" },
          children: [{ type: "paragraph", children: phrasing(label) }],
        } satisfies MarkdownNode;

        // Without an href it goes to the linked form, and is saved as a new Start button is (see ./actions)
        if (node.getAttributes().href === undefined && $savesAsAction(node, action))
          return [action];

        return [
          { type: "html", value: serializeLegacyPageStartLink(label, node.getAttributes().href) },
        ];
      },
    },
  ],
});
