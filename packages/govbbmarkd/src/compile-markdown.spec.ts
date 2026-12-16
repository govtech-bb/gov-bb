import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { toHtml } from "hast-util-to-html";
import {
  analyzeContentMarkdown,
  compileContentMarkdown,
  compileUnsanitizedLegacyMarkdown,
} from "./compile-markdown.ts";

describe("compileContentMarkdown", () => {
  it("preserves leading rules in bodies whose metadata is stored separately", () => {
    const body = "---\n\nYou must submit before Friday.\n\n---\n\nApply below.";
    const result = compileContentMarkdown(body, { frontmatter: false });
    expect(result.ok && result.value.text).toBe(
      "You must submit before Friday. Apply below.",
    );
    expect(analyzeContentMarkdown(body, { frontmatter: false }).text).toBe(
      "You must submit before Friday. Apply below.",
    );
  });
  it("returns located diagnostics instead of a partial render tree", () => {
    const result = compileContentMarkdown(
      ':::action{href="javascript:alert(1)"}\nRun\n:::',
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("Expected invalid Markdown");
    expect(result.errors[0]).toMatchObject({
      code: "unsafe-url",
      line: 1,
      column: 1,
    });
    expect(result).not.toHaveProperty("value");
  });

  it("compiles a contact block to the record reference its host reads", () => {
    const result = compileContentMarkdown(
      '::contact{collection="offices" record="bridgetown" fields="phone, email"}',
    );
    if (!result.ok) throw new Error("Expected valid Markdown");
    expect(result.value.hast.children[0]).toMatchObject({
      type: "element",
      tagName: "contact-record",
      properties: {
        collection: "offices",
        record: "bridgetown",
        fields: "phone,email",
      },
      children: [],
    });
  });
  it("compiles a fact to the value its host reads, keeping its fallback, and as plain text in a link", () => {
    const result = compileContentMarkdown(
      'Call :fact[the office]{collection="offices" record="bridgetown" field="phone"} or [ring :fact{collection="offices" record="bridgetown" field="phone"}](/contact).',
    );
    if (!result.ok) throw new Error("Expected valid Markdown");
    expect(result.value.hast.children[0]).toMatchObject({
      type: "element",
      tagName: "p",
      children: [
        { type: "text", value: "Call " },
        {
          type: "element",
          tagName: "collection-fact",
          properties: {
            collection: "offices",
            record: "bridgetown",
            field: "phone",
          },
          children: [{ type: "text", value: "the office" }],
        },
        { type: "text", value: " or " },
        {
          type: "element",
          tagName: "a",
          children: [
            { type: "text", value: "ring " },
            {
              type: "element",
              tagName: "collection-fact",
              properties: { plain: "true" },
              children: [],
            },
          ],
        },
        { type: "text", value: "." },
      ],
    });
  });
  it.each([
    ["full", "[c]", "c"],
    ["collapsed", "[]", ""],
    ["shortcut", "", ""],
  ])("keeps a fact plain in a %s reference link", (_, suffix, id) => {
    const label =
      'Ring :fact{collection="offices" record="bridgetown" field="phone"}';
    const result = compileContentMarkdown(
      `[${label}]${suffix}\n\n[${id || label}]: /contact`,
    );
    if (!result.ok) throw result.errors[0];
    expect(result.value.hast.children[0]).toMatchObject({
      children: [
        {
          tagName: "a",
          properties: { href: "/contact" },
          children: [
            { value: "Ring " },
            { tagName: "collection-fact", properties: { plain: "true" } },
          ],
        },
      ],
    });
  });

  it.each(["escape", "legacy"] as const)(
    "compiles highlights and muted text to the elements landing draws, in %s mode",
    (html) => {
      const compiled = (source: string) => {
        const result = compileContentMarkdown(source, { html });
        if (!result.ok) throw result.errors[0];
        return result.value.hast.children;
      };
      expect(
        compiled(
          '::::highlights\n:::highlight{title="Water"}\nStore water.\\\nFill baths.\n:::\n::::',
        ),
      ).toMatchObject([
        {
          type: "element",
          tagName: "highlights",
          properties: {},
          children: [
            {
              type: "element",
              tagName: "highlight",
              properties: { title: "Water" },
              children: expect.arrayContaining([
                expect.objectContaining({
                  type: "text",
                  value: "Store water.",
                }),
                expect.objectContaining({ type: "element", tagName: "br" }),
              ]),
            },
          ],
        },
      ]);
      expect(compiled(":::muted{caption}\nTap **here**.\n:::")).toMatchObject([
        {
          type: "element",
          tagName: "muted",
          properties: { caption: "" },
          children: [
            { type: "text", value: "Tap " },
            { type: "element", tagName: "strong" },
            { type: "text", value: "." },
          ],
        },
      ]);
      expect(compiled(":::muted\nGrey text.\n:::")).toMatchObject([
        {
          type: "element",
          tagName: "muted",
          properties: {},
          children: [{ type: "text", value: "Grey text." }],
        },
      ]);
    },
  );

  it("resolves references and footnotes in muted text with the rest of the document", () => {
    const result = compileContentMarkdown(
      "First[^a].\n\n:::muted\nSee [the guide][g].[^b]\n:::\n\n[g]: /guide\n[^a]: One.\n[^b]: Two.",
    );
    if (!result.ok) throw result.errors[0];
    const muted = result.value.hast.children.find(
      (node) => node.type === "element" && node.tagName === "muted",
    );
    expect(muted).toMatchObject({
      children: [
        { type: "text", value: "See " },
        { type: "element", tagName: "a", properties: { href: "/guide" } },
        { type: "text", value: "." },
        {
          type: "element",
          tagName: "sup",
          children: [
            expect.objectContaining({
              properties: expect.objectContaining({
                href: "#user-content-fn-b",
              }),
              children: [{ type: "text", value: "2" }],
            }),
          ],
        },
      ],
    });
  });

  it.each(["escape", "legacy"] as const)(
    'compiles target="form" with an href to the start link the HTML marker gives (%s)',
    (html) => {
      const withoutPositions = (value: unknown) =>
        JSON.parse(
          JSON.stringify(value, (key, field: unknown) =>
            key === "position" ? undefined : field,
          ),
        );
      const marker = compileContentMarkdown(
        '<a data-start-link href="/x/start">Complete the <strong>online</strong> form</a>',
        { html: "legacy" },
      );
      const action = compileContentMarkdown(
        ':::action{target="form" href="/x/start"}\nComplete the **online** form\n:::',
        html === "legacy" ? { html } : {},
      );
      if (!marker.ok || !action.ok) throw new Error("Expected valid Markdown");
      // The marker sat in a paragraph of its own; the action is the link alone.
      const [paragraph] = marker.value.hast.children;
      if (paragraph?.type !== "element" || paragraph.tagName !== "p")
        throw new Error("Expected the marker's paragraph");
      expect(withoutPositions(action.value.hast.children)).toEqual(
        withoutPositions(paragraph.children),
      );
      expect(action.value.hast.children[0]).toMatchObject({
        tagName: "a",
        properties: { dataStartLink: "", href: "/x/start" },
      });
    },
  );
  it("escapes raw HTML by default and requires an explicit legacy opt-in", () => {
    const source = "<script>alert(1)</script>\n\n<notice>Keep this</notice>";
    const escaped = compileContentMarkdown(source);
    const legacy = compileContentMarkdown(source, { html: "legacy" });
    expect(escaped.ok && escaped.value.hast.children[0]).toMatchObject({
      type: "text",
      value: "<script>alert(1)</script>",
    });
    expect(legacy.ok && toHtml(legacy.value.hast)).toBe(
      "\n<p><notice>Keep this</notice></p>",
    );
  });

  it("uses the same heading ids for the outline and rendered links", () => {
    const result = compileContentMarkdown(
      "## Fees **and** costs\n\nFirst.\n\n## Fees and costs\n\nSecond.",
    );
    if (!result.ok) throw result.errors[0];
    expect(result.value.outline).toEqual([
      { id: "fees-and-costs", depth: 2, text: "Fees and costs" },
      { id: "fees-and-costs-1", depth: 2, text: "Fees and costs" },
    ]);
    const headings = result.value.hast.children.filter(
      (node) => node.type === "element" && node.tagName === "h2",
    );
    expect(
      headings.map((node) => node.type === "element" && node.properties.id),
    ).toEqual(result.value.outline.map((heading) => heading.id));
    expect(result.value.text).toBe(
      "Fees and costs First. Fees and costs Second.",
    );
  });
});

describe("legacy HTML sanitiser (#4296)", () => {
  const legacy = (source: string) => {
    const result = compileContentMarkdown(source, {
      html: "legacy",
      frontmatter: false,
    });
    if (!result.ok) throw result.errors[0];
    return toHtml(result.value.hast);
  };

  it.each([
    ["script", "<script>alert(1)</script>\n\nAfter", "\n<p>After</p>"],
    [
      "inline script",
      "Before <script>alert(1)</script> after",
      "<p>Before  after</p>",
    ],
    [
      "iframe",
      '<iframe src="https://example.com"></iframe>\n\nAfter',
      "\n<p>After</p>",
    ],
    [
      "style",
      "<style>body { display: none }</style>\n\nAfter",
      "\n<p>After</p>",
    ],
    [
      "on* attribute",
      '<p onclick="alert(1)" onmouseover="alert(2)">Text</p>',
      "<p>Text</p>",
    ],
    [
      "on* attribute on an image",
      '<img src="/a.png" alt="A" onerror="alert(1)">',
      '<img src="/a.png" alt="A">',
    ],
    [
      "style attribute",
      '<p style="background:url(javascript:alert(1))">Text</p>',
      "<p>Text</p>",
    ],
    [
      "javascript: SVG link",
      '<svg><a xlink:href="javascript:alert(1)"><text>Go</text></a></svg>',
      "<p><a>Go</a></p>",
    ],
    [
      "javascript: contact number",
      '<contacts>\n<contact label="Police" number="211" tel="javascript:alert(1)"></contact>\n</contacts>',
      '<contacts>\n<contact label="Police" number="211"></contact>\n</contacts>',
    ],
    [
      "contact number that links to another site",
      '<contact label="Police" number="211" tel="//example.com/x"></contact>',
      '<p><contact label="Police" number="211"></contact></p>',
    ],
    [
      "form action",
      '<form action="javascript:alert(1)"><button>Go</button></form>',
      "Go",
    ],
  ])("removes %s", (_case, source, html) => {
    expect(legacy(source)).toBe(html);
  });

  // contentUrls blanked these before the sanitiser, and still does
  it.each([
    ['<a href="javascript:alert(1)">Go</a>', '<p><a href="">Go</a></p>'],
    [
      '<a data-start-link href="javascript:alert(1)">Start now</a>',
      '<p><a data-start-link="" href="">Start now</a></p>',
    ],
    ['<img src="javascript:alert(1)" alt="A">', '<img src="" alt="A">'],
  ])("blanks a javascript: href or src: %s", (source, html) => {
    expect(legacy(source)).toBe(html);
  });

  it("keeps the legacy elements and attributes pages still use", () => {
    expect(
      legacy(
        [
          '<a data-start-link href="/apply/start">Start now</a>',
          "",
          "Line one<br>line two",
          "",
          '<highlights>\n<highlight title="Before">Plan.<br>Prepare.</highlight>\n</highlights>',
          "",
          "<muted caption>Small print</muted>",
          "",
          '<contacts>\n<contact label="Police" number="211" tel="tel:211" emergency></contact>\n</contacts>',
          "",
          "[Email us](mailto:help@example.gov.bb) or [call](tel:+12465551234).",
        ].join("\n"),
      ),
    ).toBe(
      [
        '<p><a data-start-link="" href="/apply/start">Start now</a></p>',
        "<p>Line one<br>line two</p>",
        '<highlights>\n<highlight title="Before">Plan.<br>Prepare.</highlight>\n</highlights>',
        '<p><muted caption="">Small print</muted></p>',
        '<contacts>\n<contact label="Police" number="211" tel="tel:211" emergency=""></contact>\n</contacts>',
        '<p><a href="mailto:help@example.gov.bb">Email us</a> or <a href="tel:+12465551234">call</a>.</p>',
      ].join("\n"),
    );
  });

  it("keeps every element and attribute the components compile to", () => {
    const source = [
      "::::actions",
      ':::action{href="/guide" variant="secondary"}',
      "Read guidance",
      ":::",
      ':::action{form="birth"}',
      "Apply",
      ":::",
      "::::",
      "",
      ':::action{target="form" variant="secondary"}',
      "Start now",
      ":::",
      "",
      ":::notice",
      "Take note.",
      ":::",
      "",
      ':::details{summary="More"}',
      "Detail.",
      ":::",
      "",
      "::::summary-list",
      ":::summary-item[Fee]",
      "BBD 50",
      ":::",
      "::::",
      "",
      '::contact{collection="offices" record="bridgetown" fields="phone,email"}',
      "",
      'Call :fact[the office]{collection="offices" record="bridgetown" field="phone"} or [ring :fact{collection="offices" record="bridgetown" field="phone"}](/contact).',
      "",
      ':::table[Charges]{row-headers="first" numeric-columns="2"}',
      "| Service | Cost |",
      "| --- | --- |",
      "| Copy | 10 |",
      ":::",
      "",
      "## Fees",
      "",
      "A fact[^1].",
      "",
      "[^1]: Evidence.",
    ].join("\n");
    const sanitized = compileContentMarkdown(source, { html: "legacy" });
    if (!sanitized.ok) throw sanitized.errors[0];
    expect(sanitized.value.hast).toEqual(
      compileUnsanitizedLegacyMarkdown(source),
    );
  });
});

describe("analyzeContentMarkdown", () => {
  it.each(['href="/apply"', 'form="birth"', 'target="form"'])(
    "separates action labels without separating ordinary inline links: %s",
    (destination) => {
      const source = `::::actions\n:::action{${destination}}\nApply now\n:::\n:::action{href="/guide" variant="secondary"}\nRead guidance\n:::\n::::\n\npre[fix](/guide)ed`;
      const result = analyzeContentMarkdown(source);
      expect(result.errors).toEqual([]);
      expect(result.text).toBe("Apply now Read guidance prefixed");
    },
  );
  it("indexes visible component labels and bodies, not directives or attributes", () => {
    const result = analyzeContentMarkdown(
      [
        ':::action{form="birth-certificate"}',
        "Apply **now**",
        ":::",
        "",
        ':::details{summary="What you need"}',
        "Bring ID.",
        ":::",
        "",
        "::::summary-list",
        ":::summary-item[Fee]",
        "BBD 50",
        ":::",
        "::::",
        "",
        ':::table[Charges]{numeric-columns="2"}',
        "| Service | Cost |",
        "| --- | --- |",
        "| Copy | 10 |",
        ":::",
      ].join("\n"),
    );
    expect(result.errors).toEqual([]);
    expect(result.text).toBe(
      "Apply now What you need Bring ID. Fee BBD 50 Charges Service Cost Copy 10",
    );
  });

  it("keeps a space between adjacent highlights and muted paragraphs, whose text has no paragraph of its own", () => {
    const result = analyzeContentMarkdown(
      [
        "::::highlights",
        ':::highlight{title="Before"}',
        "Prepare for the storm.",
        ":::",
        ':::highlight{title="During"}',
        "Keep indoors.",
        ":::",
        "::::",
        "",
        ":::muted",
        "Updated in June.",
        ":::",
        "",
        ":::muted{caption}",
        "Ask the DEM.",
        ":::",
      ].join("\n"),
    );
    expect(result.errors).toEqual([]);
    expect(result.text).toContain("storm. Keep");
    expect(result.text).toContain("June. Ask");
  });

  it("understands setext headings, references, entities and footnotes without indexing code examples", () => {
    const result = analyzeContentMarkdown(
      [
        "---",
        "title: Not body text",
        "---",
        "",
        "Intro [help][guide] &amp; advice.",
        "",
        "Fees",
        "----",
        "",
        "A fact[^source].",
        "",
        "~~~md",
        "## Not a heading",
        ':::action{form="example"}',
        "~~~",
        "",
        "[guide]: /guidance",
        "[^source]: Supporting evidence.",
      ].join("\n"),
    );
    expect(result.errors).toEqual([]);
    expect(result.outline).toEqual([{ id: "fees", depth: 2, text: "Fees" }]);
    expect(result.text).toBe(
      "Intro help & advice. Fees A fact. Supporting evidence.",
    );
    expect(result.sections).toEqual([
      { heading: null, text: "Intro help & advice." },
      {
        heading: { id: "fees", depth: 2, text: "Fees" },
        text: "A fact. Supporting evidence.",
      },
    ]);
  });

  it("reads legacy HTML headings and visible text, but not scripts, styles or attributes", () => {
    const result = analyzeContentMarkdown(
      '<h2 id="authored">Fees</h2>\n<p>A &amp; B</p>\n<script>hidden()</script>\n<style>.hidden{}</style>',
    );
    expect(result.outline).toEqual([
      { id: "authored", depth: 2, text: "Fees" },
    ]);
    expect(result.text).toBe("Fees A & B");
  });

  it("retains errors while extracting an incomplete draft's text", () => {
    const result = analyzeContentMarkdown(":::details[More]\nUnfinished copy.");
    expect(result.errors.some((error) => error.code === "missing-fence")).toBe(
      true,
    );
    expect(result.text).toBe("More Unfinished copy.");
    expect(result).not.toHaveProperty("hast");
  });

  it("rejoins sections to the document text for generated prose and headings", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            heading: fc.boolean(),
            text: fc.stringMatching(/^[a-zA-Z0-9 ]{1,60}$/),
          }),
          { maxLength: 20 },
        ),
        (parts) => {
          const source = parts
            .map((part) => (part.heading ? "## " : "") + part.text)
            .join("\n\n");
          const result = analyzeContentMarkdown(source);
          expect(
            result.sections
              .flatMap((section) => [section.heading?.text ?? "", section.text])
              .filter(Boolean)
              .join(" "),
          ).toBe(result.text);
          expect(
            new Set(result.outline.map((heading) => heading.id)).size,
          ).toBe(result.outline.length);
        },
      ),
      { numRuns: 150 },
    );
  });
});
