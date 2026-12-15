/** @vitest-environment jsdom */
import { describe, expect, test, vi } from "vitest";
import { act } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  $createNodeSelection,
  $getRoot,
  $isElementNode,
  $isParagraphNode,
  $nodesOfType,
  $setSelection,
  KEY_ENTER_COMMAND,
  type LexicalEditor,
} from "lexical";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { $availableActions, executeAction } from "../../src/editor/core/actions";
import { EditorComposer } from "../../src/editor/react/composer";
import { PageEditor } from "../../src/pages/editor";
import { $isPageFactNode, PageFactNode } from "../../src/pages/modules/fact";
import {
  PageCollectionsProvider,
  type CollectionRecords,
  type PageCollections,
} from "../../src/pages/page-collections";
import { govbbPageCodec, govbbPageEditor } from "../../src/presets/govbb-page";
import { renderInPage } from "../helpers/page-editor";

const FACT =
  ':fact[the Drug Service]{collection="contacts" record="barbados-drug-service" field="phone"}';

const page = (body: string) => `---\ntitle: Get a drug licence\n---\n\n${body}\n`;

const CONTACTS: CollectionRecords = {
  collection: {
    key: "contacts",
    title: "Contacts",
    record_key: "key",
    schema: {
      fields: [
        { key: "key", label: "Key" },
        { key: "name", label: "Name" },
        { key: "phone", label: "Telephone" },
        { key: "email", label: "Email" },
      ],
    },
  },
  records: [
    {
      record_key: "barbados-drug-service",
      data: {
        key: "barbados-drug-service",
        name: "Barbados Drug Service",
        phone: "(246) 535-0021",
        email: "drugservice@health.gov.bb",
      },
    },
  ],
};

function visual(source: string) {
  const prepared = govbbPageCodec.prepare(source);

  if (prepared.mode !== "visual") throw new Error(prepared.diagnostics[0]?.message);

  return prepared.state;
}

describe("a fact's Markdown", () => {
  test("opens as a fact in its sentence and saves back exactly", () => {
    const source = page(`Call ${FACT} if you have questions.`);
    const state = visual(source);
    const editor = createHeadlessEditor(govbbPageEditor, state);

    expect(
      editor.getEditorState().read(() =>
        $getRoot()
          .getChildren()
          .find($isParagraphNode)
          ?.getChildren()
          .map((node) => node.getType()),
      ),
    ).toEqual(["text", "page-fact", "text"]);
    expect(govbbPageCodec.encode(state)).toBe(source);
  });

  test.each([
    ["a sentence", `Call ${FACT}.`],
    ["a list item", `- Call ${FACT}`],
    ["a heading", `## Call ${FACT}`],
    ["a notice", `:::notice\nCall ${FACT}\n:::`],
    ["a details body", `:::details[More information]\nCall ${FACT}\n:::`],
    ["a table cell", `| Office | Phone |\n| - | - |\n| Drug Service | ${FACT} |`],
  ])("saves and reopens a fact in %s, its edited fallback as literal text", (_, body) => {
    const editor = createHeadlessEditor(govbbPageEditor, visual(page(body)));
    editor.update(() => $nodesOfType(PageFactNode)[0]!.setSettings({ fallback: "a]b *x*" }), {
      discrete: true,
    });
    const saved = govbbPageCodec.encode(editor.getEditorState().toJSON());
    const reopened = createHeadlessEditor(govbbPageEditor, visual(saved));

    expect(
      reopened
        .getEditorState()
        .read(() => $nodesOfType(PageFactNode).map((node) => node.getSettings())),
    ).toEqual([
      {
        collection: "contacts",
        record: "barbados-drug-service",
        field: "phone",
        fallback: "a]b *x*",
      },
    ]);
  });

  test("keeps its attributes as written until the page is edited, then writes them in order", () => {
    const source = page('Call :fact{field="phone" record="x" collection="contacts"}. Thanks.');
    const editor = createHeadlessEditor(govbbPageEditor, visual(source));

    expect(govbbPageCodec.encode(visual(source))).toBe(source);
    editor.update(
      () => {
        const text = $getRoot()
          .getAllTextNodes()
          .find((node) => node.getTextContent() === ". Thanks.");

        text!.setTextContent(". Thank you.");
      },
      { discrete: true },
    );
    expect(govbbPageCodec.encode(editor.getEditorState().toJSON())).toContain(
      ':fact{collection="contacts" record="x" field="phone"}. Thank you.',
    );
  });

  test.each([
    'collection=" contacts " record="x" field="phone"',
    'collection="contacts" record=" x " field="phone"',
    'collection="contacts" record="x" field=" phone "',
  ])("keeps spaced fact attributes in Markdown source: %s", (attributes) => {
    expect(govbbPageCodec.prepare(page(`Call :fact{${attributes}}.`)).mode).toBe("source");
  });

  test("writes a fact still to be chosen with its record and field bare", () => {
    const editor = createHeadlessEditor(govbbPageEditor, visual(page("Call us.")));
    const targetKey = editor.getEditorState().read(() => $getRoot().getLastChild()!.getKey());

    editor.update(() => $getRoot().getLastChild()!.selectEnd(), { discrete: true });
    expect(executeAction(editor, govbbPageEditor, "page-fact", { targetKey }).executed).toBe(true);
    expect(govbbPageCodec.encode(editor.getEditorState().toJSON())).toContain(
      'Call us.:fact{collection="contacts" record field}',
    );
  });

  test("leaves a fact in a button's label to Markdown source editing", () => {
    const prepared = govbbPageCodec.prepare(
      page('::action[Call :fact{collection="contacts" record="x" field="phone"}]{href="/x"}'),
    );

    expect(prepared.mode).toBe("source");
  });
});

describe("inserting a fact", () => {
  test("is offered from / in Markdown text, but not beside a block, in a link or in plain-text highlights", () => {
    const editor = createHeadlessEditor(
      govbbPageEditor,
      visual(
        page(
          'Call us. See [the office](/office).\n\n<highlights>\n<highlight title="Water">Store water.</highlight>\n</highlights>',
        ),
      ),
    );

    const offered = (text: string, mode?: string) => {
      let found = false;

      editor.update(
        () => {
          const node = $getRoot()
            .getAllTextNodes()
            .find((item) => item.getTextContent() === text)!;

          node.select(1, 1);
          found = $availableActions(editor, govbbPageEditor, {
            targetKey: node.getTopLevelElementOrThrow().getKey(),
            typed: "/fact",
            mode,
          }).some((action) => action.id === "page-fact");
        },
        { discrete: true },
      );

      return found;
    };

    expect(offered("Call us. See ")).toBe(true);
    expect(offered("Call us. See ", "below")).toBe(false);
    expect(offered("the office")).toBe(false);
    expect(offered("Store water.")).toBe(false);
  });
});

let editor: LexicalEditor;

function Capture() {
  [editor] = useLexicalComposerContext();

  return null;
}

async function mount(source: string, collections: PageCollections) {
  await renderInPage(
    <PageCollectionsProvider collections={collections}>
      <EditorComposer definition={govbbPageEditor} initialState={visual(source)}>
        <Capture />
        <PageEditor />
      </EditorComposer>
    </PageCollectionsProvider>,
  );
  // The collection's read settles
  await act(async () => {});
}

const chip = () => document.querySelector<HTMLButtonElement>('[aria-label$="Change the fact."]')!;

const picker = () => document.querySelector<HTMLElement>('[aria-label="Fact from a collection"]');

const OFFICES: CollectionRecords = {
  collection: {
    key: "offices",
    title: "Offices",
    record_key: "key",
    schema: {
      fields: [
        { key: "key", label: "Key" },
        { key: "name", label: "Name" },
        { key: "address", label: "Address" },
      ],
    },
  },
  records: [
    { record_key: "bridgetown", data: { key: "bridgetown", name: "Bridgetown office" } },
    { record_key: "speightstown", data: { key: "speightstown", name: "Speightstown office" } },
  ],
};

const factSettings = () =>
  editor.getEditorState().read(() => $nodesOfType(PageFactNode)[0]!.getSettings());

/** The picker's select that offers this option. */
const pickerSelect = (option: string) =>
  [...picker()!.querySelectorAll("select")].find((select) =>
    [...select.options].some((item) => item.value === option),
  )!;

const choose = (select: HTMLSelectElement, value: string) =>
  act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });

describe("a fact in the editor", () => {
  test("shows the record's current value, named by its detail and record", async () => {
    await mount(page(`Call ${FACT} today.`), { read: async () => CONTACTS });

    expect(chip().textContent).toBe("(246) 535-0021");
    expect(chip().getAttribute("aria-label")).toBe("(246) 535-0021. Change the fact.");
    expect(chip().title).toBe("Telephone of Barbados Drug Service, from Contacts");
  });

  test("warns, and shows its fallback, when the record has gone", async () => {
    await mount(page(`Call ${FACT.replace("barbados-drug-service", "closed-office")}.`), {
      read: async () => CONTACTS,
    });

    expect(chip().textContent).toBe("the Drug Service");
    expect(chip().className).toContain("bg-red-10");
    expect(chip().title).toContain(
      "There's no record “closed-office” in Contacts. The page shows “the Drug Service” instead.",
    );
  });

  test("warns, and shows its fallback, when the record has no such detail", async () => {
    await mount(page(`Call ${FACT.replace('field="phone"', 'field="fax"')}.`), {
      read: async () => CONTACTS,
    });

    expect(chip().textContent).toBe("the Drug Service");
    expect(chip().className).toContain("bg-red-10");
    expect(chip().title).toBe(
      "Barbados Drug Service has no “fax”. The page shows “the Drug Service” instead.",
    );
  });

  test("Enter on the selected fact opens its picker", async () => {
    await mount(page(`Call ${FACT}.`), { read: async () => CONTACTS });
    await act(async () => {
      editor.update(
        () => {
          const selection = $createNodeSelection();
          selection.add($nodesOfType(PageFactNode)[0]!.getKey());
          $setSelection(selection);
          editor.dispatchCommand(KEY_ENTER_COMMAND, new KeyboardEvent("keydown", { key: "Enter" }));
        },
        { discrete: true },
      );
    });

    expect(picker()).not.toBeNull();
  });

  test("opens its picker once inserted, to choose the record and detail", async () => {
    await mount(page("Call us."), { read: async () => CONTACTS });
    const targetKey = editor.getEditorState().read(() => $getRoot().getLastChild()!.getKey());

    await act(async () => {
      editor.update(() => $getRoot().getLastChild()!.selectEnd(), { discrete: true });
      executeAction(editor, govbbPageEditor, "page-fact", { targetKey });
    });
    await act(async () => {});

    expect(chip().textContent).toBe("Choose a fact");
    expect(picker()).not.toBeNull();
  });

  test("changes its detail from the picker", async () => {
    await mount(page(`Call ${FACT} today.`), { read: async () => CONTACTS });
    await act(async () => chip().click());

    const detail = [...picker()!.querySelectorAll("select")].find((select) =>
      [...select.options].some((option) => option.value === "email"),
    )!;

    await act(async () => {
      detail.value = "email";
      detail.dispatchEvent(new Event("change", { bubbles: true }));
    });

    expect(chip().textContent).toBe("drugservice@health.gov.bb");
    expect(
      editor.getEditorState().read(
        () =>
          $getRoot()
            .getChildren()
            .flatMap((node) => ($isElementNode(node) ? node.getChildren() : []))
            .find($isPageFactNode)
            ?.getSettings().field,
      ),
    ).toBe("email");
  });

  test("chooses its collection, record and fallback from the picker, and opens the record", async () => {
    const openRecord = vi.fn();

    await mount(page(`Call ${FACT} today.`), {
      read: async (key) => ({ contacts: CONTACTS, offices: OFFICES })[key] ?? null,
      list: async () => [
        { key: "contacts", title: "Contacts" },
        { key: "offices", title: "Offices" },
      ],
      openRecord,
    });
    await act(async () => chip().click());

    // Another collection's records and details aren't this one's
    await choose(pickerSelect("offices"), "offices");
    expect(factSettings()).toEqual({
      collection: "offices",
      record: "",
      field: "",
      fallback: "the Drug Service",
    });

    await choose(pickerSelect("speightstown"), "speightstown");
    expect(factSettings().record).toBe("speightstown");

    const fallback = picker()!.querySelector("input")!;

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        fallback,
        "the office",
      );
      fallback.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(factSettings().fallback).toBe("the office");

    const open = [...picker()!.querySelectorAll("button")].find(
      (button) => button.textContent === "Open the record to change it",
    )!;

    await act(async () => open.click());
    expect(openRecord).toHaveBeenCalledWith("offices", "speightstown");
  });
});
