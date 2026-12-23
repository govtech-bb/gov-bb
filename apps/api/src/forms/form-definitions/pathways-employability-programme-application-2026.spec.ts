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

// A new per-form spec, which ADR 0144 rule 4 would not normally add. It exists
// because #4304's acceptance criteria ask for it and nothing else checks these
// conditional rules yet. It checks only the conditional rules and the error
// messages, and should go once an independent check replaces it.
//
// Hidden answers are never cleared, so each gate below depends on the same
// condition that shows its question: a stale "No" must not block an applicant
// who no longer sees it.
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

it.each([
  ["qualifications", "subject", "Qualification subject or name is required"],
  [
    "current-status",
    "current-status-other",
    "Description of what you are doing at the moment is required",
  ],
  [
    "additional-information",
    "heard-about-pathways-other",
    "Description of how you heard about Pathways is required",
  ],
])(
  "says what is missing when %s.%s is blank",
  async (stepId, fieldId, error) => {
    const c = await contract();
    expect(validateField(field(c, stepId, fieldId), "", {})).toEqual([error]);
  },
);

describe("age", () => {
  const TOO_YOUNG =
    "You are too young to apply for the Pathways Employability Programme. Check the date of birth is correct.";
  const TOO_OLD =
    "Your age means you cannot apply for the Pathways Employability Programme, which is for people aged 18 to 24. Check the date of birth is correct.";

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
  // maxYear uses the current year, so the future year is computed.
  [
    String(new Date().getUTCFullYear() + 1),
    ["Year awarded cannot be in the future"],
  ],
])("checks a qualification year of %s", async (year, expected) => {
  const c = await contract();
  expect(validateField(field(c, "qualifications", "year"), year, {})).toEqual(
    expected,
  );
});

describe("nationality", () => {
  it("asks for the country of birth only when Other is chosen", async () => {
    const c = await contract();
    const asks = (answer: string) =>
      activeFields(c, "birth-and-nationality", {
        "country-of-birth": answer,
      })?.has("country-of-birth-other");
    expect(asks("other")).toBe(true);
    expect(asks("jamaica")).toBe(false);
  });

  it("asks for the nationality only when Other is chosen", async () => {
    const c = await contract();
    const asks = (answer: string) =>
      activeFields(c, "birth-and-nationality", {
        "applicant-nationality": answer,
      })?.has("applicant-nationality-other");
    expect(asks("other")).toBe(true);
    expect(asks("barbadian")).toBe(false);
  });
});

it("asks the applicant to describe their gender only when Other is chosen", async () => {
  const c = await contract();
  const asks = (answer: string) =>
    activeFields(c, "demographic-information", {
      "applicant-gender": answer,
    })?.has("applicant-gender-other");
  expect(asks("other")).toBe(true);
  expect(asks("female")).toBe(false);
});

describe("the right to work in Barbados", () => {
  it("is asked only of applicants who are not Barbadian", async () => {
    const c = await contract();
    const asked = (nationality: string) =>
      activeSteps(c, {
        "birth-and-nationality": { "applicant-nationality": nationality },
      }).has("right-to-work");
    expect(asked("caricom-national")).toBe(true);
    expect(asked("barbadian")).toBe(false);
    expect(activeSteps(c, {}).has("right-to-work")).toBe(false);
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
        "birth-and-nationality": {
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
  it("points to the passport option when the ID number is missing", async () => {
    const c = await contract();
    expect(
      validateField(
        field(c, "identity-numbers", "national-registration-number"),
        "",
        {},
      ),
    ).toEqual([
      "Barbados National Identification (ID) number is required. If you do not have one, select 'Use passport number instead'",
    ]);
  });

  it("asks for a passport number only when the applicant chooses it", async () => {
    const c = await contract();
    expect(
      activeFields(c, "identity-numbers", {
        "passport-toggle": true,
      })?.has("applicant-passport-number"),
    ).toBe(true);
    expect(
      activeFields(c, "identity-numbers", {
        "passport-toggle": false,
      })?.has("applicant-passport-number"),
    ).toBe(false);
  });

  it("stops requiring the ID number when the applicant uses a passport", async () => {
    const c = await contract();
    const optional = (toggle: boolean) =>
      evaluateFormConditions(c, {
        "identity-numbers": { "passport-toggle": toggle },
      })
        .optionalFieldsByInstance.get("identity-numbers")?.[0]
        ?.has("national-registration-number") ?? false;
    expect(optional(true)).toBe(true);
    expect(optional(false)).toBe(false);
  });
});

it("lets religion, TAMIS and NIS be left blank", async () => {
  const c = await contract();
  for (const [stepId, fieldId] of [
    ["demographic-information", "applicant-religion"],
    ["identity-numbers", "applicant-tamis-number"],
    ["identity-numbers", "applicant-nis-number"],
  ]) {
    expect(validateField(field(c, stepId, fieldId), "", {}), fieldId).toEqual(
      [],
    );
  }
});

describe.each([
  [
    "current-status",
    "applicant-current-status",
    "current-status-other",
    "What you are doing at the moment is required",
    "unemployed",
  ],
  [
    "medical-history",
    "medical-conditions",
    "medical-other",
    "Select any medical conditions you have, or select None of these",
    "asthma",
  ],
])("the %s list", (stepId, listId, otherId, error, notOther) => {
  it("asks for at least one answer", async () => {
    const c = await contract();
    expect(validateField(field(c, stepId, listId), [], {})).toEqual([error]);
  });

  it("asks for details only when Other is ticked", async () => {
    const c = await contract();
    const asks = (ticked: string[]) =>
      activeFields(c, stepId, { [listId]: ticked })?.has(otherId);
    expect(asks(["other"])).toBe(true);
    expect(asks([notOther])).toBe(false);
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

it.each(["emergency-address", "emergency-address-line-2", "emergency-parish"])(
  "asks for the emergency contact's %s only when the address differs",
  async (fieldId) => {
    const c = await contract();
    const asked = (same: string) =>
      activeFields(c, "emergency-contact", {
        "emergency-same-address": same,
      })?.has(fieldId);
    expect(asked("no")).toBe(true);
    expect(asked("yes")).toBe(false);
  },
);

it.each([
  [["unemployed", "working-full-time"], false],
  [["unemployed", "self-employed"], false],
  [["unemployed", "at-school-full-time"], true],
  [["unemployed", "vocational-training"], true],
  [["working-full-time", "vocational-training"], true],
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
