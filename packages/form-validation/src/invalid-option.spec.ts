import { applyFieldOverrides } from "@govtech-bb/form-types";
import type { Primitive } from "@govtech-bb/form-types";
import { validate, validateFieldEntries } from "./index";

// #3666: an answer to a radio, select, checkbox or checkbox-accordion must be
// one of the field's options. The browser only offers listed options, so these
// cases come from a hand-made POST or from a draft saved before an option was
// renamed or removed.

const FALLBACK =
  "Your earlier answer is no longer an option. Select an answer from the list.";

const OPTIONS = [
  { label: "Weekly", value: "weekly" },
  { label: "Monthly", value: "monthly" },
];

const field = (
  htmlType: "radio" | "select" | "checkbox",
  extra: Partial<Primitive> = {},
): Primitive =>
  ({
    fieldId: "f",
    label: "How often are you paid?",
    htmlType,
    options: OPTIONS,
    ...extra,
  }) as Primitive;

const accordion = (extra: Partial<Primitive> = {}): Primitive =>
  ({
    fieldId: "f",
    label: "Which items do you sell?",
    htmlType: "checkbox-accordion",
    groups: [
      { label: "Food", options: [{ label: "Fish", value: "fish" }] },
      { label: "Drink", options: [{ label: "Juice", value: "juice" }] },
    ],
    ...extra,
  }) as Primitive;

const singleCheckbox = (extra: Partial<Primitive> = {}): Primitive =>
  field("checkbox", {
    options: [{ label: "I confirm this is true", value: "confirmed" }],
    ...extra,
  });

const codes = (f: Primitive, value: unknown) =>
  validateFieldEntries(f, value, {}, { f: value }).map((e) => e.code);

const messages = (f: Primitive, value: unknown) =>
  validate({ primitives: [f], stepValues: { f: value } }).errors["f"];

describe("an answer that is not one of the field's options (#3666)", () => {
  describe.each([
    ["radio", field("radio"), "monthly", "banana"],
    ["select", field("select"), "monthly", "banana"],
    [
      "checkbox",
      field("checkbox"),
      ["weekly", "monthly"],
      ["weekly", "banana"],
    ],
    ["single checkbox (a string)", singleCheckbox(), "confirmed", "banana"],
    ["checkbox-accordion", accordion(), ["fish", "juice"], ["fish", "banana"]],
  ])("%s", (_name, f, listed, offList) => {
    it("accepts a listed answer", () => {
      expect(codes(f, listed)).toEqual([]);
    });

    it("refuses an off-list answer, even with no validations block", () => {
      expect(f.validations).toBeUndefined();
      expect(codes(f, offList)).toEqual(["invalid_option"]);
    });
  });

  it.each([
    ["radio", field("radio"), ["monthly"]],
    ["select", field("select"), 7],
    ["checkbox, a number inside the array", field("checkbox"), ["weekly", 7]],
    ["checkbox, an object", field("checkbox"), { weekly: true }],
    ["checkbox-accordion, a string", accordion(), "fish"],
  ])("refuses a value of the wrong shape: %s", (_name, f, value) => {
    expect(codes(f, value)).toEqual(["invalid_option"]);
  });

  it("refuses every answer to a field that has no options", () => {
    expect(codes(field("radio", { options: [] }), "weekly")).toEqual([
      "invalid_option",
    ]);
  });

  it("does not check fields that have no options to choose from", () => {
    const text = { fieldId: "f", label: "Name", htmlType: "text" } as Primitive;
    expect(codes(text, "banana")).toEqual([]);
  });

  describe("a blank answer is left to `required`", () => {
    it.each([
      ["a cleared select", field("select"), ""],
      ["an unticked single checkbox", singleCheckbox(), ""],
      ["no checkbox ticked", field("checkbox"), []],
      ["no answer at all", field("radio"), undefined],
      ["null", field("radio"), null],
    ])("an optional field accepts %s", (_name, f, value) => {
      expect(codes(f, value)).toEqual([]);
    });

    it("a required field still says it is required", () => {
      const f = field("select", {
        validations: { required: { value: true, error: "Select how often" } },
      });
      expect(codes(f, "")).toEqual(["required"]);
    });
  });

  describe("the message", () => {
    it("is the field's own required message, which names the question", () => {
      const f = field("radio", {
        validations: {
          required: { value: true, error: "Select how often you are paid" },
        },
      });
      expect(messages(f, "banana")).toEqual(["Select how often you are paid"]);
    });

    it("falls back when the field is optional", () => {
      expect(messages(field("radio"), "banana")).toEqual([FALLBACK]);
    });

    it("falls back when the required message names no question (#2227)", () => {
      const f = field("radio", {
        validations: { required: { value: true, error: "Select an option" } },
      });
      expect(messages(f, "banana")).toEqual([FALLBACK]);
    });

    // A box that is still ticked means the question is answered, so "Select
    // which…" would read wrong; the default explains what changed.
    it("falls back when some of a checkbox list's answers are still options", () => {
      const f = field("checkbox", {
        validations: {
          required: { value: true, error: "Select how often you are paid" },
        },
      });
      expect(messages(f, ["weekly", "gone"])).toEqual([FALLBACK]);
      expect(messages(f, ["gone"])).toEqual(["Select how often you are paid"]);
    });

    it("falls back when `required` is switched off", () => {
      const f = field("radio", {
        validations: { required: { value: false, error: "Select how often" } },
      });
      expect(messages(f, "banana")).toEqual([FALLBACK]);
    });
  });

  it("is the only error, so no other rule runs on an invalid value", () => {
    const f = field("checkbox", {
      validations: { minSelection: { value: 3 } },
    });
    expect(codes(f, ["banana"])).toEqual(["invalid_option"]);
  });

  it("still runs the field's other rules on a listed answer", () => {
    const f = field("checkbox", {
      validations: { minSelection: { value: 2 } },
    });
    expect(codes(f, ["weekly"])).toEqual(["minSelection"]);
  });

  it("accepts the 'other' that includeOther serves (#3949)", () => {
    // The validator reads the options as served: applyFieldOverrides appends
    // "Other" only when the flag is set.
    const served = applyFieldOverrides(field("select"), { includeOther: true });
    expect(codes(served, "other")).toEqual([]);
    expect(codes(field("select"), "other")).toEqual(["invalid_option"]);
  });

  it("accepts a listed option even when it is marked disabled", () => {
    // `disabled` is not rendered, so applicants can pick it today; refusing it
    // would show this error on an option the page offers.
    const f = field("radio", {
      options: [{ label: "Friend", value: "friend", disabled: true }],
    });
    expect(codes(f, "friend")).toEqual([]);
  });
});
