import { actionLabel } from "@govtech-bb/govbbmarkd";
import { parseLegacyPageStartLink } from "@govtech-bb/govbbmarkd/legacy";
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
 * An existing `<a data-start-link>` marker, retained only for existing serialized editor states and HTML markers. New
 * Start buttons are actions taking readers to the linked form (see ./actions). A marker with an `href` opens as
 * `:::action{target="form" href="…"}`, and one without saves as `:::action{target="form"}` (#4134). One that can't be
 * an action, with an empty `href` or no valid label, or as a quotation's own line (see ../modules/text), opens the page
 * in source editing.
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

        if (start.href === "" || !actionLabel(start.label))
          throw new UnsupportedPageContent(node, "This Start button needs source editing");

        return [
          new PageComponentNode(
            start.href === undefined ? "start" : "action",
            start.href === undefined ? {} : { target: "form", href: start.href },
          ).append(...start.label.flatMap((child) => context.$import(child))),
        ];
      },
      $export(node, context) {
        if (!(node instanceof PageComponentNode)) throw new Error("Expected a Start button");
        const label = phrasing(node.getChildren().flatMap((child) => context.$export(child)));
        const { href } = node.getAttributes();

        return [
          {
            type: "containerDirective",
            name: "action",
            attributes: { target: "form", ...(href && { href }) },
            children: [{ type: "paragraph", children: label }],
          },
        ];
      },
    },
  ],
});
