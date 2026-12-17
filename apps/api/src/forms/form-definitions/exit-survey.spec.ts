import * as fs from "node:fs";
import * as path from "node:path";
import { serviceContractRecipeSchema } from "@govtech-bb/form-types";
import { getCatalog, hydrateForm } from "@govtech-bb/form-builder";

// The exit survey is asked after tools as well as forms (#4013), so nothing a
// citizen sees may call what they used a "form" or an "application" (#4021).
// Its ids and answer values are what the satisfaction counts read
// (mission6.service.ts) and what old answers are stored under, so a wording
// change must never touch them.
const raw = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "recipes/exit-survey.json"), "utf8"),
);
const recipe = serviceContractRecipeSchema.parse(raw);
const hydrated = hydrateForm(recipe, getCatalog());

// Keys whose text a citizen can see, after registry defaults are merged in.
const VISIBLE = new Set([
  "title",
  "description",
  "label",
  "hint",
  "error",
  "markdownContent",
]);

/** Every visible string under `node`, with the path it was found at. */
function visibleText(node: unknown, at = ""): [string, string][] {
  if (Array.isArray(node)) {
    return node.flatMap((child, i) => visibleText(child, `${at}[${i}]`));
  }
  if (node && typeof node === "object") {
    return Object.entries(node).flatMap(([key, value]) =>
      typeof value === "string"
        ? VISIBLE.has(key)
          ? [[`${at}.${key}`, value] as [string, string]]
          : []
        : visibleText(value, `${at}.${key}`),
    );
  }
  return [];
}

describe("exit survey", () => {
  it("never says form or application to a citizen", () => {
    const text = [
      ...visibleText({ title: recipe.title, description: recipe.description }),
      ...visibleText(hydrated.steps, "steps"),
    ];

    expect(text.length).toBeGreaterThan(0);
    expect(
      text.filter(([, value]) => /\b(forms?|applications?)\b/i.test(value)),
    ).toEqual([]);
  });

  it("keeps the step ids, field ids and answer values the counts read", () => {
    // The effective ids, after registry defaults: what a submission is stored
    // under, so what the counts read.
    const shape = hydrated.steps.map((step) => ({
      stepId: step.stepId,
      fields: (step.elements ?? []).map((field) => [
        field.fieldId,
        field.options?.map((option) => option.value),
      ]),
    }));

    expect(shape).toEqual([
      {
        stepId: "difficulty-rating",
        fields: [
          ["referring-service", undefined],
          [
            "difficulty-rating",
            ["very-easy", "easy", "neither", "difficult", "very-difficult"],
          ],
        ],
      },
      {
        stepId: "clarity-rating",
        fields: [
          [
            "clarity-rating",
            ["very-clear", "clear", "neither", "unclear", "very-unclear"],
          ],
        ],
      },
      {
        stepId: "technical-problems",
        fields: [
          ["technical-problems", ["yes", "no"]],
          ["technical-problems-description", undefined],
        ],
      },
      {
        stepId: "areas-for-improvement",
        fields: [["areas-for-improvement", undefined]],
      },
      { stepId: "submission-confirmation", fields: [] },
    ]);
  });
});
