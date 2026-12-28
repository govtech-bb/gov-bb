import * as fs from "node:fs/promises";
import * as path from "node:path";
import { evaluateFormConditions } from "@govtech-bb/form-conditions";
import {
  serviceContractRecipeSchema,
  type ServiceContract,
  type SubmissionValues,
} from "@govtech-bb/form-types";
import { getCatalog, hydrateForm } from "@govtech-bb/form-builder";
import { validateField } from "@govtech-bb/form-validation";

// The rules the Block Transformation Unit gave at the 12 December co-design
// session (#4309): ranked choices that each name an institution, and age
// guidance that never blocks anyone.
const RECIPE_PATH = path.resolve(
  __dirname,
  "recipes/project-dawn-application.json",
);

const AGE_NOTICES = ["age-under-16-notice", "age-over-35-notice"];

async function contract(): Promise<ServiceContract> {
  const raw = JSON.parse(await fs.readFile(RECIPE_PATH, "utf8"));
  const recipe = serviceContractRecipeSchema.parse(raw);
  return hydrateForm(recipe, getCatalog()) as unknown as ServiceContract;
}

async function visible(stepId: string, values: object) {
  const c = await contract();
  const result = evaluateFormConditions(c, values as SubmissionValues);
  return {
    hiddenStepIds: result.hiddenStepIds,
    visibleValues: result.visibleValues,
    fieldIds: [...(result.activeFieldsByInstance.get(stepId)?.[0] ?? [])],
  };
}

async function field(stepId: string, fieldId: string) {
  const c = await contract();
  const found = c.steps
    .find((s) => s.stepId === stepId)
    ?.elements.find((e) => e.fieldId === fieldId);
  if (!found) throw new Error(`${stepId}.${fieldId} is missing`);
  return found;
}

/** A date of birth that gives `age` today, a week past the birthday. */
function isoYearsAgo(age: number): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() - age);
  d.setDate(d.getDate() - 7);
  return d.toISOString().slice(0, 10);
}

describe("project-dawn-application age guidance", () => {
  it.each([
    [15, ["age-under-16-notice"]],
    [16, []],
    [35, []],
    [36, ["age-over-35-notice"]],
  ])("at %i shows %j and accepts the date", async (age, expected) => {
    const dob = isoYearsAgo(age);
    const { fieldIds } = await visible("applicant-details", {
      "applicant-details": { "date-of-birth": dob },
    });
    expect(fieldIds.filter((id) => AGE_NOTICES.includes(id))).toEqual(expected);
    expect(
      validateField(await field("applicant-details", "date-of-birth"), dob, {}),
    ).toEqual([]);
  });
});

describe("project-dawn-application course choices", () => {
  const courseFields = (n: string, ids: string[]) =>
    ids.filter((id) => id.startsWith(`${n}-choice-`) && id.endsWith("-course"));

  it.each(["first", "second", "third"])(
    "shows only the chosen institution's courses for the %s choice",
    async (n) => {
      const { fieldIds } = await visible(`${n}-choice`, {
        "second-choice": { "second-choice-institution": "sjpi" },
        [`${n}-choice`]: { [`${n}-choice-institution`]: "bvtb" },
      });
      expect(courseFields(n, fieldIds)).toEqual([`${n}-choice-bvtb-course`]);
    },
  );

  it("requires the first choice only", async () => {
    const error = async (n: string) =>
      validateField(
        await field(`${n}-choice`, `${n}-choice-institution`),
        "",
        {},
      );
    expect(await error("first")).toHaveLength(1);
    expect(await error("second")).toEqual([]);
    expect(await error("third")).toEqual([]);
  });

  it.each(["first", "second", "third"])(
    "requires a course from the chosen institution for the %s choice",
    async (n) => {
      for (const institution of ["bcc", "bvtb", "sjpi"]) {
        const id = `${n}-choice-${institution}-course`;
        const errors = validateField(await field(`${n}-choice`, id), "", {});
        expect(errors, id).toHaveLength(1);
      }
    },
  );

  it("asks for a third choice only after a second", async () => {
    const without = await visible("third-choice", { "second-choice": {} });
    expect(without.hiddenStepIds.has("third-choice")).toBe(true);
    const withSecond = await visible("third-choice", {
      "second-choice": { "second-choice-institution": "bcc" },
    });
    expect(withSecond.hiddenStepIds.has("third-choice")).toBe(false);
  });

  it("offers the same institutions and courses for every choice", async () => {
    for (const id of [
      "institution",
      "bcc-course",
      "bvtb-course",
      "sjpi-course",
    ]) {
      const options = async (n: string) => {
        const f = await field(`${n}-choice`, `${n}-choice-${id}`);
        return "options" in f ? f.options : undefined;
      };
      const first = await options("first");
      expect(first?.length).toBeGreaterThan(0);
      expect(await options("second")).toEqual(first);
      expect(await options("third")).toEqual(first);
    }
  });

  it("states the enrolment rule before the first choice", async () => {
    const c = await contract();
    const at = (id: string) =>
      c.steps.findIndex((s) => s.elements.some((e) => e.fieldId === id));
    expect(at("enrolment-rule")).toBeGreaterThanOrEqual(0);
    expect(at("enrolment-rule")).toBeLessThan(at("first-choice-institution"));
  });
});
