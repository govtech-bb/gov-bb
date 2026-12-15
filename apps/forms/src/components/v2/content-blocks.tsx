import { Fragment, type ReactNode } from "react";
import {
  polyclinicContactItems,
  type LogicResult,
  type RichTextContext,
} from "@govtech-bb/form-runtime";
import type { v2 } from "@govtech-bb/form-types";
import { ShowHide } from "@govtech-bb/react";
import { RichText } from "./rich-text";

// Responsible for showing v2 content blocks (#4235) with the markup v1's
// renderContentElement and the react-markdown inside it produce, so converted
// forms look the same. Nothing renders a v2 page yet: the question, declaration
// and confirmation pages (#4237, #4244) use this.

type Block = v2.ContentBlock;
type ListBlock = Extract<Block, { kind: "list" }>;
type ListItem = {
  id: string;
  content: v2.RichText;
  visible?: boolean;
  items?: ListItem[];
};

// What v1 wraps a `text` element's markdown in: its blocks sit in one div.
// "" and [] are both no text.
const isBlank = (content: v2.RichText) => content.length === 0;

const RUN = "govbb-content-text govbb-prose wrap-anywhere";

export function ContentBlocks({
  blocks,
  context,
  logic,
  polyclinicContact,
}: {
  blocks: Block[];
  context: RichTextContext;
  logic?: Pick<LogicResult, "visible" | "items">;
  /** The submit response's `meta.resolvedPolyclinicContact`, once submitted. */
  polyclinicContact?: string;
}) {
  const text = (value: v2.RichText) => (
    <RichText value={value} context={context} />
  );

  // Logic wins; an id it does not know keeps its authored value.
  const itemShown = (list: ListBlock, item: ListItem) =>
    (logic?.items[list.id]?.[item.id] ?? item.visible) !== false;

  const itemsOf = (list: ListBlock): ListItem[] => {
    const { items } = list.config;
    const all: ListItem[] = Array.isArray(items)
      ? items
      : polyclinicContactItems(polyclinicContact).map((content, i) => ({
          id: String(i),
          content,
        }));
    return all.filter((item) => itemShown(list, item));
  };

  const shown = (block: Block) =>
    (logic?.visible[block.id] ?? block.visible) !== false &&
    // A list with no lead-in and no items shown renders nothing.
    !(
      block.kind === "list" &&
      isBlank(block.content) &&
      itemsOf(block).length === 0
    );

  const renderList = (list: ListBlock, items: ListItem[]): ReactNode => {
    const List = list.config.ordered ? "ol" : "ul";
    // A nested list shows only when one of its items does.
    const nested = (item: ListItem) => {
      const children = item.items?.filter((child) => itemShown(list, child));
      return children?.length ? renderList(list, children) : null;
    };
    return (
      <List>
        {items.map((item) => (
          <li key={item.id}>
            {text(item.content)}
            {nested(item)}
          </li>
        ))}
      </List>
    );
  };

  // A callout's body: its content, then each more paragraph.
  const paragraphs = (block: Block & { kind: "callout" }) => (
    <>
      <p>{text(block.content)}</p>
      {block.config?.blocks?.filter(shown).map((p) => (
        <p key={p.id}>{text(p.content)}</p>
      ))}
    </>
  );

  const renderBlock = (block: Block): ReactNode => {
    switch (block.kind) {
      case "paragraph":
        return <p>{text(block.content)}</p>;
      case "heading": {
        const Heading = `h${block.config.level}` as const;
        return <Heading>{text(block.content)}</Heading>;
      }
      case "list": {
        const items = itemsOf(block);
        return (
          <>
            {!isBlank(block.content) && <p>{text(block.content)}</p>}
            {items.length > 0 && renderList(block, items)}
          </>
        );
      }
      case "callout":
        return block.config?.tone === "warning" ? (
          <div className="govbb-warning-text">
            <span className="govbb-warning-text__icon" aria-hidden="true">
              !
            </span>
            <span className="govbb-visually-hidden">Warning:</span>
            <div className="govbb-prose wrap-anywhere">{paragraphs(block)}</div>
          </div>
        ) : (
          <div className="govbb-inset-text govbb-prose wrap-anywhere">
            {paragraphs(block)}
          </div>
        );
      case "expandable":
        return (
          <ShowHide summary={text(block.content)}>
            <div className="govbb-prose wrap-anywhere">
              {renderBlocks(block.config.blocks)}
            </div>
          </ShowHide>
        );
    }
  };

  const renderBlocks = (list: Block[]) =>
    list
      .filter(shown)
      .map((block) => <Fragment key={block.id}>{renderBlock(block)}</Fragment>);

  // Each run of paragraphs, headings and lists shares one wrapper; a callout
  // or an expandable ends it, hidden or not, as each v1 element has its own
  // wrapper. A run with every block hidden has no wrapper.
  const groups: Block[][] = [];
  for (const block of blocks) {
    const last = groups.at(-1);
    const inRun = block.kind !== "callout" && block.kind !== "expandable";
    if (
      inRun &&
      last &&
      last[0].kind !== "callout" &&
      last[0].kind !== "expandable"
    )
      last.push(block);
    else groups.push([block]);
  }

  return (
    <>
      {groups
        .filter((group) => group.some(shown))
        .map((group) =>
          group[0].kind === "callout" || group[0].kind === "expandable" ? (
            <Fragment key={group[0].id}>{renderBlock(group[0])}</Fragment>
          ) : (
            <div key={group[0].id} className={RUN}>
              {renderBlocks(group)}
            </div>
          ),
        )}
    </>
  );
}
