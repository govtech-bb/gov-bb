import { render } from "@testing-library/react";
import { isDateValidationError } from "@govtech-bb/form-validation";
import { Missing, evaluateLogic } from "@govtech-bb/form-runtime";
import type { FormStep, Primitive, v2 } from "@govtech-bb/form-types";
import { mapFieldToLocale } from "../../lib/form-builder/field-mapper";
import { answersV2, buildFormV2, stateKey, type FormMetaV2 } from "@forms/lib";
import {
  answerContextV2,
  errorCodesV2,
  fieldViewModelFromV2,
  questionErrorsV2,
  richTextContextV2,
  validatorsFromV2,
} from "./question-view";

const q = (extra: object): v2.Question =>
  ({
    type: "question",
    id: "thing",
    label: "Thing",
    kind: "text",
    ...extra,
  }) as v2.Question;

const choice = (selection: string, presentation: string, extra: object = {}) =>
  q({
    kind: "choice",
    options: [
      { id: "a", label: "Option A", value: "a" },
      { id: "b", label: "Option B", value: "b" },
    ],
    config: { selection, presentation },
    ...extra,
  });

const served = (...questions: v2.Question[]) =>
  ({
    id: "demo",
    title: "Demo",
    timeZone: "America/Barbados",
    steps: [
      {
        id: "page-one",
        role: "questions",
        title: "One",
        elements: questions,
      },
    ],
  }) as unknown as v2.ServedForm;

const meta = (...questions: v2.Question[]) => buildFormV2(served(...questions));
// The logic result for answers in the browser's state, as useLogicV2 makes it.
const logicOf = (m: FormMetaV2, values: Record<string, unknown> = {}) =>
  evaluateLogic(
    {
      steps: m.pages,
      logic: m.form.logic,
      calculated: m.form.calculated,
      timeZone: m.form.timeZone,
    },
    answersV2(m, values),
  );
const modelOf = (question: v2.Question) => meta(question).pages[0].questions[0];

const context = richTextContextV2(meta(q({})), logicOf(meta(q({}))));
const view = (question: v2.Question) =>
  fieldViewModelFromV2(
    modelOf(question),
    "page-one",
    context,
    logicOf(meta(question)),
  );
// What a validator reads: the logic result and its context.
const reading = (
  m: FormMetaV2,
  values: Record<string, unknown> = {},
  today?: string,
) => {
  const logic = logicOf(m, values);
  return { logic, context: richTextContextV2(m, logic, today) };
};

describe("fieldViewModelFromV2", () => {
  it("keys the field by its state key", () => {
    expect(view(q({ key: "firstName" }))).toMatchObject({
      id: "page-one_firstName",
      stepId: "page-one",
      fieldId: "firstName",
      disabled: false,
      indented: false,
    });
  });

  it("gives the input v1's name for the same label (owner decision)", () => {
    const label = "Your FULL Name";
    const v1 = mapFieldToLocale(
      { fieldId: "full-name", label, htmlType: "text" } as Primitive,
      { stepId: "page-one", title: "One", elements: [] } as unknown as FormStep,
    );
    expect(view(q({ label })).name).toBe(v1.name);
    expect(v1.name).toBe("Your full name");
  });

  it.each([
    ["text", {}, "text"],
    ["long-text", {}, "textarea"],
    ["email", {}, "email"],
    ["phone", {}, "tel"],
    ["number", {}, "number"],
    ["time", {}, "time"],
    ["date", {}, "date"],
    ["file", {}, "file"],
    ["opening-hours", {}, "opening-hours"],
    ["address-lookup", {}, "address-lookup"],
    ["boolean", { config: { presentation: "disclosure" } }, "show-hide"],
    ["hidden", {}, "hidden"],
  ])("maps kind %s to type %s", (kind, extra, type) => {
    expect(view(q({ kind, ...extra })).type).toBe(type);
  });

  it.each([
    ["single", "radio", "radio"],
    ["single", "dropdown", "select"],
    ["multiple", "checkboxes", "checkbox"],
  ])("maps a %s %s choice to %s", (selection, presentation, type) => {
    expect(view(choice(selection, presentation)).type).toBe(type);
  });

  it("maps a lone confirmation checkbox to checkbox with its one option", () => {
    const model = view(
      q({
        kind: "choice",
        options: [{ id: "yes", label: "I agree", value: "yes" }],
        config: { selection: "single", presentation: "checkboxes" },
      }),
    );
    expect(model.type).toBe("checkbox");
    expect(model.options).toEqual([
      { id: "yes", label: "I agree", value: "yes" },
    ]);
  });

  it("maps an accordion to its groups", () => {
    const model = view(
      q({
        kind: "choice",
        options: [
          { id: "a", label: "Option A", value: "a" },
          { id: "b", label: "Option B", value: "b" },
        ],
        config: {
          selection: "multiple",
          presentation: "accordion",
          groups: [
            { id: "g1", label: "First", optionIds: ["a"] },
            { id: "g2", label: "Second", higherRisk: true, optionIds: ["b"] },
          ],
        },
      }),
    );
    expect(model.type).toBe("checkbox-accordion");
    expect(model.groups).toEqual([
      {
        label: "First",
        higherRisk: undefined,
        options: [{ id: "a", label: "Option A", value: "a" }],
      },
      {
        label: "Second",
        higherRisk: true,
        options: [{ id: "b", label: "Option B", value: "b" }],
      },
    ]);
  });

  it("uses the option value as the option id and its text as the label", () => {
    const model = view(
      q({
        kind: "choice",
        options: [
          {
            id: "opt-one",
            label: ["Plain ", { text: "bold", marks: ["bold"] }],
            value: "one",
          },
          { id: "opt-two", label: "Two", value: 2 },
        ],
        config: { selection: "single", presentation: "radio" },
      }),
    );
    expect(model.options).toEqual([
      { id: "one", label: "Plain bold", value: "one" },
      { id: "2", label: "Two", value: "2" },
    ]);
  });

  it("leaves out an option authored as not visible", () => {
    const model = view(
      choice("single", "radio", {
        options: [
          { id: "a", label: "A", value: "a" },
          { id: "b", label: "B", value: "b", visible: false },
        ],
      }),
    );
    expect(model.options?.map((o) => o.value)).toEqual(["a"]);
  });

  it("is required only when the authored rule says true", () => {
    const rule = (value: boolean) => ({ value, message: "Enter it" });
    expect(view(q({ required: rule(true) })).required).toBe(true);
    expect(view(q({ required: rule(false) })).required).toBe(false);
    expect(view(q({})).required).toBe(false);
  });

  it("hides the label only when its part is not visible", () => {
    expect(view(q({})).hideLabel).toBe(false);
    expect(view(q({ parts: { label: { visible: false } } })).hideLabel).toBe(
      true,
    );
    expect(view(q({ parts: { label: { visible: true } } })).hideLabel).toBe(
      false,
    );
  });

  it("renders label and hint as rich text and gives the label as text", () => {
    const model = view(
      q({
        label: ["Your ", { text: "name", marks: ["bold"] }],
        hint: ["Use ", { text: "legal", marks: ["italic"] }, " name"],
      }),
    );
    expect(model.labelText).toBe("Your name");
    const { container } = render(
      <>
        <div id="l">{model.label}</div>
        <div id="h">{model.hint}</div>
      </>,
    );
    expect(container.querySelector("#l")?.innerHTML).toBe(
      "Your <strong>name</strong>",
    );
    expect(container.querySelector("#h")?.innerHTML).toBe(
      "Use <em>legal</em> name",
    );
  });

  it("renders a hint made of blocks through the content blocks", () => {
    const model = view(
      q({
        hint: [{ id: "p", type: "content", kind: "paragraph", content: "Hi" }],
      }),
    );
    const { container } = render(<>{model.hint}</>);
    expect(container.textContent).toBe("Hi");
  });

  it("has no hint without one", () => {
    expect(view(q({})).hint).toBeUndefined();
  });

  it("carries width, placeholder, mask, prefix, step and disabled", () => {
    expect(
      view(
        q({
          disabled: true,
          config: { width: "short", placeholder: "Type", mask: "999" },
        }),
      ),
    ).toMatchObject({
      disabled: true,
      width: "short",
      placeholder: "Type",
      mask: "999",
    });
    expect(
      view(
        q({
          kind: "number",
          config: { prefix: "$", step: 0.01, width: "medium" },
        }),
      ),
    ).toMatchObject({ prefix: "$", step: 0.01, width: "medium" });
    expect(view(q({ kind: "time", config: { stepSeconds: 900 } })).step).toBe(
      900,
    );
    expect(
      view(
        choice("single", "radio", {
          config: { selection: "single", presentation: "radio", width: "long" },
        }),
      ).width,
    ).toBe("long");
  });

  const fileRules = {
    types: {
      id: "fileTypes",
      type: "fileTypes",
      value: ["application/pdf", ".png"],
      message: "Use a PDF or PNG",
    },
    each: {
      id: "maxFileSize",
      type: "maxFileSize",
      value: 5,
      unit: "MB",
      message: "Too big",
    },
    total: {
      id: "maxTotalFileSize",
      type: "maxTotalFileSize",
      value: 20,
      unit: "MB",
      message: "Too big in all",
    },
  };
  const fileView = (...rules: object[]) =>
    view(q({ kind: "file", config: { multiple: true }, validation: rules }))
      .file;

  it("carries a file question's types", () => {
    expect(fileView(fileRules.types)).toEqual({
      multiple: true,
      types: ["application/pdf", ".png"],
      typesError: "Use a PDF or PNG",
    });
  });

  it("maps a per-file limit to itemMaxSize, as v1 does", () => {
    expect(fileView(fileRules.each)).toMatchObject({
      itemMaxSize: { value: 5 * 1_048_576, error: "Too big" },
      maxSize: undefined,
    });
  });

  it("maps a total limit to maxSize, as v1 does", () => {
    expect(fileView(fileRules.total)).toMatchObject({
      maxSize: 20 * 1_048_576,
      itemMaxSize: undefined,
    });
  });

  it("maps both limits, each to its own slot", () => {
    expect(fileView(fileRules.each, fileRules.total)).toMatchObject({
      maxSize: 20 * 1_048_576,
      itemMaxSize: { value: 5 * 1_048_576, error: "Too big" },
    });
  });

  it("has file settings for a file question with no rules, and only then", () => {
    expect(view(q({ kind: "file" })).file).toEqual({
      multiple: false,
      types: [],
    });
    expect(view(q({})).file).toBeUndefined();
  });

  it("gives an address lookup no targets", () => {
    expect(view(q({ kind: "address-lookup" })).addressTargets).toBeUndefined();
  });
});

const run = (
  question: v2.Question,
  value: unknown,
  values: Record<string, unknown> = {},
) => {
  const m = meta(question);
  const properties = validatorsFromV2(modelOf(question), () =>
    reading(m, values, "2026-10-04"),
  );
  return properties.onDynamic?.({
    value,
    fieldApi: undefined as never,
  } as never);
};

describe("validatorsFromV2", () => {
  const required = { value: true, message: "Enter your name" };

  it("returns the required message for an empty answer", () => {
    expect(run(q({ required }), "")).toEqual(["Enter your name"]);
  });

  it("passes an empty optional answer", () => {
    expect(run(q({}), "")).toBeUndefined();
  });

  it("returns the first failing rule's message, in list order", () => {
    const question = q({
      validation: [
        { id: "minLength", type: "minLength", value: 5, message: "Too short" },
        {
          id: "pattern",
          type: "pattern",
          pattern: "^\\d+$",
          flags: "",
          message: "Digits",
        },
      ],
    });
    expect(run(question, "ab")).toEqual(["Too short"]);
    expect(run(question, "abcdef")).toEqual(["Digits"]);
    expect(run(question, "123456")).toBeUndefined();
  });

  it("resolves answer references in a message as plain text", () => {
    const question = q({
      validation: [
        {
          id: "minLength",
          type: "minLength",
          value: 5,
          message: ["Longer than ", { text: "five", marks: ["bold"] }],
        },
      ],
    });
    expect(run(question, "ab")).toEqual(["Longer than five"]);
  });

  it("returns the unreadable number message", () => {
    expect(run(q({ kind: "number" }), "abc")).toEqual([
      "Enter a number, like 1250 or 0.50",
    ]);
  });

  it("returns a date's incomplete input message with its parts", () => {
    const [error] = run(q({ kind: "date", label: "Date of birth" }), {
      day: "1",
      month: "",
      year: "",
    }) as unknown[];
    expect(isDateValidationError(error)).toBe(true);
    expect(error).toEqual({
      message: "Date of birth must include a month and year",
      parts: ["month", "year"],
    });
  });

  it("validates a complete date against its rules", () => {
    const question = q({
      kind: "date",
      validation: [
        {
          id: "dateAfter",
          type: "dateAfter",
          value: "2020-01-01",
          message: "After 2020",
        },
      ],
    });
    expect(run(question, { day: "1", month: "1", year: "2019" })).toEqual([
      "After 2020",
    ]);
    expect(
      run(question, { day: "1", month: "1", year: "2021" }),
    ).toBeUndefined();
  });

  it("passes an empty optional date", () => {
    expect(
      run(q({ kind: "date" }), { day: "", month: "", year: "" }),
    ).toBeUndefined();
  });

  it("reads a rule's bound from another answer", () => {
    const start = q({ id: "start", kind: "date", label: "Start" });
    const end = q({
      id: "end",
      kind: "date",
      validation: [
        {
          id: "dateAfter",
          type: "dateAfter",
          value: { answer: "start" },
          message: "After the start",
        },
      ],
    });
    const m = meta(start, end);
    const properties = validatorsFromV2(m.pages[0].questions[1], () =>
      reading(m, {
        "page-one_start": { day: "10", month: "5", year: "2026" },
      }),
    );
    const check = (day: string) =>
      properties.onDynamic?.({
        value: { day, month: "5", year: "2026" },
        fieldApi: undefined as never,
      } as never);
    expect(check("9")).toEqual(["After the start"]);
    expect(check("11")).toBeUndefined();
  });

  it("reads a rule's bound from a calculated value", () => {
    const question = q({
      kind: "number",
      validation: [
        {
          id: "maximum",
          type: "maximum",
          value: { value: "cap" },
          message: "Over the cap",
        },
      ],
    });
    const m = buildFormV2({
      ...served(question),
      calculated: [{ id: "cap", valueType: "number", expression: 5 }],
    } as unknown as v2.ServedForm);
    const properties = validatorsFromV2(m.pages[0].questions[0], () =>
      reading(m),
    );
    const check = (value: string) =>
      properties.onDynamic?.({ value, fieldApi: undefined as never } as never);
    expect(check("6")).toEqual(["Over the cap"]);
    expect(check("5")).toBeUndefined();
  });
});

describe("questionErrorsV2", () => {
  const required = { value: true, message: "Enter it" };
  const errorsOf = (visible: boolean) => {
    const m = meta(q({ visible, required }));
    const { logic, context } = reading(m);
    return questionErrorsV2(m.pages[0].questions[0], "", context, logic);
  };

  it("judges a question logic shows", () => {
    expect(errorsOf(true)).toEqual([
      { ruleId: "required", message: "Enter it" },
    ]);
  });

  it("has no errors for a question logic hides", () => {
    expect(errorsOf(false)).toEqual([]);
  });
});

describe("answerContextV2", () => {
  const m = meta(
    q({ id: "name" }),
    q({ id: "age", kind: "number" }),
    q({ id: "born", kind: "date" }),
  );
  const values = {
    "page-one_name": "Ada",
    "page-one_age": "12",
    "page-one_born": { day: "3", month: "4", year: "2001" },
  };
  const ctx = answerContextV2(m, logicOf(m, values), "2026-10-04");

  it("reads an answer by question id, parsed", () => {
    expect(ctx.answer("name")).toBe("Ada");
    expect(ctx.answer("age")).toBe(12);
  });

  it("turns date boxes into the ISO date", () => {
    expect(ctx.answer("born")).toBe("2001-04-03");
  });

  it("is Missing for a date it cannot read and for no boxes", () => {
    const bad = answerContextV2(
      m,
      logicOf(m, { "page-one_born": { day: "31", month: "2", year: "2001" } }),
    );
    expect(bad.answer("born")).toBe(Missing);
    expect(answerContextV2(m, logicOf(m)).answer("born")).toBe(Missing);
  });

  it("reads a choice the field stored as text as its option's typed value", () => {
    const typed = meta(
      q({
        id: "count",
        kind: "choice",
        options: [
          { id: "one", label: "One", value: 1 },
          { id: "yes", label: "Yes", value: true },
        ],
        config: { selection: "multiple", presentation: "checkboxes" },
      }),
      q({
        id: "size",
        kind: "choice",
        options: [{ id: "one", label: "One", value: 1 }],
        config: { selection: "single", presentation: "radio" },
      }),
    );
    const read = answerContextV2(
      typed,
      logicOf(typed, { "page-one_count": ["1", "true"], "page-one_size": "1" }),
    );
    expect(read.answer("count")).toEqual([1, true]);
    expect(read.answer("size")).toBe(1);
  });

  it("is Missing for an unknown id or calculated value", () => {
    expect(ctx.answer("nope")).toBe(Missing);
    expect(ctx.value("anything")).toBe(Missing);
  });

  it("carries the time zone and today", () => {
    expect(ctx.timeZone).toBe("America/Barbados");
    expect(ctx.today).toBe("2026-10-04");
  });

  it("builds a rich text context that finds questions", () => {
    const rich = richTextContextV2(m, logicOf(m, values));
    expect(rich.question("age").kind).toBe("number");
    expect(rich.answer("name")).toBe("Ada");
    expect(stateKey("page-one", "name")).toBe("page-one_name");
  });
});

describe("errorCodesV2", () => {
  const question = q({
    validation: [
      {
        id: "pattern-digits",
        type: "pattern",
        pattern: "x",
        flags: "",
        message: "m",
      },
    ],
  });

  it("maps a rule id to its rule type", () => {
    expect(
      errorCodesV2(question, [{ ruleId: "pattern-digits", message: "m" }]),
    ).toEqual(["pattern"]);
  });

  it("passes required, invalid and date input ids through", () => {
    expect(
      errorCodesV2(question, [
        { ruleId: "required", message: "m" },
        { ruleId: "invalid", message: "m" },
        { ruleId: "incomplete", message: "m" },
      ]),
    ).toEqual(["required", "invalid", "incomplete"]);
  });
});
