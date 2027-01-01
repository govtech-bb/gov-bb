import {
  draftRecipeSchema,
  serviceContractRecipeSchema,
  serviceContractSchema,
  type ServiceContractRecipe,
} from "./service-contract.type";
import { checkStepTitles } from "./step-title-guard";

const conditionalTitle = (title: string) => ({
  targetFieldId: "who",
  operator: "equal" as const,
  value: "me",
  title,
});

const recipeWith = (
  step: Partial<ServiceContractRecipe["steps"][number]>,
): ServiceContractRecipe => ({
  formId: "test-form",
  title: "Test form",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  steps: [
    { stepId: "about-you", title: "About you", elements: [] },
    { stepId: "birth-details", title: "Birth details", elements: [], ...step },
  ],
});

describe("checkStepTitles", () => {
  it("accepts steps with a title, with or without conditional titles", () => {
    expect(
      checkStepTitles(
        recipeWith({ conditionalTitle: [conditionalTitle("Your details")] }),
      ),
    ).toEqual([]);
  });

  it.each(["", "  \n"])("names the step whose title is %j", (title) => {
    expect(checkStepTitles(recipeWith({ title }))).toEqual([
      'step "birth-details" has a blank title',
    ]);
  });

  it.each(["", "  \n"])(
    "names the step and entry whose conditional title is %j",
    (title) => {
      expect(
        checkStepTitles(
          recipeWith({
            conditionalTitle: [
              conditionalTitle("Your details"),
              conditionalTitle(title),
            ],
          }),
        ),
      ).toEqual([
        'step "birth-details" has a blank conditional title (entry 2)',
      ]);
    },
  );

  // ADR 0128: a blank title must not stop a draft, a stored recipe or a served
  // form from loading.
  it.each([
    ["draft", draftRecipeSchema],
    ["recipe", serviceContractRecipeSchema],
    ["served contract", serviceContractSchema],
  ])("leaves the %s schema accepting a blank title", (_name, schema) => {
    const recipe = recipeWith({
      title: "",
      conditionalTitle: [conditionalTitle("")],
    });
    expect(schema.safeParse(recipe).success).toBe(true);
  });
});
