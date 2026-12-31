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

// The youth forms that always ask whether the applicant's number takes calls
// (ADR 0149). BYAC and Cultural Training choose who to ask by age, so their own
// specs check it. validate-recipes checks that a condition names a real option,
// not that it is the right one.
const FORMS = [
  ["jobstart-plus-programme", "contact-details", "contact-telephone"],
  ["sports-training-programme-form-schema", "contact", "contact-telephone"],
  [
    "pathways-employability-programme-application-2026",
    "contact-information",
    "applicant-telephone",
  ],
  [
    "get-hired-programme-application",
    "contact-information",
    "applicant-telephone",
  ],
] as const;

async function hydratedContract(formId: string): Promise<ServiceContract> {
  const file = path.resolve(__dirname, "recipes", `${formId}.json`);
  const recipe = serviceContractRecipeSchema.parse(
    JSON.parse(await fs.readFile(file, "utf8")),
  );
  // Every ref in these recipes is a builtin, so a miss is a bug in the recipe.
  return hydrateForm(recipe, getCatalog()) as unknown as ServiceContract;
}

describe.each(FORMS)("%s", (formId, stepId, telephone) => {
  const question = `${telephone}-can-call`;
  const notice = `${question}-notice`;

  it.each([
    ["whatsapp-only", [question, notice]],
    ["yes", [question]],
    [undefined, [question]],
  ])(
    "accepts %s and shows the notice only for WhatsApp",
    async (answer, expected) => {
      const contract = await hydratedContract(formId);
      const { activeFieldsByInstance } = evaluateFormConditions(contract, {
        [stepId]: { [question]: answer },
      });
      const shown = [...activeFieldsByInstance.values()]
        .flatMap(([fields]) => [...(fields ?? [])])
        .filter((id) => id.includes("can-call"));
      expect(shown).toEqual(expected);

      const field = contract.steps
        .find((step) => step.stepId === stepId)
        ?.elements.find((element) => element.fieldId === question);
      expect(validateField(field as Primitive, answer, {})).toEqual([]);
    },
  );
});
