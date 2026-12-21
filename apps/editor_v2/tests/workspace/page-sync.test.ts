import { describe, expect, it } from "vitest";
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  HISTORY_PUSH_TAG,
  UNDO_COMMAND,
  REDO_COMMAND,
} from "lexical";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { $setPageMetadata } from "../../src/pages/metadata";
import {
  createEditorApi,
  type EditorApi,
  type ApiPage,
  type SavePageInput,
} from "../../src/api/client";
import { writeAttempt } from "../../src/api/write-attempt";
import { writes, type ServerPageBaseline } from "../../src/api/writes";
import type { Category } from "../../src/api/categories";
import { pageToMarkdown } from "../../src/api/page-markdown";
import { pageHasUnsavedChanges } from "../../src/workspace/page-session";
import { preparePageSave } from "../../src/workspace/page-sync";
import { DraftStore } from "../../src/persistence/draft-store";
import { govbbPageCodec, govbbPageEditor } from "../../src/presets/govbb-page";

async function savePreparedPage(
  api: Pick<EditorApi, "savePage">,
  base: ServerPageBaseline,
  markdown: string,
  categories: readonly Category[],
) {
  const prepared = preparePageSave(base, markdown, categories);

  if (!prepared.ok) return prepared.outcome;

  return writeAttempt(
    writes.savePage({ ...createEditorApi("https://content.test"), ...api }),
  ).press(() => prepared.request);
}

const page: ApiPage = {
  version: 1,
  id: "page-1",
  url: "/money-financial-support/severance/how-it-is-worked-out",
  slug: "how-it-is-worked-out",
  category_id: null,
  parent_id: "entry-1",
  title: "How severance is worked out",
  description: null,
  visibility: "public",
  form_id: null,
  body_markdown: "Hello",
  frontmatter: {},
  published_at: null,
  created_at: "2026-10-07T12:00:00.000Z",
  updated_at: "2026-10-07T12:00:00.000Z",
  pending_revision: null,
  last_edited_by: null,
};

const newer: ApiPage = {
  ...page,
  title: "How severance pay is worked out",
  updated_at: "2026-10-07T13:00:00.000Z",
};

const markdown = pageToMarkdown(page, []);

it("counts both applied changes and unapplied source against an in-memory server baseline", () => {
  const store = new DraftStore(markdown, govbbPageCodec);
  const session = { store, getBaseline: () => ({ page, markdown }), isSaving: () => false };
  expect(pageHasUnsavedChanges(session)).toBe(false);
  store.edit("invalid source");
  expect(pageHasUnsavedChanges(session)).toBe(true);
  store.discard();
  expect(pageHasUnsavedChanges(session)).toBe(false);
  store.edit(markdown + "\n\nEdited");
  expect(store.apply()).toBe(true);
  expect(pageHasUnsavedChanges(session)).toBe(true);
});

describe("saving a page", () => {
  const base = { page, markdown };

  it.each([
    ["title", "public", { title: "Renamed" }],
    ["details", "preview", { description: "New description" }],
    ["publishing", "preview", { visibility: "public" }],
    ["hiding", "public", { visibility: "preview" }],
  ] as const)(
    "preserves the exact body when only %s changes",
    async (_name, visibility, details) => {
      for (const body of [
        "\n\nFirst line  \nSecond line\n\n",
        "\r\nFirst line  \r\nSecond line\r\n",
        "  \n\t ",
        "",
        "---\n\nInstructions\n\n---",
      ]) {
        const original = { ...page, visibility, body_markdown: body };
        const markdown = pageToMarkdown(original, []);
        const prepared = govbbPageCodec.prepare(markdown);

        if (prepared.mode === "source") throw new Error("Expected a visual page");
        const editor = createHeadlessEditor(govbbPageEditor, prepared.state);
        const sent: SavePageInput[] = [];

        try {
          editor.update(() => $setPageMetadata(details), { discrete: true });

          const outcome = await savePreparedPage(
            {
              savePage: async (_id, fields) => {
                sent.push(fields);

                return { ...original, ...fields };
              },
            },
            { page: original, markdown },
            govbbPageCodec.encode(editor.getEditorState().toJSON()),
            [],
          );

          expect(outcome.kind, JSON.stringify(body)).toBe("landed");
          expect(sent, JSON.stringify(body)).toEqual([
            expect.objectContaining({ ...details, body_markdown: body }),
          ]);
        } finally {
          editor.dispose();
        }
      }
    },
  );

  it("refuses a changed body it couldn't open again, such as a highlight with no title, even as a draft", () => {
    const original = { ...page, visibility: "draft" as const };
    const untitled = "::::highlights\n:::highlight{title}\nBring ID.\n:::\n::::";

    const prepared = preparePageSave(
      { page: original, markdown: pageToMarkdown(original, []) },
      pageToMarkdown({ ...original, body_markdown: untitled }, []),
      [],
    );

    expect(prepared).toMatchObject({
      ok: false,
      outcome: {
        kind: "invalid",
        errors: [
          {
            field: "body_markdown",
            message: expect.stringMatching(/^Line 2, column 1: .*needs a title/),
          },
        ],
      },
    });

    // An unchanged body is the server's to judge, as before
    const kept = { ...original, body_markdown: untitled };
    expect(
      preparePageSave(
        { page: kept, markdown: pageToMarkdown(kept, []) },
        pageToMarkdown(kept, []),
        [],
      ).ok,
    ).toBe(true);
  });

  it("refuses a changed body holding HTML on the line that holds it, but saves an unchanged legacy body", () => {
    const withHtml = "First line\n\nSecond line<br>";

    expect(
      preparePageSave(base, pageToMarkdown({ ...page, body_markdown: withHtml }, []), []),
    ).toEqual({
      ok: false,
      outcome: {
        kind: "invalid",
        errors: [
          {
            field: "body_markdown",
            message:
              "Line 3, column 12: GovBB Markdown: Markdown can't contain HTML. Use a block instead.",
          },
        ],
      },
    });

    // The editor leaves an unchanged legacy body to the API, which keeps a draft saveable
    const legacy = { ...page, body_markdown: withHtml };
    expect(
      preparePageSave(
        { page: legacy, markdown: pageToMarkdown(legacy, []) },
        pageToMarkdown({ ...legacy, title: "Renamed" }, []),
        [],
      ).ok,
    ).toBe(true);
  });

  it("saves real body edits, shares undo with details, and keeps that body on later detail saves", async () => {
    const original = { ...page, body_markdown: "\nFirst line  \nSecond line\n\n" };
    let base = { page: original, markdown: pageToMarkdown(original, []) };
    const prepared = govbbPageCodec.prepare(base.markdown);

    if (prepared.mode === "source") throw new Error("Expected a visual page");
    const editor = createHeadlessEditor(govbbPageEditor, prepared.state);
    const sent: SavePageInput[] = [];

    const save = async () => {
      const outcome = await savePreparedPage(
        {
          savePage: async (_id, fields) => {
            sent.push(fields);

            return { ...base.page, ...fields, updated_at: newer.updated_at };
          },
        },
        base,
        govbbPageCodec.encode(editor.getEditorState().toJSON()),
        [],
      );

      if (outcome.kind !== "landed") throw new Error("Expected the page to save");
      base = outcome.answer.base;

      return base.page;
    };

    try {
      editor.update(() => $setPageMetadata({ title: "Renamed" }), {
        discrete: true,
        tag: HISTORY_PUSH_TAG,
      });
      editor.update(
        () => $getRoot().append($createParagraphNode().append($createTextNode("New instructions"))),
        {
          discrete: true,
          tag: HISTORY_PUSH_TAG,
        },
      );
      editor.dispatchCommand(UNDO_COMMAND, undefined);
      await Promise.resolve();
      expect(await save()).toMatchObject({
        title: "Renamed",
        body_markdown: original.body_markdown,
      });

      editor.dispatchCommand(UNDO_COMMAND, undefined);
      await Promise.resolve();
      expect(await save()).toMatchObject({
        title: original.title,
        body_markdown: original.body_markdown,
      });

      editor.dispatchCommand(REDO_COMMAND, undefined);
      await Promise.resolve();
      editor.dispatchCommand(REDO_COMMAND, undefined);
      await Promise.resolve();
      const body = "First line\\\nSecond line\n\nNew instructions";
      expect(await save()).toMatchObject({ title: "Renamed", body_markdown: body });

      editor.update(() => $setPageMetadata({ description: "Changed later" }), { discrete: true });
      expect(await save()).toMatchObject({ description: "Changed later", body_markdown: body });

      editor.update(() => $getRoot().clear(), { discrete: true });
      expect(await save()).toMatchObject({ title: "Renamed", body_markdown: "" });
      expect(sent).toHaveLength(5);
    } finally {
      editor.dispose();
    }
  });

  it("refuses to take a public page out of view along with other edits, which api_v2 would ignore", async () => {
    let called = false;

    const outcome = await savePreparedPage(
      {
        savePage: async () => {
          called = true;

          return page;
        },
      },
      { page, markdown },
      pageToMarkdown({ ...page, visibility: "preview", title: "Renamed" }, []),
      [],
    );

    expect(called).toBe(false);
    expect(outcome).toEqual({
      kind: "invalid",
      errors: [
        {
          field: "visibility",
          message: "Save your other changes before you change who can see the page",
        },
      ],
    });
  });

  it("refuses other edits with a visibility change even when the saved version wouldn't parse", async () => {
    const business: Category = {
      id: "00000000-0000-4000-8000-000000000099",
      parent_id: null,
      slug: "business-trade",
      title: "Business and trade",
      description: null,
      url: "/business-trade",
      position: 0,
      services: 30,
      version: 1,
      reserved_route: false,
      last_edited_by: null,
      updated_at: "2026-10-28T12:00:00.000Z",
    };

    // The saved category is missing from the loaded list, so the baseline cannot be converted.
    const unfiled: ApiPage = {
      ...page,
      parent_id: null,
      category_id: "00000000-0000-4000-8000-000000000098",
    };

    let called = false;

    const outcome = await savePreparedPage(
      {
        savePage: async () => {
          called = true;

          return unfiled;
        },
      },
      { page: unfiled, markdown: pageToMarkdown(unfiled, [business]) },
      pageToMarkdown(
        { ...unfiled, category_id: business.id, visibility: "preview", title: "Renamed" },
        [business],
      ),
      [business],
    );

    expect(called).toBe(false);
    expect(outcome).toMatchObject({ kind: "invalid", errors: [{ field: "visibility" }] });
  });

  it("takes what api_v2 stored as saved when a page goes out of view, not what was sent", async () => {
    const hidden: ApiPage = { ...page, visibility: "preview", updated_at: newer.updated_at };
    const sent = pageToMarkdown({ ...page, visibility: "preview" }, []);

    const outcome = await savePreparedPage(
      { savePage: async () => ({ ...hidden, title: "As stored" }) },
      { page, markdown },
      sent,
      [],
    );

    expect(outcome).toEqual({
      kind: "landed",
      answer: {
        base: {
          page: { ...hidden, title: "As stored" },
          markdown: pageToMarkdown({ ...hidden, title: "As stored" }, []),
        },
      },
    });
  });

  it("takes the live content as saved when taking a page out of view discards its waiting change", async () => {
    const waiting: ApiPage = {
      ...page,
      title: "Waiting for review",
      pending_revision: { status: "draft", comment: null },
    };

    const hidden: ApiPage = { ...page, visibility: "preview", updated_at: newer.updated_at };

    const outcome = await savePreparedPage(
      { savePage: async () => hidden },
      { page: waiting, markdown: pageToMarkdown(waiting, []) },
      pageToMarkdown({ ...waiting, visibility: "preview" }, []),
      [],
    );

    expect(outcome).toEqual({
      kind: "landed",
      answer: { base: { page: hidden, markdown: pageToMarkdown(hidden, []) }, discarded: true },
    });
  });

  it("sends nothing when the draft cannot be saved", async () => {
    let called = false;

    const outcome = await savePreparedPage(
      {
        savePage: async () => {
          called = true;

          return page;
        },
      },
      base,
      markdown.replace(/^title: .*$/m, 'title: ""'),
      [],
    );

    expect(called).toBe(false);
    expect(outcome).toEqual({
      kind: "invalid",
      errors: [{ field: "title", message: "Enter a title" }],
    });
  });
});
