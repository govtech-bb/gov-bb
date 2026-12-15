import { render } from "@testing-library/react";
import {
  Missing,
  parseAnswer,
  type RichTextContext,
} from "@govtech-bb/form-runtime";
import type { v2 } from "@govtech-bb/form-types";
import { RichText } from "./rich-text";

const QUESTIONS = new Map(
  [
    { type: "question", id: "name", label: "name", kind: "text" },
    { type: "question", id: "fee", label: "fee", kind: "number" },
    { type: "question", id: "dob", label: "dob", kind: "date" },
  ].map((q) => [q.id, q as v2.Question]),
);

// A context built as form-runtime's resolve-rich-text.spec does.
const contextFor = (
  raw: Record<string, unknown> = {},
  fields: Partial<RichTextContext> = {},
): RichTextContext => ({
  answer: (id) => parseAnswer(QUESTIONS.get(id) as v2.Question, raw[id]),
  value: () => Missing,
  question: (id) => QUESTIONS.get(id) as v2.Question,
  today: "2026-10-04",
  ...fields,
});

const html = (
  value: unknown,
  raw?: Record<string, unknown>,
  fields?: Partial<RichTextContext>,
) => {
  const { container } = render(
    <RichText value={value as v2.RichText} context={contextFor(raw, fields)} />,
  );
  return container.innerHTML;
};

describe("RichText", () => {
  it("renders a plain string with no wrapper element", () => {
    expect(html("Hello")).toBe("Hello");
  });

  it.each([
    ["bold", "strong"],
    ["italic", "em"],
    ["underline", "u"],
    ["strikethrough", "s"],
    ["code", "code"],
  ])("renders the %s mark as <%s>", (mark, tag) => {
    expect(html([{ text: "x", marks: [mark] }])).toBe(`<${tag}>x</${tag}>`);
  });

  it("nests marks with the first outermost", () => {
    expect(html([{ text: "x", marks: ["bold", "italic"] }])).toBe(
      "<strong><em>x</em></strong>",
    );
  });

  it("renders a break as <br>", () => {
    expect(html(["a", { break: true }, "b"])).toBe("a<br>b");
  });

  it("renders a link as a plain <a href> holding its content", () => {
    expect(
      html([
        {
          link: "https://example.com/x",
          content: [{ text: "go", marks: ["bold"] }],
        },
      ]),
    ).toBe('<a href="https://example.com/x"><strong>go</strong></a>');
  });

  it("builds a landingUrl link from the context origin, else alpha.gov.bb", () => {
    const link = [
      {
        link: { context: "landingUrl", path: "/services" },
        content: "Services",
      },
    ];
    expect(html(link, {}, { landingUrl: "https://landing.test//" })).toBe(
      '<a href="https://landing.test/services">Services</a>',
    );
    expect(html(link)).toBe(
      '<a href="https://alpha.gov.bb/services">Services</a>',
    );
  });

  it("formats an answer reference as a number, currency and date", () => {
    expect(
      html([{ answer: "fee", format: { type: "number" } }], { fee: "1234.5" }),
    ).toBe("1,234.5");
    expect(
      html([{ answer: "fee", format: { type: "currency", currency: "BBD" } }], {
        fee: "1234.5",
      }),
    ).toBe("$1,234.50");
    expect(
      html([{ answer: "dob", format: { type: "date", style: "long" } }], {
        dob: "1990-03-05",
      }),
    ).toBe("5 March 1990");
  });

  it("shows a missing answer's fallback, or nothing", () => {
    expect(html([{ answer: "name", fallback: "nobody" }])).toBe("nobody");
    expect(html([{ answer: "name" }])).toBe("");
  });

  it("applies a polyclinic reference's marks, to its fallback too", () => {
    const reference = {
      context: "polyclinic",
      marks: ["bold"],
      fallback: "your local polyclinic",
    };
    expect(html([reference], {}, { polyclinic: "Randall Phillips" })).toBe(
      "<strong>Randall Phillips</strong>",
    );
    expect(html([reference])).toBe("<strong>your local polyclinic</strong>");
  });

  it("shows answer text literally, never as markup", () => {
    const out = html([{ answer: "name" }], { name: "<b>x</b>" });
    expect(out).toBe("&lt;b&gt;x&lt;/b&gt;");
  });

  it("renders a link with an unsafe href as its text, with no <a>", () => {
    const out = html([{ link: "javascript:alert(1)", content: "click" }]);
    expect(out).toBe("click");
    expect(out).not.toContain("<a");
  });
});
