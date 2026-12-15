import {
  parseLegacyPageStartLink,
  serializeLegacyPageStartLink,
} from "@govtech-bb/govbbmarkd/legacy";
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
 * `href` opens and saves as `:::action{target="form" href="…"}`.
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

        // A marker with an address is the action form's Start button to that address. An empty
        // address can't be written as an action, so it stays a marker until it is corrected.
        return [
          new PageComponentNode(
            start.href ? "action" : "start",
            start.href
              ? { target: "form", href: start.href }
              : start.href === ""
                ? { href: "" }
                : {},
          ).append(...start.label.flatMap((child) => context.$import(child))),
        ];
      },
      $export(node, context) {
        if (!(node instanceof PageComponentNode)) throw new Error("Expected a Start button");
        const label = node.getChildren().flatMap((child) => context.$export(child));
        const { href } = node.getAttributes();

        if (href)
          return [
            {
              type: "containerDirective",
              name: "action",
              attributes: { target: "form", href },
              children: [{ type: "paragraph", children: phrasing(label) }],
            },
          ];

        return [{ type: "html", value: serializeLegacyPageStartLink(label, href) }];
      },
    },
  ],
});
