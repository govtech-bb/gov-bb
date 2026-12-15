import type { v2 } from "@govtech-bb/form-types";
import { buildFormV2, savedValuesV2, stateKey } from "./build-form-v2";
import v2MinimalContract from "../../../contracts/v2-minimal-contract.json";

const question = (q: Record<string, unknown>) => ({
  type: "question",
  label: "A question",
  ...q,
});

const served = (
  pages: Record<string, unknown>[],
  extra: Record<string, unknown> = {},
): v2.ServedForm =>
  ({
    schemaVersion: 2,
    id: "test-form",
    title: "Test form",
    mode: "application",
    locale: "en-GB",
    timeZone: "America/Barbados",
    settings: { hiddenAnswers: "retain" },
    requiresPayment: false,
    steps: [
      ...pages,
      {
        id: "check-your-answers",
        role: "review",
        title: "Check",
        elements: [],
      },
      {
        id: "submission-confirmation",
        role: "confirmation",
        title: "Done",
        elements: [],
      },
    ],
    ...extra,
  }) as v2.ServedForm;

const people = {
  id: "people",
  role: "questions",
  title: "People",
  repeat: { min: 1, max: 3, addLabel: "Add another?" },
  elements: [question({ id: "name", kind: "text" })],
};

const details = {
  id: "details",
  role: "questions",
  title: "Details",
  elements: [
    { type: "paragraph", id: "intro", content: "Tell us about you." },
    question({ id: "full-name", key: "name", kind: "text" }),
    question({ id: "age", kind: "number" }),
    question({ id: "born", kind: "date" }),
    question({ id: "agree", kind: "boolean" }),
    question({ id: "coordinates", kind: "hidden" }),
    question({
      id: "colour",
      kind: "choice",
      options: [
        { id: "red", label: "Red", value: "red" },
        { id: "blue", label: "Blue", value: "blue" },
      ],
      config: { selection: "single", presentation: "radio" },
    }),
    question({
      id: "pets",
      kind: "choice",
      options: [
        { id: "cat", label: "Cat", value: "cat" },
        { id: "dog", label: "Dog", value: "dog" },
      ],
      config: { selection: "multiple", presentation: "checkboxes" },
    }),
    question({ id: "phones", kind: "phone", repeat: { min: 1 } }),
  ],
};

describe("buildFormV2", () => {
  it("builds pages with their roles, and questions with id, key and state key", () => {
    const meta = buildFormV2(served([details]));

    expect(meta).toMatchObject({
      schemaVersion: 2,
      formId: "test-form",
      formTitle: "Test form",
      form: { timeZone: "America/Barbados", requiresPayment: false },
    });
    expect(meta.form).not.toHaveProperty("steps");
    expect(meta.pages.map(({ id, role }) => [id, role])).toEqual([
      ["details", "questions"],
      ["check-your-answers", "review"],
      ["submission-confirmation", "confirmation"],
    ]);
    // Content blocks stay in the page's elements, but aren't questions.
    expect(meta.pages[0]?.elements).toHaveLength(9);
    expect(meta.pages[0]?.questions).toHaveLength(8);
    expect(
      meta.pages[0]?.questions
        .slice(0, 2)
        .map(({ question, key, name }) => [question.id, key, name]),
    ).toEqual([
      ["full-name", "name", "details_name"],
      ["age", "age", "details_age"],
    ]);
  });

  it("builds the forms app's minimal v2 contract", () => {
    const meta = buildFormV2(v2MinimalContract as v2.ServedForm);
    expect(meta.pages[0]?.questions[0]?.name).toBe("your-details_full-name");
  });

  it("marks a hidden question as never drawn, every other kind as drawn (fork #50)", () => {
    const drawn = Object.fromEntries(
      buildFormV2(served([details])).pages[0]!.questions.map(
        ({ question, drawn }) => [question.id, drawn],
      ),
    );
    expect(drawn.coordinates).toBe(false);
    expect(Object.values(drawn).filter((d) => !d)).toHaveLength(1);
  });

  it("makes a new idempotency key on each build", () => {
    const form = served([details]);
    expect(buildFormV2(form).idempotencyKey).not.toBe(
      buildFormV2(form).idempotencyKey,
    );
  });

  it("keeps defaults in their input shapes, today in the form's time zone", () => {
    // 03:00 UTC on 15 March is still 14 March in Barbados (UTC-4).
    const now = Date.UTC(2026, 2, 15, 3);
    const meta = buildFormV2(
      served([
        {
          id: "defaults",
          role: "questions",
          title: "Defaults",
          elements: [
            question({ id: "nickname", kind: "text", default: "Bob" }),
            question({ id: "count", kind: "number", default: 3 }),
            question({ id: "start", kind: "date", default: "2026-01-02" }),
            question({
              id: "today",
              kind: "date",
              default: { context: "today" },
            }),
            question({ id: "open", kind: "boolean", default: false }),
            question({
              id: "codes",
              kind: "text",
              default: "x",
              repeat: { min: 2 },
            }),
            question({ id: "none", kind: "text" }),
          ],
        },
      ]),
      now,
    );

    expect(meta.defaultValues).toEqual({
      defaults_nickname: "Bob",
      defaults_count: "3",
      defaults_start: { day: "02", month: "01", year: "2026" },
      defaults_today: { day: "14", month: "03", year: "2026" },
      defaults_open: false,
      defaults_codes: ["x", "x"],
    });
  });

  it("fails with a clear error on a kind it doesn't know", () => {
    expect(() =>
      buildFormV2(
        served([
          {
            id: "odd",
            role: "questions",
            title: "Odd",
            elements: [question({ id: "signature", kind: "signature" })],
          },
        ]),
      ),
    ).toThrow(
      'Question "signature" on page "odd" is of kind "signature", which this form can\'t show',
    );
  });

  it("fails with a clear error on a component ref the API didn't place", () => {
    expect(() =>
      buildFormV2(
        served([
          {
            id: "refs",
            role: "questions",
            title: "Refs",
            elements: [{ type: "question", ref: "components/email" }],
          },
        ]),
      ),
    ).toThrow('Page "refs" holds the unplaced component "components/email"');
  });
});

describe("stateKey", () => {
  it("is `${pageId}_${key}`, and `${pageId}~N_${key}` for a later entry", () => {
    expect(stateKey("people", "name")).toBe("people_name");
    expect(stateKey("people", "name", 2)).toBe("people~2_name");
  });
});

describe("savedValuesV2", () => {
  const meta = buildFormV2(served([details, people]));

  it("keeps saved answers that fit, so progress survives a reload", () => {
    const saved = {
      details_name: "Ann",
      details_age: "42",
      details_born: { day: "1", month: "2", year: "1990" },
      details_agree: true,
      details_coordinates: "13.1,-59.6",
      details_colour: "red",
      details_pets: ["cat", "dog"],
      details_phones: ["246 555 0100"],
      people_name: "Ann",
      "people~1_name": "Ben",
      "people~2_name": "Cy",
    };
    expect(savedValuesV2(meta, saved)).toEqual(saved);
  });

  it("returns nothing when nothing is saved", () => {
    expect(savedValuesV2(meta, null)).toEqual({});
  });

  it("drops each saved answer that doesn't fit, one by one, keeping the rest", () => {
    const saved = {
      details_name: "Ann",
      // A question the form no longer has, or a v1 key it doesn't use.
      "details_full-name": "Ann",
      gone_thing: "x",
      // Not in the input shape.
      details_age: 42,
      details_born: "1990-02-01",
      details_agree: "yes",
      details_colour: "green",
      details_pets: ["cat", "fish"],
      details_phones: "246 555 0100",
      // An entry of a page that doesn't repeat, or past the page's max.
      "details~1_name": "Ann",
      "people~3_name": "Di",
    };
    expect(savedValuesV2(meta, saved)).toEqual({ details_name: "Ann" });
  });

  describe("input shapes of a file, opening hours and a date", () => {
    const shapes = buildFormV2(
      served([
        {
          id: "shapes",
          role: "questions",
          title: "Shapes",
          elements: [
            question({ id: "upload", kind: "file" }),
            question({ id: "hours", kind: "opening-hours" }),
            question({ id: "born", kind: "date" }),
          ],
        },
      ]),
    );
    const kept = (value: Record<string, unknown>) =>
      savedValuesV2(shapes, value);

    it("keeps a file list of entries and drops one of bare names", () => {
      const files = { shapes_upload: [{ key: "k", name: "a.pdf" }] };
      expect(kept(files)).toEqual(files);
      expect(kept({ shapes_upload: ["a.pdf"] })).toEqual({});
    });

    it("keeps opening hours as strings and drops other items", () => {
      const hours = { shapes_hours: ["Monday 09:00 - 17:00"] };
      expect(kept(hours)).toEqual(hours);
      expect(kept({ shapes_hours: [1] })).toEqual({});
    });

    it("drops a date with a part that isn't text", () => {
      expect(
        kept({ shapes_born: { day: 1, month: "2", year: "1990" } }),
      ).toEqual({});
    });
  });

  it.each([
    ["numbers", 1, 2],
    ["booleans", true, false],
  ])(
    "keeps a choice of typed values, %s, as the field stores them: text",
    (_, a, b) => {
      const typed = buildFormV2(
        served([
          {
            id: "typed",
            role: "questions",
            title: "Typed",
            elements: [
              question({
                id: "pick",
                kind: "choice",
                options: [
                  { id: "a", label: "A", value: a },
                  { id: "b", label: "B", value: b },
                ],
                config: { selection: "single", presentation: "radio" },
              }),
              question({
                id: "many",
                kind: "choice",
                options: [
                  { id: "a", label: "A", value: a },
                  { id: "b", label: "B", value: b },
                ],
                config: { selection: "multiple", presentation: "checkboxes" },
              }),
            ],
          },
        ]),
      );
      const saved = { typed_pick: String(a), typed_many: [String(b)] };
      expect(savedValuesV2(typed, saved)).toEqual(saved);
    },
  );

  it("keeps an unticked one-option checkbox", () => {
    const declare = buildFormV2(
      served([
        {
          id: "declare",
          role: "questions",
          title: "Declare",
          elements: [
            question({
              id: "terms",
              kind: "choice",
              options: [{ id: "yes", label: "I agree", value: "yes" }],
              config: { selection: "single", presentation: "checkboxes" },
            }),
          ],
        },
      ]),
    );
    expect(savedValuesV2(declare, { declare_terms: "" })).toEqual({
      declare_terms: "",
    });
  });
});
