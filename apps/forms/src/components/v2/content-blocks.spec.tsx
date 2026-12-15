import { render } from "@testing-library/react";
import { axe } from "jest-axe";
import {
  evaluateLogic,
  Missing,
  parseAnswer,
  type RichTextContext,
} from "@govtech-bb/form-runtime";
import { POLYCLINIC_CONTACTS, type v2 } from "@govtech-bb/form-types";
import { ContentBlocks } from "./content-blocks";

const QUESTION = {
  type: "question",
  id: "show-it",
  label: "Show it",
  kind: "text",
} as v2.Question;

const context: RichTextContext = {
  answer: (id) => parseAnswer(QUESTION, id === "show-it" ? "yes" : undefined),
  value: () => Missing,
  question: () => QUESTION,
  today: "2026-10-04",
};

const block = (id: string, kind: string, extra: object = {}) =>
  ({ id, type: "content", kind, content: id, ...extra }) as v2.ContentBlock;
const para = (id: string, extra: object = {}) => block(id, "paragraph", extra);
const heading = (id: string, level = 2) =>
  block(id, "heading", { config: { level } });
const list = (id: string, items: object[], extra: object = {}) =>
  block(id, "list", { config: { items, ...extra } });
const item = (id: string, extra: object = {}) => ({
  id,
  content: id,
  ...extra,
});
const callout = (id: string, config?: object, extra: object = {}) =>
  block(id, "callout", { config, ...extra });
const expandable = (id: string, blocks: v2.ContentBlock[], extra = {}) =>
  block(id, "expandable", { config: { blocks }, ...extra });

const view = (
  blocks: v2.ContentBlock[],
  props: Partial<Parameters<typeof ContentBlocks>[0]> = {},
) => {
  const { container } = render(
    <ContentBlocks blocks={blocks} context={context} {...props} />,
  );
  return container;
};

const WRAPPER = ".govbb-content-text.govbb-prose.wrap-anywhere";

describe("ContentBlocks", () => {
  describe("block markup", () => {
    it("renders a paragraph as <p> in a content-text wrapper", () => {
      const c = view([para("hello")]);
      expect(c.querySelector(`${WRAPPER} > p`)?.textContent).toBe("hello");
    });

    it.each([1, 2, 3])(
      "renders a level %i heading as <h%i> with no class",
      (level) => {
        const c = view([heading("title", level)]);
        const h = c.querySelector(`h${level}`);
        expect(h?.textContent).toBe("title");
        expect(h?.hasAttribute("class")).toBe(false);
      },
    );

    it("renders a bullet list with a lead-in paragraph before it", () => {
      const c = view([list("l", [item("a"), item("b")])]);
      const wrapper = c.querySelector(WRAPPER) as HTMLElement;
      expect(Array.from(wrapper.children).map((el) => el.tagName)).toEqual([
        "P",
        "UL",
      ]);
      expect(
        Array.from(c.querySelectorAll("ul > li")).map((li) => li.textContent),
      ).toEqual(["a", "b"]);
    });

    it("renders no lead-in paragraph when the list's content is empty", () => {
      const c = view([
        { ...list("l", [item("a")]), content: "" } as v2.ContentBlock,
      ]);
      expect(c.querySelector("p")).toBeNull();
      expect(c.querySelector("ul")).not.toBeNull();
    });

    it("renders an ordered list as <ol>", () => {
      const c = view([list("l", [item("a")], { ordered: true })]);
      expect(c.querySelector("ol > li")?.textContent).toBe("a");
      expect(c.querySelector("ul")).toBeNull();
    });

    it("nests a list item's items in a list of the same type inside its <li>", () => {
      const c = view([
        list("l", [item("a", { items: [item("a1"), item("a2")] })], {
          ordered: true,
        }),
      ]);
      const nested = c.querySelectorAll("ol > li > ol > li");
      expect(Array.from(nested).map((li) => li.textContent)).toEqual([
        "a1",
        "a2",
      ]);
      expect(c.querySelector("ul")).toBeNull();
    });

    it("renders the routed polyclinic's contact line as one item", () => {
      const c = view(
        [
          block("l", "list", {
            config: { items: { context: "polyclinicContact" } },
          }),
        ],
        { polyclinicContact: Object.values(POLYCLINIC_CONTACTS)[0] },
      );
      expect(c.querySelectorAll("ul > li")).toHaveLength(1);
    });

    it("renders one item per polyclinic when none is routed", () => {
      const c = view([
        block("l", "list", {
          config: { items: { context: "polyclinicContact" } },
        }),
      ]);
      expect(c.querySelectorAll("ul > li")).toHaveLength(
        Object.keys(POLYCLINIC_CONTACTS).length,
      );
      expect(c.querySelector("ul > li a")).not.toBeNull();
    });

    it("renders an inset callout (and one with no tone) in an inset div", () => {
      for (const config of [{ tone: "inset" }, undefined]) {
        const c = view([callout("note", config)]);
        const div = c.querySelector(
          "div.govbb-inset-text.govbb-prose.wrap-anywhere",
        );
        expect(div?.querySelector(":scope > p")?.textContent).toBe("note");
        expect(c.querySelector(WRAPPER)).toBeNull();
      }
    });

    it("renders a callout's config.blocks as more paragraphs", () => {
      const c = view([
        callout("first", { blocks: [para("second"), para("third")] }),
      ]);
      expect(
        Array.from(c.querySelectorAll(".govbb-inset-text > p")).map(
          (p) => p.textContent,
        ),
      ).toEqual(["first", "second", "third"]);
    });

    it("renders a warning callout as v1's warning markup", () => {
      const c = view([
        callout("careful", { tone: "warning", blocks: [para("more")] }),
      ]);
      const root = c.querySelector("div.govbb-warning-text") as HTMLElement;
      const [icon, hidden, body] = Array.from(root.children);
      expect(icon.tagName).toBe("SPAN");
      expect(icon).toHaveClass("govbb-warning-text__icon");
      expect(icon.getAttribute("aria-hidden")).toBe("true");
      expect(icon.textContent).toBe("!");
      expect(hidden.tagName).toBe("SPAN");
      expect(hidden).toHaveClass("govbb-visually-hidden");
      expect(hidden.textContent).toBe("Warning:");
      expect(body.tagName).toBe("DIV");
      expect(body).toHaveClass("govbb-prose", "wrap-anywhere");
      expect(Array.from(body.children).map((p) => p.textContent)).toEqual([
        "careful",
        "more",
      ]);
      expect(c.querySelector(WRAPPER)).toBeNull();
    });

    it("renders an expandable as a ShowHide with its blocks in a prose div", () => {
      const c = view([
        expandable("Summary", [para("inside"), heading("h"), callout("c")]),
      ]);
      const details = c.querySelector("details") as HTMLElement;
      expect(details.querySelector("summary")?.textContent).toContain(
        "Summary",
      );
      const body = details.querySelector(
        "div.govbb-prose.wrap-anywhere",
      ) as HTMLElement;
      expect(Array.from(body.children).map((el) => el.tagName)).toEqual([
        "P",
        "H2",
        "DIV",
      ]);
      // No content-text wrapper inside an expandable.
      expect(details.querySelector(WRAPPER)).toBeNull();
    });
  });

  describe("grouping", () => {
    it("puts consecutive paragraphs, headings and lists in one wrapper", () => {
      const c = view([para("a"), heading("h"), para("b")]);
      const wrappers = c.querySelectorAll(WRAPPER);
      expect(wrappers).toHaveLength(1);
      expect(Array.from(wrappers[0].children).map((el) => el.tagName)).toEqual([
        "P",
        "H2",
        "P",
      ]);
    });

    it("ends a run at a callout, which renders on its own", () => {
      const c = view([para("a"), callout("c"), para("b")]);
      expect(c.querySelectorAll(WRAPPER)).toHaveLength(2);
      expect(
        Array.from(c.children).map((el) => el.className.split(" ")[0]),
      ).toEqual([
        "govbb-content-text",
        "govbb-inset-text",
        "govbb-content-text",
      ]);
    });

    it("still ends a run at a hidden callout, giving two wrappers", () => {
      const c = view([
        para("A"),
        callout("W", undefined, { visible: false }),
        para("B"),
      ]);
      const wrappers = c.querySelectorAll(WRAPPER);
      expect(wrappers).toHaveLength(2);
      expect(Array.from(wrappers).map((w) => w.textContent)).toEqual([
        "A",
        "B",
      ]);
      expect(c.querySelector(".govbb-inset-text")).toBeNull();
    });

    it("ends a run at an expandable", () => {
      const c = view([para("a"), expandable("s", [para("x")]), para("b")]);
      expect(c.querySelectorAll(WRAPPER)).toHaveLength(2);
    });
  });

  describe("visibility", () => {
    it("hides a block whose authored visible is false when there is no logic", () => {
      const c = view([para("a", { visible: false }), para("b")]);
      expect(c.textContent).toBe("b");
    });

    it("lets logic override the authored visible, both ways", () => {
      const blocks = [para("a", { visible: false }), para("b"), para("c")];
      const c = view(blocks, {
        logic: { visible: { a: true, b: false }, items: {} },
      });
      expect(c.textContent).toBe("ac");
    });

    it("falls back to the authored visible for an id missing from logic", () => {
      const c = view([para("a", { visible: false }), para("b")], {
        logic: { visible: {}, items: {} },
      });
      expect(c.textContent).toBe("b");
    });

    it("hides a list item by logic, falling back to its authored visible", () => {
      const blocks = [
        list("l", [
          item("a"),
          item("b"),
          item("c", { visible: false }),
          item("d", { visible: false }),
        ]),
      ];
      const c = view(blocks, {
        logic: { visible: {}, items: { l: { a: false, d: true } } },
      });
      expect(
        Array.from(c.querySelectorAll("li")).map((li) => li.textContent),
      ).toEqual(["b", "d"]);
      const authored = view(blocks);
      expect(authored.querySelectorAll("li")).toHaveLength(2);
    });

    it("hides a nested list item", () => {
      const c = view(
        [list("l", [item("a", { items: [item("a1"), item("a2")] })])],
        { logic: { visible: {}, items: { l: { a2: false } } } },
      );
      expect(
        Array.from(c.querySelectorAll("li li")).map((li) => li.textContent),
      ).toEqual(["a1"]);
    });

    it.each([
      ["", "an empty string"],
      [[], "an empty array"],
    ])(
      "renders nothing for a list with lead-in %j (%s) and every item hidden",
      (content) => {
        const blocks = [
          {
            ...list("l", [item("a", { visible: false })]),
            content,
          } as v2.ContentBlock,
        ];
        expect(view(blocks).innerHTML).toBe("");
        expect(
          view(
            blocks.map(
              (b) =>
                ({ ...b, config: { items: [item("a")] } }) as v2.ContentBlock,
            ),
            {
              logic: { visible: {}, items: { l: { a: false } } },
            },
          ).innerHTML,
        ).toBe("");
      },
    );

    it.each([[""], [[]]])(
      "renders no lead-in <p> for content %j when items show",
      (content) => {
        const c = view([
          { ...list("l", [item("a")]), content } as v2.ContentBlock,
        ]);
        expect(c.querySelector("p")).toBeNull();
        expect(c.querySelectorAll("li")).toHaveLength(1);
      },
    );

    it("renders no empty nested list when every child is hidden", () => {
      const blocks = [
        list("l", [
          item("a", { items: [item("a1", { visible: false })] }),
          item("b", { items: [item("b1"), item("b2")] }),
        ]),
      ];
      const authored = view(blocks);
      expect(authored.querySelectorAll("li li")).toHaveLength(2);
      expect(authored.querySelector("li ul li")?.textContent).toBe("b1");
      expect(authored.querySelectorAll("li > ul")).toHaveLength(1);

      const byLogic = view(blocks, {
        logic: {
          visible: {},
          items: { l: { a1: true, b1: false, b2: false } },
        },
      });
      expect(byLogic.querySelectorAll("li > ul")).toHaveLength(1);
      expect(byLogic.querySelector("li li")?.textContent).toBe("a1");
    });

    it("applies to blocks inside an expandable and a callout", () => {
      const c = view([
        expandable("s", [para("in", { visible: false }), para("kept")]),
        callout("c", { blocks: [para("gone", { visible: false })] }),
      ]);
      expect(
        Array.from(c.querySelectorAll("details p")).map((p) => p.textContent),
      ).toEqual(["kept"]);
      expect(c.querySelectorAll(".govbb-inset-text > p")).toHaveLength(1);
      expect(c.textContent).not.toContain("gone");
    });

    it("keeps a list's lead-in but renders no empty list when all items are hidden", () => {
      const c = view([list("l", [item("a"), item("b")])], {
        logic: { visible: {}, items: { l: { a: false, b: false } } },
      });
      expect(c.querySelector("p")?.textContent).toBe("l");
      expect(c.querySelector("ul, ol")).toBeNull();
    });

    it("renders no grouping wrapper when all its blocks are hidden", () => {
      const c = view([para("a", { visible: false }), heading("h", 1)], {
        logic: { visible: { h: false }, items: {} },
      });
      expect(c.querySelector(WRAPPER)).toBeNull();
      expect(c.innerHTML).toBe("");
    });

    it("follows a LogicResult from evaluateLogic, hiding and showing a rule-shown block", () => {
      const blocks = [
        para("always"),
        para("revealed", { visible: false }),
        list("steps", [item("one"), item("two", { visible: false })]),
      ];
      const definition = {
        timeZone: "America/Barbados",
        steps: [
          {
            id: "p1",
            title: "p1",
            role: "questions",
            elements: [QUESTION, ...blocks],
          },
        ],
        logic: [
          {
            id: "reveal",
            when: { op: "eq", left: { answer: "show-it" }, right: "yes" },
            actions: [
              {
                type: "setVisible",
                targets: ["revealed", { list: "steps", item: "two" }],
                value: true,
              },
            ],
          },
        ],
      } as unknown as Parameters<typeof evaluateLogic>[0];

      const shown = evaluateLogic(
        definition,
        { p1: { "show-it": "yes" } },
        { today: "2026-10-04" },
      );
      const on = view(blocks, { logic: shown });
      expect(on.textContent).toContain("revealed");
      expect(on.querySelectorAll("li")).toHaveLength(2);

      const hidden = evaluateLogic(
        definition,
        { p1: { "show-it": "no" } },
        { today: "2026-10-04" },
      );
      const off = view(blocks, { logic: hidden });
      expect(off.textContent).not.toContain("revealed");
      expect(off.textContent).toContain("always");
      expect(off.querySelectorAll("li")).toHaveLength(1);
    });
  });

  it("has no accessibility violations across every block kind", async () => {
    const c = view([
      heading("Title", 1),
      para("Intro"),
      list("l", [item("a", { items: [item("a1")] }), item("b")], {
        ordered: true,
      }),
      callout("Inset note", { blocks: [para("More")] }),
      callout("Be careful", { tone: "warning" }),
      expandable("More detail", [para("Hidden detail"), heading("Sub", 2)]),
      block("contacts", "list", {
        config: { items: { context: "polyclinicContact" } },
      }),
    ]);
    expect(await axe(c)).toHaveNoViolations();
  });
});
