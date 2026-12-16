/** @vitest-environment jsdom */
import { expect, test } from "vitest";
import { act } from "react";
import {
  $createLineBreakNode,
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $isElementNode,
  $nodesOfType,
  INSERT_PARAGRAPH_COMMAND,
  KEY_ENTER_COMMAND,
  LineBreakNode,
  ParagraphNode,
} from "lexical";
import { $isListItemNode, $isListNode } from "@lexical/list";
import { TableCellNode } from "@lexical/table";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { PageComponentNode } from "../../src/pages/blocks/node";
import { govbbPageCodec, govbbPageEditor } from "../../src/presets/govbb-page";
import { pageControl, renderPageEditor, selectPageText } from "../helpers/page-editor";

/** Opens a page, makes an edit, and saves it. */
function save(source: string, edit: () => void) {
  const prepared = govbbPageCodec.prepare(source);

  if (prepared.mode !== "visual") throw new Error("Expected a visual page");
  const editor = createHeadlessEditor(govbbPageEditor, prepared.state);

  try {
    editor.update(edit, { discrete: true });

    return govbbPageCodec.encode(editor.getEditorState().toJSON());
  } finally {
    editor.dispose();
  }
}

/** Opens a page, adds a paragraph to its body, and saves it, which writes the whole body again. */
function saveWithEdit(source: string, edit = () => {}) {
  const prepared = govbbPageCodec.prepare(source);

  if (prepared.mode !== "visual") throw new Error("Expected a visual page");
  const editor = createHeadlessEditor(govbbPageEditor, prepared.state);

  try {
    editor.update(
      () => {
        edit();
        $getRoot().append($createParagraphNode().append($createTextNode("More")));
      },
      { discrete: true },
    );

    return govbbPageCodec.encode(editor.getEditorState().toJSON());
  } finally {
    editor.dispose();
  }
}

test.each([
  ["a paragraph", "First<br>Second\n", "First\\\nSecond\n"],
  ["a list item", "- First<br>Second\n", "- First\\\n  Second\n"],
  ["a notice", ":::notice\nFirst<br>Second\n:::\n", ":::notice\nFirst\\\nSecond\n:::\n"],
  [
    "a details body",
    ':::details{summary="Help"}\nFirst<br>Second\n:::\n',
    ":::details[Help]\nFirst\\\nSecond\n:::\n",
  ],
])("a line break in %s is saved as a Markdown hard break", (_, source, saved) => {
  expect(saveWithEdit(source)).toBe(`${saved}\nMore\n`);
});

test("a line break typed into a paragraph is saved as a Markdown hard break", () => {
  const saved = saveWithEdit("First\n", () => {
    const paragraph = $getRoot().getChildAtIndex(1);

    if (!$isElementNode(paragraph)) throw new Error("Expected the paragraph");
    paragraph.append($createLineBreakNode(), $createTextNode("Second"));
  });

  expect(saved).toBe("First\\\nSecond\n\nMore\n");
});

test("a line break at the end of a paragraph isn't saved, as Markdown would show its backslash", () => {
  const saved = saveWithEdit("First\n", () => {
    const paragraph = $getRoot().getChildAtIndex(1);

    if (!$isElementNode(paragraph)) throw new Error("Expected the paragraph");
    paragraph.append($createLineBreakNode());
  });

  expect(saved).toBe("First\n\nMore\n");
});

test("line breaks at the end of a paragraph aren't saved, however many", () => {
  expect(saveWithEdit("First<br><br>\n")).toBe("First\n\nMore\n");
});

test("a line break just before a block in a list item isn't saved", () => {
  const saved = saveWithEdit("1. Apply online:\n", () => {
    const list = $getRoot().getChildAtIndex(1);
    const item = $isListNode(list) ? list.getFirstChild() : null;

    if (!$isListItemNode(item)) throw new Error("Expected the list item");
    item.append(
      $createLineBreakNode(),
      new PageComponentNode("action", { target: "form" }).append($createTextNode("Start now")),
    );
  });

  expect(saved).toBe(
    '1. Apply online:\n\n   :::action{target="form"}\n   Start now\n   :::\n\nMore\n',
  );
});

test.each(["##", "###"])("a line break in a %s heading is saved as a space", (marker) => {
  expect(saveWithEdit(`${marker} Fees<br>2026\n`)).toBe(`${marker} Fees 2026\n\nMore\n`);
});

test("the line ending after a page's <br> isn't saved as a character reference", () => {
  expect(saveWithEdit("Registry<br>\nSupreme Court<br />\nOpen daily\n")).toBe(
    "Registry\\\nSupreme Court\\\nOpen daily\n\nMore\n",
  );
});

// The Markdown can't keep these line breaks, so the page's Markdown alone can't tell their edit from an unchanged page
test.each([
  ["a heading", "## Fees<br>2026\n", "## Fees 2026\n"],
  ["a table cell", "| Fee |\n| --- |\n| One<br>two |\n", "| Fee     |\n| ------- |\n| One two |\n"],
])("replacing a line break in %s with a space is saved", (_, source, saved) => {
  expect(save(source, () => $nodesOfType(LineBreakNode)[0]?.replace($createTextNode(" ")))).toBe(
    saved,
  );
});

test("removing a line break at the end of a paragraph is saved", () => {
  expect(save("First<br>\n", () => $nodesOfType(LineBreakNode)[0]?.remove())).toBe("First\n");
});

// govbbmarkd refuses an action whose label has no text, or only spaces, so the page would reopen only as Markdown
test.each([
  ["no text", "<a data-start-link><br></a>\n", "<a data-start-link></a>\n"],
  ["only spaces", "<a data-start-link>   </a>\n", "<a data-start-link>   </a>\n"],
  [
    "only formatted spaces",
    "<a data-start-link><strong>   </strong> <em> </em></a>\n",
    "<a data-start-link><strong>   </strong> <em> </em></a>\n",
  ],
])("a Start marker whose label has %s stays a marker", (_, source, marker) => {
  const saved = saveWithEdit(source);

  expect(saved).toBe(`${marker}\nMore\n`);
  expect(govbbPageCodec.prepare(saved).mode).toBe("visual");
});

test("a Start marker in a quote stays a marker, as a quote holds no actions", () => {
  const source = "Apply online.\n\n> <a data-start-link>Start now</a>\n";

  const saved = save(source, () => {
    const paragraph = $getRoot().getChildAtIndex(1);

    if (!$isElementNode(paragraph)) throw new Error("Expected the paragraph");
    paragraph.append($createTextNode(" It's free."));
  });

  expect(saved).toBe("Apply online. It's free.\n\n> <a data-start-link>Start now</a>\n");
  expect(govbbPageCodec.prepare(saved).mode).toBe("visual");
});

test("a Start marker without an address is saved as a Start button to the linked form", () => {
  expect(saveWithEdit("<a data-start-link>Start now</a>\n")).toBe(
    ':::action{target="form"}\nStart now\n:::\n\nMore\n',
  );
});

test("a table cell's lines are saved on one line, without <br>", () => {
  const saved = saveWithEdit("| Fee |\n| --- |\n| One<br>two |\n", () => {
    const cell = $nodesOfType(TableCellNode).at(-1);

    if (!cell) throw new Error("Expected the cell");
    cell.append($createParagraphNode().append($createTextNode("three")));
  });

  expect(saved).toBe("| Fee           |\n| ------------- |\n| One two three |\n\nMore\n");
});

test.each([false, true])(
  "Enter in a table cell adds no line, with Shift held: %s",
  async (shiftKey) => {
    const source = "| Fee |\n| --- |\n| $5 |\n";
    const editor = await renderPageEditor(source);
    await selectPageText("$5");
    await act(async () => {
      editor.update(
        () =>
          editor.dispatchCommand(
            KEY_ENTER_COMMAND,
            new KeyboardEvent("keydown", { key: "Enter", shiftKey }),
          ),
        { discrete: true },
      );
    });

    editor.getEditorState().read(() => {
      const cell = $nodesOfType(TableCellNode).at(-1);

      expect(cell?.getChildren().filter((child) => child instanceof ParagraphNode)).toHaveLength(1);
      expect($nodesOfType(LineBreakNode)).toHaveLength(0);
    });
    expect(govbbPageCodec.encode(editor.getEditorState().toJSON())).toBe(source);
  },
);

test("Enter beside a table that begins the page still adds a line before it", async () => {
  const editor = await renderPageEditor("| Fee |\n| --- |\n| $5 |\n");
  await act(async () => {
    editor.update(() => $nodesOfType(TableCellNode)[0]?.selectStart(), { discrete: true });
  });
  // The caret beside the table, as Lexical's table edge handling finds it: in the table's wrapper, not in the table
  document.getSelection()?.collapse(pageControl(".page-table-scroll"), 0);
  await act(async () => {
    editor.update(() => editor.dispatchCommand(INSERT_PARAGRAPH_COMMAND, undefined), {
      discrete: true,
    });
  });

  editor.getEditorState().read(() => {
    expect($getRoot().getChildAtIndex(1)?.getType()).toBe("paragraph");
    expect($nodesOfType(TableCellNode)[0]?.getChildrenSize()).toBe(1);
  });
});
