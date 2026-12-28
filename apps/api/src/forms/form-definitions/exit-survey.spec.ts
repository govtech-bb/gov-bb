import * as fs from "node:fs";
import * as path from "node:path";
import { serviceContractRecipeSchema } from "@govtech-bb/form-types";
import { getCatalog, hydrateForm } from "@govtech-bb/form-builder";
import { SATISFACTION } from "@/monitoring/mission6.service";
import type { FilesService } from "@/files/files.service";
import type { FormDraftsService } from "../form-drafts/form-drafts.service";
import { SubmissionPipelineService } from "../submissions/submission-pipeline.service";
import type { SubmissionValues } from "../submissions/submissions.types";
import type { FormDefinitionsService } from "./form-definitions.service";

// The exit survey is asked after tools as well as forms (#4013), so nothing a
// citizen sees may call what they used a "form" or an "application" (#4021).
// Its ids and answer values are what the satisfaction counts read
// (mission6.service.ts) and what old answers are stored under, so a wording
// change must never touch them.
//
// The first step is still called "difficulty-rating" although it now asks about
// satisfaction (#4459). The counts, the forms app's "Give feedback" link and
// links people already have all look for that step, and the counts read
// referring-service from it. The answer has its own field, satisfaction-rating,
// so it can't be mixed up with the old difficulty answers. Recipes are JSON and
// can't hold a comment, so the reason is kept here.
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
      // "Paper form" is the offline alternative, not what the citizen just used.
      text.filter(([, value]) =>
        /\b((?<!paper )forms?|applications?)\b/i.test(value),
      ),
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
          ["satisfaction-rating", [...SATISFACTION]],
        ],
      },
      {
        stepId: "able-to-complete",
        fields: [["able-to-complete", ["yes", "partly", "no"]]],
      },
      {
        stepId: "alternative-channel",
        fields: [
          [
            "alternative-channel",
            ["government-office", "phone", "paper-form", "would-not-have"],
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

  it("shows each new answer under its own label (#4459)", () => {
    // Swapped labels would turn the reported figures around.
    const answers = Object.fromEntries(
      hydrated.steps
        .flatMap((step) => step.elements ?? [])
        .map((field) => [
          field.fieldId,
          field.options?.map(({ label, value }) => [label, value]),
        ]),
    );

    expect(answers).toMatchObject({
      "satisfaction-rating": [
        ["Very satisfied", "very-satisfied"],
        ["Satisfied", "satisfied"],
        ["Neither satisfied nor dissatisfied", "neither"],
        ["Dissatisfied", "dissatisfied"],
        ["Very dissatisfied", "very-dissatisfied"],
      ],
      "able-to-complete": [
        ["Yes", "yes"],
        ["Partly", "partly"],
        ["No", "no"],
      ],
      "alternative-channel": [
        ["Gone to a government office", "government-office"],
        ["Phoned", "phone"],
        ["Posted or dropped off a paper form", "paper-form"],
        ["Wouldn't have done it", "would-not-have"],
      ],
    });
  });

  describe("when it is sent", () => {
    // The API's own check, on the real survey.
    const pipeline = new SubmissionPipelineService(
      {} as FormDraftsService,
      {
        findByFormId: async () => hydrated,
      } as unknown as FormDefinitionsService,
      {
        verifySubmissionFiles: async () => ({}),
      } as unknown as FilesService,
    );
    const send = (values: SubmissionValues) =>
      pipeline.run({ idempotencyKey: "key", formId: "exit-survey", values });
    const answers = {
      "difficulty-rating": {
        "referring-service": "get-birth-certificate",
        "satisfaction-rating": "satisfied",
      },
      "able-to-complete": { "able-to-complete": "partly" },
      "alternative-channel": { "alternative-channel": "government-office" },
      "technical-problems": { "technical-problems": "no" },
      "areas-for-improvement": { "areas-for-improvement": "" },
    };

    it("accepts a blank last question", async () => {
      await expect(send(answers)).resolves.toBeDefined();
    });

    it.each([
      ["difficulty-rating", "satisfaction-rating"],
      ["able-to-complete", "able-to-complete"],
      ["alternative-channel", "alternative-channel"],
      ["technical-problems", "technical-problems"],
    ] as const)("refuses it without an answer to %s", async (step, field) => {
      await expect(
        send({ ...answers, [step]: { ...answers[step], [field]: "" } }),
      ).rejects.toMatchObject({
        response: { errors: { [step]: { [field]: [expect.any(String)] } } },
      });
    });
  });
});
