import * as fs from "node:fs/promises";
import * as path from "node:path";
import { evaluateFormConditions } from "@govtech-bb/form-conditions";
import {
  serviceContractRecipeSchema,
  type Primitive,
  type ServiceContract,
} from "@govtech-bb/form-types";
import { validateField } from "@govtech-bb/form-validation";
import { getCatalog, hydrateForm } from "@govtech-bb/form-builder";

// The form follows the local prototype, plus the changes agreed with the DOYA
// Employability Unit on 15 December (#4304). Hidden answers are never cleared,
// so each gate below depends on the same condition that shows its question: a
// stale "No" must not block an applicant who no longer sees it.
const RECIPE_PATH = path.resolve(
  __dirname,
  "recipes/pathways-employability-programme-application-2026.json",
);

async function contract(): Promise<ServiceContract> {
  const raw = JSON.parse(await fs.readFile(RECIPE_PATH, "utf8"));
  const recipe = serviceContractRecipeSchema.parse(raw);
  return hydrateForm(recipe, getCatalog()) as unknown as ServiceContract;
}

function field(c: ServiceContract, stepId: string, fieldId: string) {
  const found = c.steps
    .find((s) => s.stepId === stepId)
    ?.elements?.find((e) => e.fieldId === fieldId);
  if (!found) throw new Error(`${stepId}.${fieldId} is missing`);
  return found as unknown as Primitive;
}

function activeFields(
  c: ServiceContract,
  stepId: string,
  values: Record<string, unknown>,
): Set<string> | undefined {
  return evaluateFormConditions(c, {
    [stepId]: values,
  }).activeFieldsByInstance.get(stepId)?.[0];
}

function activeSteps(
  c: ServiceContract,
  values: Record<string, Record<string, unknown>>,
): Set<string> {
  return evaluateFormConditions(c, values).activeStepIds;
}

// Midday in Barbados, so "today" is 15 Dec 2026 whatever the runner's zone.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-15T16:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

it("follows the prototype's step order", async () => {
  const c = await contract();
  expect(c.steps.map((s) => s.stepId)).toEqual([
    "demographic-information",
    "right-to-work",
    "contact-information",
    "current-status",
    "has-qualifications-check",
    "qualifications",
    "has-jobs-check",
    "jobs",
    "job-interests",
    "medical-history",
    "emergency-contact",
    "additional-information",
    "publicity-consent",
    "declaration",
    "submission-confirmation",
  ]);
});

it("no longer asks whether to continue applying", async () => {
  const c = await contract();
  const fieldIds = c.steps
    .flatMap((s) => s.elements ?? [])
    .map((e) => e.fieldId);
  expect(fieldIds).not.toContain("continue-applying");
});

it("asks how they heard about Pathways, with details for Other", async () => {
  const c = await contract();
  const heard = field(c, "additional-information", "heard-about-pathways");
  expect(validateField(heard, "", {})).toEqual([
    "How you heard about Pathways is required",
  ]);
  const asks = (answer: string) =>
    activeFields(c, "additional-information", {
      "heard-about-pathways": answer,
    })?.has("heard-about-pathways-other");
  expect(asks("other")).toBe(true);
  expect(asks("friend")).toBe(false);
});

describe("age", () => {
  const TOO_YOUNG =
    "You are too young to apply for the Pathways Employability Programme. Check the date of birth is correct.";
  const TOO_OLD =
    "Your age means you cannot apply for the Pathways Employability Programme, which is for people aged 18 to 24. Check the date of birth is correct.";

  it("asks for the date of birth only", async () => {
    const c = await contract();
    const fieldIds = c.steps
      .flatMap((s) => s.elements ?? [])
      .map((e) => e.fieldId);
    expect(fieldIds).not.toContain("applicant-age");
  });

  it.each([
    [
      "turns 17 tomorrow",
      { day: "16", month: "12", year: "2009" },
      [TOO_YOUNG],
    ],
    ["turns 17 today", { day: "15", month: "12", year: "2009" }, []],
    ["turns 31 tomorrow", { day: "16", month: "12", year: "1995" }, []],
    ["turns 31 today", { day: "15", month: "12", year: "1995" }, [TOO_OLD]],
  ])("checks the age of someone who %s", async (_, dob, expected) => {
    const c = await contract();
    const errors = validateField(
      field(c, "demographic-information", "applicant-dob"),
      dob,
      {},
    );
    expect(errors).toEqual(expected);
  });

  it.each([
    ["24", "2002-12-14", false],
    ["25", "2001-12-15", true],
    ["30", "1996-12-15", true],
    ["31", "1995-12-15", false],
  ])("at %s, shows the eligibility note: %s", async (_, dob, shown) => {
    const c = await contract();
    const active = activeFields(c, "demographic-information", {
      "applicant-dob": dob,
    });
    expect(active?.has("age-eligibility-notice")).toBe(shown);
  });

  it.each([
    ["16", "2010-12-15", false],
    ["17", "2009-12-15", true],
    ["17, turning 18 tomorrow", "2008-12-16", true],
    ["18", "2008-12-15", false],
  ])(
    "at %s, says they must be 18 for the job attachment: %s",
    async (_, dob, shown) => {
      const c = await contract();
      const active = activeFields(c, "demographic-information", {
        "applicant-dob": dob,
      });
      expect(active?.has("under-18-notice")).toBe(shown);
    },
  );
});

it.each([
  ["20", ["Enter the year awarded as 4 digits, like 2020"]],
  ["1985", ["Year awarded must be 1990 or later"]],
  ["2018", []],
])("checks a qualification year of %s", async (year, expected) => {
  const c = await contract();
  expect(validateField(field(c, "qualifications", "year"), year, {})).toEqual(
    expected,
  );
});

describe("nationality", () => {
  it("offers the original form's six groups", async () => {
    const c = await contract();
    const nationality = field(
      c,
      "demographic-information",
      "applicant-nationality",
    ) as unknown as { options: { value: string }[] };
    expect(nationality.options.map((o) => o.value)).toEqual([
      "barbadian",
      "caricom-national",
      "european-national",
      "us-national",
      "british-citizen",
      "other",
    ]);
  });

  it("asks for the nationality only when Other is chosen", async () => {
    const c = await contract();
    const asks = (answer: string) =>
      activeFields(c, "demographic-information", {
        "applicant-nationality": answer,
      })?.has("applicant-nationality-other");
    expect(asks("other")).toBe(true);
    expect(asks("barbadian")).toBe(false);
  });
});

describe("the right to work in Barbados", () => {
  it("is asked only of applicants who are not Barbadian", async () => {
    const c = await contract();
    const asked = (nationality: string) =>
      activeSteps(c, {
        "demographic-information": { "applicant-nationality": nationality },
      }).has("right-to-work");
    expect(asked("caricom-national")).toBe(true);
    expect(asked("barbadian")).toBe(false);
  });

  it("blocks a 'No' and accepts a 'Yes'", async () => {
    const c = await contract();
    const question = field(c, "right-to-work", "eligible-to-work-in-barbados");
    expect(validateField(question, "no", {})).toEqual([
      "You must have the right to work in Barbados to apply for this programme",
    ]);
    expect(validateField(question, "yes", {})).toEqual([]);
  });

  it("warns only after a 'No'", async () => {
    const c = await contract();
    const warned = (answer: string) =>
      evaluateFormConditions(c, {
        "demographic-information": {
          "applicant-nationality": "caricom-national",
        },
        "right-to-work": { "eligible-to-work-in-barbados": answer },
      })
        .activeFieldsByInstance.get("right-to-work")?.[0]
        ?.has("not-eligible-to-work-notice");
    expect(warned("no")).toBe(true);
    expect(warned("yes")).toBe(false);
  });
});

describe("National ID number or passport", () => {
  it("asks for a passport number only when the applicant chooses it", async () => {
    const c = await contract();
    expect(
      activeFields(c, "demographic-information", {
        "passport-toggle": true,
      })?.has("applicant-passport-number"),
    ).toBe(true);
    expect(
      activeFields(c, "demographic-information", {})?.has(
        "applicant-passport-number",
      ),
    ).toBe(false);
  });
});

it("lets religion, TAMIS and NIS be left blank", async () => {
  const c = await contract();
  for (const fieldId of [
    "applicant-religion",
    "applicant-tamis-number",
    "applicant-nis-number",
  ]) {
    expect(
      validateField(field(c, "demographic-information", fieldId), "", {}),
      fieldId,
    ).toEqual([]);
  }
});

describe.each([
  [
    "current-status",
    "applicant-current-status",
    "current-status-other",
    "What you are doing at the moment is required",
  ],
  [
    "medical-history",
    "medical-conditions",
    "medical-other",
    "Select any medical conditions you have, or select None of these",
  ],
])("the %s list", (stepId, listId, otherId, error) => {
  it("is one required checkbox question", async () => {
    const c = await contract();
    const step = c.steps.find((s) => s.stepId === stepId);
    expect(
      step?.elements?.filter((e) => e.htmlType === "checkbox"),
    ).toHaveLength(1);
    expect(validateField(field(c, stepId, listId), [], {})).toEqual([error]);
  });

  it("asks for details only when Other is ticked", async () => {
    const c = await contract();
    const asks = (ticked: string[]) =>
      activeFields(c, stepId, { [listId]: ticked })?.has(otherId);
    expect(asks(["other"])).toBe(true);
    expect(asks([])).toBe(false);
  });
});

it("does not accept 'None of these' with a medical condition", async () => {
  const c = await contract();
  const conditions = field(c, "medical-history", "medical-conditions");
  expect(validateField(conditions, ["none", "asthma"], {})).toEqual([
    "Select 'None of these', or select your medical conditions, not both",
  ]);
  expect(validateField(conditions, ["none"], {})).toEqual([]);
});

it.each([
  ["has-qualifications-check", "has-qualifications", "qualifications"],
  ["has-jobs-check", "has-jobs", "jobs"],
])(
  "asks for each %s entry only after a 'Yes'",
  async (stepId, fieldId, listStep) => {
    const c = await contract();
    const asked = (answer: string) =>
      activeSteps(c, { [stepId]: { [fieldId]: answer } }).has(listStep);
    expect(asked("yes")).toBe(true);
    expect(asked("no")).toBe(false);
  },
);

it("asks for the emergency contact's address only when it differs", async () => {
  const c = await contract();
  const asked = (same: string) =>
    activeFields(c, "emergency-contact", {
      "emergency-same-address": same,
    })?.has("emergency-address");
  expect(asked("no")).toBe(true);
  expect(asked("yes")).toBe(false);
});

it("asks for publicity consent as one yes or no question", async () => {
  const c = await contract();
  const step = c.steps.find((s) => s.stepId === "publicity-consent");
  const questions = step?.elements?.filter((e) => e.htmlType !== "content");
  expect(questions?.map((e) => [e.fieldId, e.htmlType])).toEqual([
    ["publicity-consent", "radio"],
  ]);
});

it("says the publicity answer will not affect the application", async () => {
  const c = await contract();
  const publicity = field(c, "publicity-consent", "publicity-consent");
  expect(publicity.hint).toBe("Your answer will not affect your application.");
  for (const answer of ["yes", "no"]) {
    expect(validateField(publicity, answer, {}), answer).toEqual([]);
  }
});

it("explains the bank question and still accepts a 'No'", async () => {
  const c = await contract();
  const bank = field(c, "current-status", "has-bank-account");
  expect(bank.hint).toBe(
    "Your stipend is paid into a bank or credit union account. If you do not have one now, you will need to get one before you can receive the stipend.",
  );
  expect(validateField(bank, "no", {})).toEqual([]);
});

it("explains what to enter for a grade, including results still pending", async () => {
  const c = await contract();
  const grade = field(c, "qualifications", "grade");
  expect(grade.hint).toBe(
    "For example, grade 2, pass, competent or upper second class honours. If you do not have your results yet, enter 'pending'.",
  );
  expect(validateField(grade, "pending", {})).toEqual([]);
});

it("gives the Employability Unit's contact details and staff on the consent page", async () => {
  const c = await contract();
  const notice = field(
    c,
    "publicity-consent",
    "data-protection-notice",
  ) as unknown as {
    content: string;
  };
  for (const text of [
    "(246) 535-3863",
    "pathways@barbados.gov.bb",
    "Ms Elizabeth Bowen (Programme Coordinator)",
    "Mrs Shemeika Williams",
    "Mr Liam Parris-Bowen",
  ]) {
    expect(notice.content).toContain(text);
  }
});

it("tells applicants what happens next on the confirmation page", async () => {
  const c = await contract();
  const md =
    (
      c.steps.find(
        (s) => s.stepId === "submission-confirmation",
      ) as unknown as {
        markdownContent?: string;
      }
    )?.markdownContent ?? "";
  expect(md.indexOf("## What happens next")).toBeGreaterThan(-1);
  expect(md.indexOf("## What happens next")).toBeLessThan(
    md.indexOf("## If you need help"),
  );
  expect(md).toContain("screening interview");
  expect(md).toContain("If you are accepted, an officer will call you");
});

it("sends the confirmation email with a plain subject to the applicant", async () => {
  const raw = JSON.parse(await fs.readFile(RECIPE_PATH, "utf8")) as {
    processors: { type: string; config: Record<string, unknown> }[];
  };
  const email = raw.processors.find((p) => p.type === "email");
  expect(email?.config.subject).toBe(
    "We have received your Pathways Employability Programme application",
  );
  expect(email?.config.recipientField).toBe(
    "contact-information.applicant-email",
  );
});

it.each([
  [["unemployed", "working-full-time"], false],
  [["unemployed", "self-employed"], false],
  [["unemployed", "at-school-full-time"], true],
  [["working-full-time", "working-part-time"], true],
])("checks 'Unemployed' is not ticked with work: %j", async (ticked, ok) => {
  const c = await contract();
  const status = field(c, "current-status", "applicant-current-status");
  expect(validateField(status, ticked, {})).toEqual(
    ok
      ? []
      : [
          "Select 'Unemployed', or select 'Working full-time', 'Working part-time' or 'Self-employed', not both",
        ],
  );
});
