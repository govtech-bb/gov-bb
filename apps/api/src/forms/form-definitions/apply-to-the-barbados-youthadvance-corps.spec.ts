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
import { REGISTRY_COMPONENTS } from "@govtech-bb/registry";

// Hidden answers are never cleared from form state, only judged as empty while
// hidden (#3948), so the routes below must hold for any answer left behind.
// validate-recipes and recipe-invariants.spec.ts cannot see conditions, so this
// hydrates the real recipe and evaluates them.
const RECIPE_PATH = path.resolve(
  __dirname,
  "recipes/apply-to-the-barbados-youthadvance-corps.json",
);

async function hydratedContract(): Promise<ServiceContract> {
  const raw = JSON.parse(await fs.readFile(RECIPE_PATH, "utf8"));
  const recipe = serviceContractRecipeSchema.parse(raw);
  // Every ref in this recipe is a builtin, so a miss is a bug in the recipe.
  return hydrateForm(recipe, getCatalog()) as unknown as ServiceContract;
}

function isoYearsAgo(years: number): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() - years);
  d.setDate(d.getDate() - 7);
  return d.toISOString().slice(0, 10);
}

async function activeApplicantFields(
  values: Record<string, string>,
): Promise<Set<string> | undefined> {
  const cond = evaluateFormConditions(await hydratedContract(), {
    "applicant-details": values,
  });
  return cond.activeFieldsByInstance.get("applicant-details")?.[0];
}

// Citizen "No" → residency "Other" → citizen "Yes" left the free-text box
// showing and required, because it only checked the residency answer.
it("asks for other residency status only from non-citizens", async () => {
  const citizen = await activeApplicantFields({
    "barbados-citizen": "yes",
    "residency-status": "other",
  });
  expect(citizen?.has("residency-status-other")).toBe(false);

  const nonCitizen = await activeApplicantFields({
    "barbados-citizen": "no",
    "residency-status": "other",
  });
  expect(nonCitizen?.has("residency-status-other")).toBe(true);
});

it("shows the residency proof note unless permission to study is granted", async () => {
  const noteFor = async (permission: string) =>
    (
      await activeApplicantFields({
        "barbados-citizen": "no",
        "permission-to-study": permission,
      })
    )?.has("residency-proof-note");

  expect(await noteFor("no")).toBe(true);
  expect(await noteFor("application-pending")).toBe(true);
  expect(await noteFor("yes")).toBe(false);
});

it("asks for a parent or guardian only from applicants under 18", async () => {
  const contract = await hydratedContract();
  const activeFor = (age: number) =>
    evaluateFormConditions(contract, {
      "applicant-details": { "applicant-dob": isoYearsAgo(age) },
    }).activeStepIds.has("parent-or-guardian");

  expect(activeFor(16)).toBe(true);
  expect(activeFor(19)).toBe(false);
});

it("skips the emergency contact step when the parent is the emergency contact", async () => {
  const contract = await hydratedContract();
  const activeFor = (answer: string) =>
    evaluateFormConditions(contract, {
      "applicant-details": { "applicant-dob": isoYearsAgo(16) },
      "parent-or-guardian": { "parent-is-emergency-contact": answer },
    }).activeStepIds.has("emergency-contact");

  expect(activeFor("yes")).toBe(false);
  expect(activeFor("no")).toBe(true);
});

// Under 18, tick "also my emergency contact", then correct the date of birth to
// 18 or over: the parent step hides, so its tick can't skip the emergency
// contact and leave the application with neither.
it("asks for an emergency contact once a corrected date of birth hides the parent step", async () => {
  const cond = evaluateFormConditions(await hydratedContract(), {
    "applicant-details": { "applicant-dob": isoYearsAgo(19) },
    "parent-or-guardian": { "parent-is-emergency-contact": "yes" },
  });

  expect(cond.hiddenStepIds.has("parent-or-guardian")).toBe(true);
  expect(cond.activeStepIds.has("emergency-contact")).toBe(true);
});

// Officers call the parent first when the applicant is under 18 (#4525). Each
// question is answered "WhatsApp only" to show that an answer left behind when
// the date of birth is corrected brings neither its question nor its notice.
it.each([
  [17, ["parent-telephone-can-call", "parent-telephone-can-call-notice"]],
  [18, ["telephone-can-call", "telephone-can-call-notice"]],
])(
  "asks at age %i whether we can call the main contact only",
  async (age, expected) => {
    const { activeFieldsByInstance } = evaluateFormConditions(
      await hydratedContract(),
      {
        "applicant-details": { "applicant-dob": isoYearsAgo(age) },
        "your-address-and-contact-details": {
          "telephone-can-call": "whatsapp-only",
        },
        "parent-or-guardian": { "parent-telephone-can-call": "whatsapp-only" },
      },
    );
    const shown = [...activeFieldsByInstance.values()]
      .flatMap(([fields]) => [...(fields ?? [])])
      .filter((id) => id.includes("can-call"));
    expect(shown).toEqual(expected);
  },
);

it.each([
  [17, "yes"],
  [17, undefined],
  [18, "yes"],
  [18, undefined],
])("shows no notice at age %i when the answer is %s", async (age, answer) => {
  const { activeFieldsByInstance } = evaluateFormConditions(
    await hydratedContract(),
    {
      "applicant-details": { "applicant-dob": isoYearsAgo(age) },
      "your-address-and-contact-details": { "telephone-can-call": answer },
      "parent-or-guardian": { "parent-telephone-can-call": answer },
    },
  );
  const shown = [...activeFieldsByInstance.values()]
    .flatMap(([fields]) => [...(fields ?? [])])
    .filter((id) => id.includes("can-call"));
  expect(shown).toEqual([
    age < 18 ? "parent-telephone-can-call" : "telephone-can-call",
  ]);
});

// The school dropdowns take their lists from the registry and add "Other" with
// `includeOther`, so a school added to the registry reaches this form too
// (#3949). A copied list would stop getting those changes.
const SCHOOL_REFS = {
  "primary-school": "components/primary-school",
  "secondary-school": "components/secondary-school",
} as const;

it("does not copy the school lists into the recipe", async () => {
  const raw = JSON.parse(await fs.readFile(RECIPE_PATH, "utf8")) as {
    steps: {
      elements: { ref: string; overrides?: Record<string, unknown> }[];
    }[];
  };
  const schools = raw.steps
    .flatMap((step) => step.elements)
    .filter((el) => Object.values(SCHOOL_REFS).some((ref) => ref === el.ref));

  expect(schools).toHaveLength(2);
  for (const school of schools) {
    expect(school.overrides).not.toHaveProperty("options");
    expect(school.overrides?.includeOther).toBe(true);
  }
});

it("offers every registry school, with Other last", async () => {
  const fields = (await hydratedContract()).steps.flatMap(
    (step) => step.elements,
  );

  for (const [fieldId, ref] of Object.entries(SCHOOL_REFS)) {
    const served = fields.find((field) => field.fieldId === fieldId);
    const registry = REGISTRY_COMPONENTS[ref] as { options: unknown[] };
    expect(served && "options" in served && served.options).toEqual([
      ...registry.options,
      { label: "Other", value: "other" },
    ]);
  }
});

it("asks for the school's name only when Other is chosen", async () => {
  const contract = await hydratedContract();
  const active = (values: Record<string, string>) =>
    evaluateFormConditions(contract, {
      "your-education": values,
    }).activeFieldsByInstance.get("your-education")?.[0];

  const other = active({
    "primary-school": "other",
    "secondary-school": "other",
  });
  expect(other?.has("other-primary-school")).toBe(true);
  expect(other?.has("other-secondary-school")).toBe(true);

  const listed = active({
    "primary-school": "a-dacosta-edwards",
    "secondary-school": "alexandra-school",
  });
  expect(listed?.has("other-primary-school")).toBe(false);
  expect(listed?.has("other-secondary-school")).toBe(false);
});

describe.each([
  [
    "primary-school-start-year",
    "Enter the year you started primary school in full, for example 2015",
    "Year you started primary school must be 1990 or later",
  ],
  [
    "primary-school-end-year",
    "Enter the year you left primary school in full, for example 2015",
    "Year you left primary school must be 1990 or later",
  ],
  [
    "secondary-school-start-year",
    "Enter the year you started secondary school in full, for example 2015",
    "Year you started secondary school must be 1990 or later",
  ],
  [
    "secondary-school-end-year",
    "Enter the year you left secondary school in full, for example 2015",
    "Year you left secondary school must be 1990 or later",
  ],
  [
    "year",
    "Enter the year of the qualification in full, for example 2015",
    "Year of the qualification must be 1990 or later",
  ],
])("the %s field", (fieldId, inFull, tooEarly) => {
  it.each([
    ["85", [inFull]],
    ["1985", [tooEarly]],
    ["1990", []],
  ])("checks a year of %s", async (year, expected) => {
    const field = (await hydratedContract()).steps
      .flatMap((step) => step.elements)
      .find((element) => element.fieldId === fieldId);
    expect(validateField(field as unknown as Primitive, year, {})).toEqual(
      expected,
    );
  });
});
