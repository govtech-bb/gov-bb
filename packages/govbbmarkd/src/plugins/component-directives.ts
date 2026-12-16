import { isPageDirective, parsePageComponent } from "#govbbmarkd/page-markdown";
import { toHast, type Handlers } from "mdast-util-to-hast";
import type { Root, RootContent } from "mdast";
import type { Plugin } from "unified";

/** Annotates valid components; callers retain diagnostics and decide whether the tree may be rendered. */
const componentDirectives: Plugin<[handlers?: Handlers | undefined], Root> =
  (handlers) => (tree) => {
    // Inside link text a fact's value can't be a link of its own
    function visit(node: Root | RootContent, inLink = false): void {
      if (node.type !== "root" && isPageDirective(node)) {
        const parsed = parsePageComponent(node);
        // Text analysis also accepts incomplete drafts, leaving invalid components uninterpreted.
        if (!parsed.ok) return;
        const component = parsed.value;
        node.data ??= {};
        switch (component.kind) {
          case "action": {
            const inline = toHast(
              {
                type: "paragraph",
                children: component.label,
              },
              { handlers },
            );
            if (!inline || inline.type !== "element")
              throw new Error("Expected an inline action label");
            node.data.hChildren = inline.children;
            if (component.target.kind === "url") {
              node.data.hName = "link-button";
              node.data.hProperties = { href: component.target.href };
            } else {
              node.data.hName = "a";
              node.data.hProperties = { dataStartLink: "" };
              if (component.target.kind === "form")
                node.data.hProperties.dataFormId = component.target.formId;
              else if (component.target.href !== undefined)
                node.data.hProperties.href = component.target.href;
            }
            if (component.variant === "secondary")
              node.data.hProperties.variant = "secondary";
            return;
          }
          case "actions":
            node.data.hName = "buttons";
            break;
          case "notice":
            node.data.hName = "notice";
            break;
          case "details":
            node.data.hName = "show-hide";
            node.data.hProperties = { summary: component.summary };
            break;
          case "summary-list":
            node.data.hName = "summary-list";
            break;
          case "summary-item":
            node.data.hName = "summary-item";
            node.data.hProperties = { dataSummaryKey: component.key };
            break;
          case "highlights":
            node.data.hName = "highlights";
            break;
          // Landing draws their text straight inside the card or grey paragraph, not in a paragraph of its own. The
          // compiler converts that text with the rest of the document, so references and footnotes resolve.
          case "highlight":
            node.data.hName = "highlight";
            node.data.hProperties = { title: component.title };
            // SAFETY: remark-rehype converts any mdast children; only this element's own wrapper is removed.
            (node.children as RootContent[]) = component.text;
            break;
          case "muted":
            node.data.hName = "muted";
            node.data.hProperties = component.caption ? { caption: "" } : {};
            // SAFETY: as for a highlight above.
            (node.children as RootContent[]) = component.text;
            break;
          case "contact":
            node.data.hName = "contact-record";
            node.data.hProperties = {
              collection: component.collection,
              record: component.record,
              fields: component.fields.join(","),
            };
            break;
          case "fact":
            node.data.hName = "collection-fact";
            node.data.hProperties = {
              collection: component.collection,
              record: component.record,
              field: component.field,
              ...(inLink && { plain: "true" }),
            };
            break;
          case "table":
            node.data.hName = "div";
            component.table.data = {
              hProperties: {
                dataCaption: component.caption,
                dataRowHeaders: component.rowHeaders,
                dataNumericColumns: component.numericColumns.join(","),
              },
            };
            break;
        }
        if (node.type === "containerDirective")
          node.children = node.children.filter(
            (child) =>
              child.type !== "paragraph" || child.data?.directiveLabel !== true,
          );
      }
      if ("children" in node)
        for (const child of node.children)
          visit(
            child,
            inLink || node.type === "link" || node.type === "linkReference",
          );
    }
    visit(tree);
  };

export default componentDirectives;
