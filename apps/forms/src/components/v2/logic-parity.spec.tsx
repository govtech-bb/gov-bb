import fs from "node:fs";
import path from "node:path";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { v2 } from "@govtech-bb/form-types";
import { convertRecipe } from "@govtech-bb/recipe-converter";
import { evaluateLogic, Missing, placeRefs } from "@govtech-bb/form-runtime";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import { answersV2, buildFormV2, type FormMetaV2 } from "@forms/lib";
import { QuestionPageV2 } from "./question-page";
import { useLogicV2 } from "./use-logic";

vi.mock("../../lib/analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("../../lib/form-category", () => ({
  formCategory: vi.fn(() => "test-category"),
}));

/*
 * v1's conditional cases on v2 (#4238, task 3): the cases of
 * behavior-helper.spec.ts, the conditional cases of form-renderer.spec.tsx
 * and e2e/conditionals.spec.ts, run on v2 forms.
 *
 * The forms are v1 recipes put through `convertRecipe`, so each case also
 * proves the conversion: the small recipes below, and three real ones
 * (apply-to-the-barbados-youthadvance-corps, get-a-primary-school-textbook-
 * grant, apply-for-temporary-restaurant-permit). A case that reads logic
 * alone (visible, required, answers) runs `evaluateLogic` as `useLogicV2`
 * does; a case about what a person sees renders `QuestionPageV2`. The
 * Playwright run on v2 forms is #4246.
 *
 * Left out: reveals drawn inside an option (#4239) and repeats (#4240,
 * #4241). Each test name carries its v1 case. Accepted v1/v2 differences
 * (packages/form-runtime/src/parity/parity.spec.ts) are cited where a case
 * meets one.
 */

// The day logic judges `today` as, in the cases that read a date.
const TODAY = "2026-10-04";

// ---------------------------------------------------------------------------
// v1 recipes, converted
// ---------------------------------------------------------------------------

const field = (
  type: string,
  fieldId: string,
  label: string,
  overrides: object = {},
) => ({
  ref: `components/generic-${type}`,
  overrides: { fieldId, label, ...overrides },
});
const options = (...values: string[]) =>
  values.map((value) => ({ label: value, value }));
const optional = { required: { value: false } };
const mandatory = (error: string) => ({
  validations: { required: { value: true, error } },
});
const showIf = (
  targetFieldId: string,
  operator: string,
  value: unknown,
  targetStepId?: string,
) => ({
  type: "fieldConditionalOn",
  targetFieldId,
  operator,
  value,
  ...(targetStepId && { targetStepId }),
});
const stepIf = (
  targetStepId: string,
  targetFieldId: string,
  operator: string,
  value: unknown,
) => ({
  type: "stepConditionalOn",
  targetStepId,
  targetFieldId,
  operator,
  value,
});
const step = (stepId: string, elements: object[], extra: object = {}) => ({
  stepId,
  title: `Step ${stepId}`,
  elements,
  ...extra,
});

const declaration = step("declaration", [
  field("checkbox", "confirm", "Declaration", {
    options: [{ label: "I confirm", value: "confirmed" }],
    validations: optional,
  }),
]);
const confirmation = {
  stepId: "submission-confirmation",
  title: "Sent",
  elements: [],
};

const recipeOf = (steps: object[]) => ({
  formId: "parity-form",
  title: "Parity form",
  description: "A form to compare v1 and v2.",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  steps: [...steps, declaration, confirmation],
});

const metaOf = (recipe: object): FormMetaV2 =>
  buildFormV2(
    // The API places a form's component refs before it serves it.
    v2.toServed(
      placeRefs(
        convertRecipe(recipe as never).definition,
        REGISTRY_COMPONENTS_V2,
      ) as v2.FormDefinition,
    ),
  );
const formOf = (...steps: object[]) => metaOf(recipeOf(steps));

const RECIPES = path.resolve(
  __dirname,
  "../../../../api/src/forms/form-definitions/recipes",
);
const realForm = (formId: string): FormMetaV2 =>
  metaOf(JSON.parse(fs.readFileSync(`${RECIPES}/${formId}.json`, "utf8")));

// ---------------------------------------------------------------------------
// Reading logic as useLogicV2 does
// ---------------------------------------------------------------------------

const logicOf = (meta: FormMetaV2, state: Record<string, unknown> = {}) =>
  evaluateLogic(
    {
      steps: meta.pages,
      logic: meta.form.logic,
      calculated: meta.form.calculated,
      timeZone: meta.form.timeZone,
    },
    answersV2(meta, { ...meta.defaultValues, ...state }),
    { today: TODAY },
  );

// The question behind a state key (`${stepId}_${fieldId}`).
const model = (meta: FormMetaV2, name: string) => {
  const found = meta.pages
    .flatMap((page) => page.questions)
    .find((candidate) => candidate.name === name);
  if (!found) throw new Error(`No question is held under ${name}`);
  return found;
};
// Whether the question held under a state key shows.
const shows = (
  meta: FormMetaV2,
  state: Record<string, unknown>,
  name: string,
) => logicOf(meta, state).visible[model(meta, name).question.id];
// The ids of the questions pages logic shows, as the step guard counts them.
const shownPages = (meta: FormMetaV2, state: Record<string, unknown> = {}) => {
  const { visible } = logicOf(meta, state);
  return meta.pages
    .filter((page) => page.role === "questions" && visible[page.id])
    .map((page) => page.id);
};
const shownQuestions = (
  meta: FormMetaV2,
  state: Record<string, unknown>,
  pageId: string,
) => {
  const { visible } = logicOf(meta, state);
  return meta.pages
    .find((page) => page.id === pageId)!
    .questions.filter(({ question }) => visible[question.id])
    .map(({ key }) => key);
};

// ---------------------------------------------------------------------------
// Rendering a v2 page
// ---------------------------------------------------------------------------

const navigateToStep = vi.fn();
const completeAndContinue = vi.fn();
let formApi: {
  setFieldValue: (name: string, value: unknown) => void;
  state: { values: Record<string, unknown> };
};

function Page({
  formMeta,
  pageIndex = 0,
  values = {},
}: {
  formMeta: FormMetaV2;
  pageIndex?: number;
  values?: Record<string, unknown>;
}) {
  const form = useForm({
    defaultValues: { ...formMeta.defaultValues, ...values },
    validationLogic: revalidateLogic({
      mode: "submit",
      modeAfterSubmission: "change",
    }),
  });
  formApi = form;
  const { logic, getLogic, today } = useLogicV2(form, formMeta);
  return (
    <QuestionPageV2
      form={form}
      formMeta={formMeta}
      logic={logic}
      getLogic={getLogic}
      today={today}
      pageIndex={pageIndex}
      navigateToStep={navigateToStep}
      completeAndContinue={completeAndContinue}
    />
  );
}

const answer = (name: string, value: unknown) =>
  act(() => formApi.setFieldValue(name, value));
const proceed = () =>
  userEvent.click(screen.getByRole("button", { name: "Continue" }));

beforeEach(() => {
  vi.clearAllMocks();
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
});

// ---------------------------------------------------------------------------
// behavior-helper.spec.ts: getVisibleSteps
// ---------------------------------------------------------------------------

describe("behavior-helper.spec.ts on v2: which pages show", () => {
  const visit = (...rest: object[]) =>
    formOf(
      step("step0", [
        field("radio", "has-visit", "Visit?", {
          options: options("yes", "no"),
        }),
      ]),
      ...rest,
    );

  it("includes a step that has no behaviours", () => {
    const meta = formOf(step("step1", [field("text", "name", "Name")]));
    expect(shownPages(meta)).toEqual(["step1"]);
  });

  it("shows a step when the stepConditionalOn condition is met", () => {
    const meta = visit(
      step("step1", [field("text", "note", "Note")], {
        behaviours: [stepIf("step0", "has-visit", "equal", "yes")],
      }),
    );
    expect(shownPages(meta, { "step0_has-visit": "yes" })).toEqual([
      "step0",
      "step1",
    ]);
  });

  it("hides a step when the stepConditionalOn condition is NOT met", () => {
    const meta = visit(
      step("step1", [field("text", "note", "Note")], {
        behaviours: [stepIf("step0", "has-visit", "equal", "yes")],
      }),
    );
    expect(shownPages(meta, { "step0_has-visit": "no" })).toEqual(["step0"]);
  });

  it("filters correctly across multiple steps", () => {
    const meta = formOf(
      step("step0", [
        field("radio", "has-visit", "Visit?", {
          options: options("yes", "no"),
        }),
      ]),
      step("step1", [field("text", "note", "Note")], {
        behaviours: [stepIf("step0", "has-visit", "equal", "yes")],
      }),
      step("step2", [field("text", "other", "Other")]),
    );
    expect(shownPages(meta, { "step0_has-visit": "no" })).toEqual([
      "step0",
      "step2",
    ]);
  });
});

// ---------------------------------------------------------------------------
// behavior-helper.spec.ts: getVisibleFields
// ---------------------------------------------------------------------------

describe("behavior-helper.spec.ts on v2: which questions show", () => {
  const JOB = "step1_has-job";
  const jobs = (...values: string[]) =>
    field("radio", "has-job", "Has job?", { options: options(...values) });
  const gated = (behaviours: object[], extra: object = {}) =>
    field("text", "employer", "Employer", { behaviours, ...extra });

  it("includes a question with no behaviours", () => {
    const meta = formOf(step("step1", [field("text", "name", "Name")]));
    expect(shownQuestions(meta, {}, "step1")).toEqual(["name"]);
  });

  it("excludes a field with hidden: true (v1's isHidden)", () => {
    const meta = formOf(
      step("step1", [field("text", "secret", "Secret", { isHidden: true })]),
    );
    expect(shownQuestions(meta, {}, "step1")).toEqual([]);
  });

  it("includes a conditional field when its 'equal' condition passes", () => {
    const meta = formOf(
      step("step1", [
        jobs("yes", "no"),
        gated([showIf("has-job", "equal", "yes", "step1")]),
      ]),
    );
    expect(shownQuestions(meta, { [JOB]: "yes" }, "step1")).toEqual([
      "has-job",
      "employer",
    ]);
  });

  it("excludes a conditional field when its 'equal' condition fails, keeping its answer in state (#737)", () => {
    const meta = formOf(
      step("step1", [
        jobs("yes", "no"),
        gated([showIf("has-job", "equal", "yes", "step1")]),
      ]),
    );
    const state = { [JOB]: "no", step1_employer: "Acme Ltd" };
    expect(shownQuestions(meta, state, "step1")).toEqual(["has-job"]);
    // The browser keeps it (hiddenAnswers: retain), the rules read it as empty.
    expect(meta.form.settings?.hiddenAnswers).toBe("retain");
    expect(answersV2(meta, state).step1).toMatchObject({
      employer: "Acme Ltd",
    });
    expect(logicOf(meta, state).answers.employer).toBe(Missing);
  });

  it("defaults targetStepId to the field's own step when absent", () => {
    const meta = formOf(
      step("step1", [
        jobs("yes", "no"),
        gated([showIf("has-job", "equal", "yes")]),
      ]),
    );
    expect(shows(meta, { [JOB]: "yes" }, "step1_employer")).toBe(true);
    expect(shows(meta, { [JOB]: "no" }, "step1_employer")).toBe(false);
  });

  it("evaluates 'notEqual' conditions", () => {
    const meta = formOf(
      step("step1", [
        jobs("none", "part-time"),
        field("text", "details", "Details", {
          behaviours: [showIf("has-job", "notEqual", "none")],
        }),
      ]),
    );
    expect(shows(meta, { [JOB]: "none" }, "step1_details")).toBe(false);
    expect(shows(meta, { [JOB]: "part-time" }, "step1_details")).toBe(true);
    // notEqual matches an unanswered question in v1; the converter keeps that
    // (parity.spec.ts: "notEqual matches an unanswered question in v1, ...").
    expect(shows(meta, {}, "step1_details")).toBe(true);
  });

  it("evaluates 'in' conditions", () => {
    const meta = formOf(
      step("step1", [
        field("select", "has-job", "Has job?", {
          options: options("full-time", "part-time", "retired"),
        }),
        field("text", "details", "Details", {
          behaviours: [showIf("has-job", "in", ["full-time", "part-time"])],
        }),
      ]),
    );
    expect(shows(meta, { [JOB]: "part-time" }, "step1_details")).toBe(true);
    expect(shows(meta, { [JOB]: "retired" }, "step1_details")).toBe(false);
  });

  it("evaluates 'exists' conditions", () => {
    const meta = formOf(
      step("step1", [
        field("text", "has-job", "Has job?"),
        field("text", "details", "Details", {
          behaviours: [showIf("has-job", "exists", "")],
        }),
      ]),
    );
    expect(shows(meta, { [JOB]: "anything" }, "step1_details")).toBe(true);
    expect(shows(meta, {}, "step1_details")).toBe(false);
  });

  it("keeps a field visible when its condition passes but the field itself is empty", () => {
    const meta = formOf(
      step("step1", [
        jobs("yes", "no"),
        gated([showIf("has-job", "equal", "yes")]),
      ]),
    );
    expect(shows(meta, { [JOB]: "yes" }, "step1_employer")).toBe(true);
  });

  it("treats multiple fieldConditionalOn behaviours as AND: visible only when every one passes", () => {
    const meta = formOf(
      step("step1", [
        jobs("yes", "no"),
        field("radio", "had-job-before", "Had a job?", {
          options: options("yes", "no"),
        }),
        field("text", "details", "Details", {
          behaviours: [
            showIf("has-job", "equal", "yes"),
            showIf("had-job-before", "equal", "yes"),
          ],
        }),
      ]),
    );
    const at = (a: string, b: string) =>
      shows(meta, { [JOB]: a, "step1_had-job-before": b }, "step1_details");
    expect(at("yes", "yes")).toBe(true);
    expect(at("no", "yes")).toBe(false);
    expect(at("no", "no")).toBe(false);
  });

  // The converter refuses v1's `gte 0` and `lt 14` on a number (a blank
  // number satisfies them in v1, not in v2; parity.spec.ts: "v1's lte and lt
  // read a blank number as 0; v2's are unknown"), so v1's window runs on the
  // recipe that has it: the restaurant permit's lead-time warning (a content
  // block), a window of days between today and the event's start.
  it("ANDs a stacked range into the window between the bounds", () => {
    const meta = realForm("apply-for-temporary-restaurant-permit");
    const from = (days: number) => {
      const date = new Date(`${TODAY}T00:00:00Z`);
      date.setUTCDate(date.getUTCDate() + days);
      const [year, month, day] = date.toISOString().slice(0, 10).split("-");
      return { year, month, day };
    };
    const warning = (days: number) =>
      logicOf(meta, { "event-details_event-from": from(days) }).visible[
        "event-lead-time-warning"
      ];
    expect(warning(0)).toBe(true);
    expect(warning(13)).toBe(true);
    expect(warning(14)).toBe(false);
    expect(warning(-1)).toBe(false);
  });

  it("does NOT match a mixed-case value against a lowercase condition (cross-path agreement with the API)", () => {
    const meta = formOf(
      step("step1", [
        field("text", "has-job", "Has job?"),
        gated([showIf("has-job", "equal", "no")]),
      ]),
    );
    expect(shows(meta, { [JOB]: "No" }, "step1_employer")).toBe(false);
    expect(shows(meta, { [JOB]: "no" }, "step1_employer")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// behavior-helper.spec.ts: answers the applicant can't see (#3948)
// ---------------------------------------------------------------------------

describe("behavior-helper.spec.ts on v2: answers on a hidden step or field (#3948)", () => {
  // A hides B, and B's answer would otherwise hide C.
  const chain = formOf(
    step("a", [
      field("radio", "answer", "A", { options: options("yes", "no") }),
    ]),
    step(
      "b",
      [field("radio", "answer", "B", { options: options("yes", "no") })],
      {
        behaviours: [stepIf("a", "answer", "equal", "yes")],
      },
    ),
    step("c", [field("text", "answer", "C")], {
      behaviours: [stepIf("b", "answer", "notEqual", "yes")],
    }),
  );

  it("judges a condition on a field of a hidden step as if it were empty", () => {
    expect(shownPages(chain, { a_answer: "no", b_answer: "yes" })).toEqual([
      "a",
      "c",
    ]);
  });

  it("brings the answer back when its step shows again", () => {
    const state = { a_answer: "no", b_answer: "yes" };
    expect(shownPages(chain, state)).toEqual(["a", "c"]);
    // The stale "yes" stays in the browser's state while B is hidden, so
    // flipping A back shows B with it, and it hides C again.
    state.a_answer = "yes";
    expect(shownPages(chain, state)).toEqual(["a", "b"]);
    expect(
      logicOf(chain, state).answers[model(chain, "b_answer").question.id],
    ).toBe("yes");
  });

  it("judges a condition on a hidden field of a shown step as if it were empty", () => {
    const meta = formOf(
      step("about", [
        field("radio", "age-band", "Age", {
          options: options("under-25", "25-plus"),
        }),
        field("radio", "eligible", "Eligible?", {
          options: options("yes", "no"),
          behaviours: [showIf("age-band", "equal", "25-plus", "about")],
        }),
      ]),
      step("support", [field("text", "note", "Note")], {
        behaviours: [stepIf("about", "eligible", "notEqual", "yes")],
      }),
    );
    const state = { "about_age-band": "under-25", about_eligible: "yes" };
    expect(shownQuestions(meta, state, "about")).toEqual(["age-band"]);
    expect(shownPages(meta, state)).toEqual(["about", "support"]);
  });

  it("leaves hidden answers out of the values titles and passages read", () => {
    // v1 reads getVisibleValues; v2 reads logic's `answers`, Missing once hidden.
    const state = { a_answer: "no", b_answer: "yes" };
    const { answers } = logicOf(chain, state);
    expect(answers[model(chain, "a_answer").question.id]).toBe("no");
    expect(answers[model(chain, "b_answer").question.id]).toBe(Missing);
  });

  it("asks for an emergency contact once a corrected BYAC date of birth hides the parent step", () => {
    const meta = realForm("apply-to-the-barbados-youthadvance-corps");
    const year = String(Number(TODAY.slice(0, 4)) - 19);
    // v1's one-option checkbox held ["yes"]; v2's holds the option's text.
    const state = {
      "applicant-details_applicant-dob": { day: "1", month: "1", year },
      "parent-or-guardian_parent-is-emergency-contact": "yes",
    };
    const pages = shownPages(meta, state);
    expect(pages).not.toContain("parent-or-guardian");
    expect(pages).toContain("emergency-contact");
  });

  it("textbook grant: one parent-or-guardian answer drives guardian-details", () => {
    const meta = realForm("get-a-primary-school-textbook-grant");
    const pagesFor = (answerText: string) =>
      shownPages(meta, {
        "parent-or-guardian_is-parent-or-guardian": answerText,
      });
    expect(pagesFor("no")).toContain("guardian-details");
    expect(pagesFor("yes")).not.toContain("guardian-details");
    // The other half of v1's case, every child's relationship question, is a
    // question on a repeating page: left for #4241.
  });

  it("drops the organiser-only confirmation passage once the organiser question hides", () => {
    const meta = realForm("apply-for-temporary-restaurant-permit");
    const confirmationPage = meta.pages.find(
      (page) => page.id === "submission-confirmation",
    )!;
    const officerBlocks = confirmationPage.elements.filter(
      (element) =>
        element.type === "content" &&
        JSON.stringify(element).includes(
          "we have requested an Environmental Health Officer",
        ),
    );
    expect(officerBlocks.length).toBeGreaterThan(0);
    const officerRequestFor = (isForEvent: string) => {
      const { visible } = logicOf(meta, {
        "event-organiser_is-for-event": isForEvent,
        "event-organiser_is-organiser": "yes",
      });
      return officerBlocks.every((block) => visible[block.id]);
    };
    expect(officerRequestFor("yes")).toBe(true);
    // "Not for an event" hides the organiser question; its "yes" stays in the
    // browser's state but no longer counts.
    expect(officerRequestFor("no")).toBe(false);
  });

  it("optionalIf: a toggle that sets a required question optional (textbook grant's guardian id number)", () => {
    // Not in the listed sources: validation-builder.spec.ts holds v1's optionalIf cases.
    const meta = realForm("get-a-primary-school-textbook-grant");
    const id = model(meta, "guardian-details_guardian-id-number").question.id;
    expect(logicOf(meta, {}).required[id]).toBe(true);
    expect(
      logicOf(meta, { "guardian-details_guardian-passport-toggle": true })
        .required[id],
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// form-renderer.spec.tsx: conditional titles, labels and hints
// ---------------------------------------------------------------------------

describe("form-renderer.spec.tsx on v2: titles, labels and hints that change", () => {
  const watches = (value: string) => ({
    targetStepId: "applying-with",
    targetFieldId: "applying-with",
    operator: "equal",
    value,
  });
  const JOINT_HINT =
    "Include land or property you own on your own or with someone else.";
  const applyingWith = step("applying-with", [
    field("radio", "applying-with", "Applying with", {
      options: options("on-my-own", "with-another-person"),
    }),
  ]);
  const propertyOf = (land: object, extra: object = {}) =>
    formOf(
      applyingWith,
      step("property", [field("text", "land", "Land you own", land)], extra),
    );
  const WITH = { "applying-with_applying-with": "with-another-person" };
  const ALONE = { "applying-with_applying-with": "on-my-own" };

  it("renders a conditionalTitle when its condition matches the form values", () => {
    const meta = formOf(
      step("applying-for-yourself", [
        field("radio", "applying-for-yourself", "For yourself?", {
          options: options("yes", "no"),
        }),
      ]),
      step("birth-details", [field("text", "place", "Place")], {
        title: "Provide the person's birth details",
        conditionalTitle: [
          {
            targetStepId: "applying-for-yourself",
            targetFieldId: "applying-for-yourself",
            operator: "equal",
            value: "yes",
            title: "Provide your birth details",
          },
        ],
      }),
    );
    render(
      <Page
        formMeta={meta}
        pageIndex={1}
        values={{ "applying-for-yourself_applying-for-yourself": "yes" }}
      />,
    );
    expect(
      screen.getByRole("heading", { name: /Provide your birth details/ }),
    ).toBeInTheDocument();
  });

  it("falls back to the static title when no conditionalTitle matches", () => {
    const meta = formOf(
      step("applying-for-yourself", [
        field("radio", "applying-for-yourself", "For yourself?", {
          options: options("yes", "no"),
        }),
      ]),
      step("birth-details", [field("text", "place", "Place")], {
        title: "Provide the person's birth details",
        conditionalTitle: [
          {
            targetStepId: "applying-for-yourself",
            targetFieldId: "applying-for-yourself",
            operator: "equal",
            value: "yes",
            title: "Provide your birth details",
          },
        ],
      }),
    );
    render(
      <Page
        formMeta={meta}
        pageIndex={1}
        values={{ "applying-for-yourself_applying-for-yourself": "no" }}
      />,
    );
    expect(
      screen.getByRole("heading", {
        name: /Provide the person's birth details/,
      }),
    ).toBeInTheDocument();
  });

  describe("conditionalHint (#3637)", () => {
    const conditionalHint = [
      { ...watches("with-another-person"), hint: JOINT_HINT },
    ];

    it("renders the conditional hint when its condition matches", () => {
      render(
        <Page
          formMeta={propertyOf({ conditionalHint })}
          pageIndex={1}
          values={WITH}
        />,
      );
      expect(screen.getByText(JOINT_HINT)).toBeInTheDocument();
    });

    it("changes the hint when the watched answer changes", () => {
      render(
        <Page
          formMeta={propertyOf({ hint: "Static hint", conditionalHint })}
          pageIndex={1}
          values={ALONE}
        />,
      );
      expect(screen.getByText("Static hint")).toBeInTheDocument();
      answer("applying-with_applying-with", "with-another-person");
      expect(screen.getByText(JOINT_HINT)).toBeInTheDocument();
      expect(screen.queryByText("Static hint")).not.toBeInTheDocument();
    });

    it("falls back to the static hint when no conditionalHint matches", () => {
      render(
        <Page
          formMeta={propertyOf({ hint: "Static hint", conditionalHint })}
          pageIndex={1}
          values={ALONE}
        />,
      );
      expect(screen.getByText("Static hint")).toBeInTheDocument();
    });

    it("removes the hint when the watched answer stops matching and there is no static hint", () => {
      render(
        <Page
          formMeta={propertyOf({ conditionalHint })}
          pageIndex={1}
          values={WITH}
        />,
      );
      expect(screen.getByText(JOINT_HINT)).toBeInTheDocument();
      answer("applying-with_applying-with", "on-my-own");
      expect(screen.queryByText(JOINT_HINT)).not.toBeInTheDocument();
    });

    it("resolves a field's conditionalLabel and conditionalHint together", () => {
      render(
        <Page
          formMeta={propertyOf({
            conditionalLabel: [
              {
                ...watches("with-another-person"),
                label: "Land you own jointly",
              },
            ],
            conditionalHint,
          })}
          pageIndex={1}
          values={WITH}
        />,
      );
      expect(screen.getByLabelText(/Land you own jointly/)).toBeInTheDocument();
      expect(screen.getByText(JOINT_HINT)).toBeInTheDocument();
    });

    it("renders no hint when there is no static hint and no match", () => {
      render(
        <Page
          formMeta={propertyOf({ conditionalHint })}
          pageIndex={1}
          values={ALONE}
        />,
      );
      expect(screen.queryByText(JOINT_HINT)).not.toBeInTheDocument();
    });
  });

  describe("an answer on a step that is now hidden (#3948)", () => {
    // The applicant said they own property, answered "with another person" on
    // the step that question opens, then went back and said they own none.
    // The step is hidden, but the browser keeps its answer, so the label,
    // hint and title must not resolve from it.
    const meta = formOf(
      step("owns-property", [
        field("radio", "owns", "Owns property?", {
          options: options("yes", "no"),
        }),
      ]),
      step(
        "applying-with",
        [
          field("radio", "applying-with", "Applying with", {
            options: options("on-my-own", "with-another-person"),
          }),
        ],
        { behaviours: [stepIf("owns-property", "owns", "equal", "yes")] },
      ),
      step(
        "property",
        [
          field("text", "land", "Land you own", {
            hint: "Static hint",
            conditionalLabel: [
              {
                ...watches("with-another-person"),
                label: "Land you own jointly",
              },
            ],
            conditionalHint: [
              {
                ...watches("with-another-person"),
                hint: "Include land you own jointly.",
              },
            ],
          }),
        ],
        {
          title: "Tell us about your land",
          conditionalTitle: [
            {
              ...watches("with-another-person"),
              title: "Tell us about your joint land",
            },
          ],
        },
      ),
    );

    beforeEach(() => {
      render(
        <Page
          formMeta={meta}
          pageIndex={2}
          values={{
            "owns-property_owns": "no",
            "applying-with_applying-with": "with-another-person", // stale
          }}
        />,
      );
    });

    it("renders the field's default label", () => {
      expect(screen.getByLabelText(/Land you own/)).toBeInTheDocument();
      expect(screen.queryByLabelText(/jointly/)).not.toBeInTheDocument();
    });

    it("renders the field's static hint", () => {
      expect(screen.getByText("Static hint")).toBeInTheDocument();
      expect(
        screen.queryByText("Include land you own jointly."),
      ).not.toBeInTheDocument();
    });

    it("renders the step's default title", () => {
      expect(
        screen.getByRole("heading", { name: /Tell us about your land/ }),
      ).toBeInTheDocument();
    });
  });
});

// ---------------------------------------------------------------------------
// e2e/conditionals.spec.ts: the master form's conditionals
// ---------------------------------------------------------------------------

// A v1 recipe with the conditionals of contracts/master-contract.json (the
// forms e2e's master form). The contract itself is made of bare fields,
// which the converter refuses, so its conditionals are put on generic
// components. Step 5 is not a repeat here: the repeat's instances (`~1`) are
// left for #4241.
describe("conditionals.spec.ts on v2 pages", () => {
  const PERSONAL = "step-1-personal-details";
  const CONTACT = "step-2-contact-information";
  const ADDRESS = "step-3-address-employment";
  const FINANCE = "step-5-financial-information";

  const master = formOf(
    step(PERSONAL, [
      field("select", "nationality", "Nationality", {
        options: options("uk", "bb"),
        validations: optional,
      }),
      field("text", "national-id", "National ID Number", {
        behaviours: [showIf("nationality", "equal", "bb")],
        ...mandatory("National ID is required for BB nationals"),
      }),
    ]),
    step(CONTACT, [
      field("text", "telephone", "Home Telephone", { validations: optional }),
    ]),
    step(
      "random-step",
      [field("text", "empty", "Carry on", { validations: optional })],
      {
        behaviours: [stepIf(CONTACT, "telephone", "exists", "")],
      },
    ),
    step(ADDRESS, [
      field(
        "checkbox",
        "has-previous-address",
        "I have a different previous address",
        {
          options: [{ label: "I accept", value: "confirmed" }],
          validations: optional,
        },
      ),
      field("text", "previous-address", "Previous Address", {
        behaviours: [showIf("has-previous-address", "equal", "confirmed")],
        ...mandatory("Previous address is required"),
      }),
      field("text", "previous-postcode", "Previous Postcode", {
        behaviours: [showIf("has-previous-address", "equal", "confirmed")],
        ...mandatory("Previous postcode is required"),
      }),
      field("select", "employment-status", "Current Employment Status", {
        options: options(
          "employed",
          "self-employed",
          "unemployed",
          "student",
          "retired",
        ),
        validations: optional,
      }),
      ...["employer-name", "job-title", "annual-income"].map((id) =>
        field("text", id, id, {
          behaviours: [
            showIf("employment-status", "in", ["employed", "self-employed"]),
          ],
          ...mandatory(`${id} is required`),
        }),
      ),
    ]),
    step(FINANCE, [
      field("checkbox", "has-bank-account", "I have a BB bank account", {
        options: [{ label: "I do", value: "confirmed" }],
        validations: optional,
      }),
      field("text", "bank-name", "Bank Name", {
        behaviours: [showIf("has-bank-account", "equal", "confirmed")],
        ...mandatory("Bank name is required"),
      }),
      field(
        "textarea",
        "no-account-reason",
        "Reason for not having a BB bank account",
        {
          behaviours: [showIf("has-bank-account", "notEqual", "confirmed")],
          ...mandatory("Please provide a reason"),
        },
      ),
      field("radio", "fund-source", "Source of Funds", {
        options: [
          { label: "Employment Income", value: "employment" },
          { label: "Savings", value: "savings" },
          { label: "Other", value: "other" },
        ],
        validations: optional,
      }),
      field("text", "fund-source-other", "Please specify other source", {
        behaviours: [showIf("fund-source", "equal", "other")],
        ...mandatory("Please specify the source of funds"),
      }),
    ]),
  );
  const pageIndex = (id: string) =>
    master.pages.findIndex((page) => page.id === id);
  const queryField = (label: RegExp) => screen.queryByLabelText(label);

  describe("Step 1: national-id conditional", () => {
    const personal = () => (
      <Page formMeta={master} pageIndex={pageIndex(PERSONAL)} />
    );
    const NATIONALITY = `${PERSONAL}_nationality`;

    it("national-id is hidden when nationality is not Barbados", () => {
      render(personal());
      answer(NATIONALITY, "uk");
      expect(queryField(/National ID Number/)).not.toBeInTheDocument();
    });

    it("national-id appears when nationality = Barbados", () => {
      render(personal());
      answer(NATIONALITY, "bb");
      expect(queryField(/National ID Number/)).toBeInTheDocument();
    });

    it("national-id hides again when nationality changed away from Barbados", () => {
      render(personal());
      answer(NATIONALITY, "bb");
      expect(queryField(/National ID Number/)).toBeInTheDocument();
      answer(NATIONALITY, "uk");
      expect(queryField(/National ID Number/)).not.toBeInTheDocument();
    });

    it("national-id is validated only when visible", async () => {
      render(personal());
      answer(NATIONALITY, "uk");
      await proceed();
      await waitFor(() =>
        expect(completeAndContinue).toHaveBeenCalledWith(PERSONAL),
      );
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();

      // Shown, it is judged.
      completeAndContinue.mockClear();
      answer(NATIONALITY, "bb");
      await proceed();
      const summary = await screen.findByRole("alert");
      expect(
        within(summary).getByRole("link", {
          name: "National ID is required for BB nationals",
        }),
      ).toBeInTheDocument();
      expect(completeAndContinue).not.toHaveBeenCalled();
    });
  });

  describe("Step 3: has-previous-address conditional", () => {
    const address = () => (
      <Page formMeta={master} pageIndex={pageIndex(ADDRESS)} />
    );
    const tick = () =>
      userEvent.click(screen.getByRole("checkbox", { name: "I accept" }));

    it("previous-address is hidden by default", () => {
      render(address());
      expect(queryField(/Previous Address/)).not.toBeInTheDocument();
      expect(queryField(/Previous Postcode/)).not.toBeInTheDocument();
    });

    it("previous-address appears when has-previous-address is checked", async () => {
      render(address());
      await tick();
      expect(queryField(/Previous Address/)).toBeInTheDocument();
      expect(queryField(/Previous Postcode/)).toBeInTheDocument();
    });

    it("previous-address hides again when checkbox is unchecked", async () => {
      render(address());
      await tick();
      expect(queryField(/Previous Address/)).toBeInTheDocument();
      await tick();
      expect(queryField(/Previous Address/)).not.toBeInTheDocument();
    });
  });

  describe("Step 3: employment-status conditional (operator: in)", () => {
    const address = () => (
      <Page formMeta={master} pageIndex={pageIndex(ADDRESS)} />
    );
    const STATUS = `${ADDRESS}_employment-status`;
    const gatedLabels = [/employer-name/, /job-title/, /annual-income/];

    it("employer-name / job-title / annual-income hidden for unemployed", () => {
      render(address());
      answer(STATUS, "unemployed");
      for (const label of gatedLabels)
        expect(queryField(label)).not.toBeInTheDocument();
    });

    it("employer-name / job-title / annual-income visible for employed", () => {
      render(address());
      answer(STATUS, "employed");
      for (const label of gatedLabels)
        expect(queryField(label)).toBeInTheDocument();
    });

    it("employer-name / job-title / annual-income visible for self-employed", () => {
      render(address());
      answer(STATUS, "self-employed");
      for (const label of gatedLabels)
        expect(queryField(label)).toBeInTheDocument();
    });

    it("conditional fields hide when switching from employed to retired", () => {
      render(address());
      answer(STATUS, "employed");
      expect(queryField(/employer-name/)).toBeInTheDocument();
      answer(STATUS, "retired");
      expect(queryField(/employer-name/)).not.toBeInTheDocument();
    });

    it("conditional fields do NOT validate when hidden (student status advances)", async () => {
      render(address());
      answer(STATUS, "student");
      await proceed();
      await waitFor(() =>
        expect(completeAndContinue).toHaveBeenCalledWith(ADDRESS),
      );
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
  });

  // v1's cases run on the repeat's second instance (`~1`); the instance is
  // left for #4241, so these run on the first (only) page.
  describe("Step 5: has-bank-account conditional (the repeat's instance is left for #4241)", () => {
    const TICK = `${FINANCE}_has-bank-account`;
    // v1 ticks it by default. The converter writes a v2 default on a choice
    // that the definition validator refuses, so the state starts ticked.
    const finance = () => (
      <Page
        formMeta={master}
        pageIndex={pageIndex(FINANCE)}
        values={{ [TICK]: "confirmed" }}
      />
    );

    it("bank fields visible when has-bank-account is checked (default)", () => {
      render(finance());
      expect(queryField(/Bank Name/)).toBeInTheDocument();
      expect(queryField(/Reason for not having/)).not.toBeInTheDocument();
    });

    it("no-account-reason visible when has-bank-account unchecked", async () => {
      render(finance());
      await userEvent.click(screen.getByRole("checkbox", { name: "I do" }));
      expect(queryField(/Bank Name/)).not.toBeInTheDocument();
      expect(queryField(/Reason for not having/)).toBeInTheDocument();
    });

    it("fields toggle correctly when checkbox is toggled back", async () => {
      render(finance());
      const box = screen.getByRole("checkbox", { name: "I do" });
      await userEvent.click(box);
      expect(queryField(/Reason for not having/)).toBeInTheDocument();
      await userEvent.click(box);
      expect(queryField(/Reason for not having/)).not.toBeInTheDocument();
      expect(queryField(/Bank Name/)).toBeInTheDocument();
      expect(formApi.state.values[TICK]).toBe("confirmed");
    });
  });

  // The reveal is drawn inside the Other option by #4239; its rules are the
  // ones tested here.
  describe("Step 5: fund-source radio conditional reveal (the inset is left for #4239)", () => {
    const finance = () => (
      <Page formMeta={master} pageIndex={pageIndex(FINANCE)} />
    );
    const other = () => queryField(/Please specify other source/);
    const pick = (name: string) =>
      userEvent.click(screen.getByRole("radio", { name }));

    it("fund-source-other hidden when non-other option selected", async () => {
      render(finance());
      await pick("Employment Income");
      expect(other()).not.toBeInTheDocument();
    });

    it("fund-source-other appears when Other selected", async () => {
      render(finance());
      await pick("Other");
      expect(other()).toBeInTheDocument();
      // Left for #4239: v1 asserts it sits in .govbb-radio-item__conditional.
    });

    it("fund-source-other hides when switching back to non-other", async () => {
      render(finance());
      await pick("Other");
      expect(other()).toBeInTheDocument();
      await pick("Savings");
      expect(other()).not.toBeInTheDocument();
    });

    it("fund-source-other validates only when visible", async () => {
      render(finance());
      await pick("Other");
      await proceed();
      const summary = await screen.findByRole("alert");
      expect(
        within(summary).getByRole("link", {
          name: "Please specify the source of funds",
        }),
      ).toHaveAttribute("href", `#${FINANCE}_fund-source-other`);
      expect(completeAndContinue).not.toHaveBeenCalled();
    });
  });

  describe("random-step: stepConditionalOn (operator: exists)", () => {
    it("random-step appears in navigation when telephone provided", () => {
      expect(shownPages(master, {})).not.toContain("random-step");
      expect(
        shownPages(master, { [`${CONTACT}_telephone`]: "07712345678" }),
      ).toEqual([PERSONAL, CONTACT, "random-step", ADDRESS, FINANCE]);
    });
  });
});
