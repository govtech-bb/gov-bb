import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Test, TestingModule } from "@nestjs/testing";
import { evaluateFormConditions } from "@govtech-bb/form-conditions";
import {
  classifyRecipientField,
  serviceContractRecipeSchema,
  type ServiceContract,
  type SubmissionValues,
} from "@govtech-bb/form-types";
import { getCatalog, hydrateForm } from "@govtech-bb/form-builder";
import { ExpressionsModule } from "@/expressions/expressions.module";
import { ExpressionsService } from "@/expressions/expressions.service";

// The applicant email's recipientField is JSON Logic that picks the guardian,
// parent or applicant email path, and the smoke spec drops email processors.
// This resolves it on the real recipe for each route so a broken path fails CI.
const RECIPE_PATH = path.resolve(
  __dirname,
  "recipes/cultural-training-registration-2026-2027.json",
);

const GUARDIAN = "guardian-contact-details.guardian-email";
const PARENT = "parent-contact-details.parent-email";
const APPLICANT = "applicant-contact-details.applicant-email";

async function contract(): Promise<ServiceContract> {
  const raw = JSON.parse(await fs.readFile(RECIPE_PATH, "utf8"));
  const recipe = serviceContractRecipeSchema.parse(raw);
  return hydrateForm(recipe, getCatalog()) as unknown as ServiceContract;
}

function isoYearsAgo(years: number): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() - years);
  d.setDate(d.getDate() - 7);
  return d.toISOString().slice(0, 10);
}

function answers(
  who: "myself" | "someone-else",
  age: number,
  extra: Record<string, Record<string, string>> = {},
): SubmissionValues {
  return {
    "who-are-you-registering": { "who-are-you-registering": who },
    "applicant-details": { "date-of-birth": isoYearsAgo(age) },
    "applicant-contact-details": { "applicant-email": "applicant@example.com" },
    ...extra,
  } as unknown as SubmissionValues;
}

const guardianEmail = {
  "guardian-contact-details": { "guardian-email": "guardian@example.com" },
};
const parentEmail = {
  "parent-contact-details": { "parent-email": "parent@example.com" },
};

describe("cultural-training-registration-2026-2027 applicant email recipient", () => {
  let module: TestingModule;
  let expressions: ExpressionsService;

  beforeEach(async () => {
    module = await Test.createTestingModule({
      imports: [ExpressionsModule],
    }).compile();
    expressions = module.get(ExpressionsService);
  });

  afterEach(async () => {
    if (module) await module.close();
  });

  async function applicantRecipient(values: SubmissionValues) {
    const c = await contract();
    const { visibleValues } = evaluateFormConditions(c, values);
    const resolved = expressions.resolveProcessors(c.processors ?? [], {
      values: visibleValues,
    });
    const email = resolved.find(
      (p) => p.type === "email" && p.config.label === "Applicant Email",
    );
    if (email?.type !== "email") throw new Error("Applicant Email is missing");
    return email.config.recipientField;
  }

  it.each([
    [
      "a parent registering a 12-year-old",
      answers("someone-else", 12, guardianEmail),
      GUARDIAN,
    ],
    [
      "a 17-year-old registering themselves",
      answers("myself", 17, parentEmail),
      PARENT,
    ],
    ["a 20-year-old registering themselves", answers("myself", 20), APPLICANT],
    // Switched from "someone-else" to "myself": the stale guardian email is
    // hidden, so it must not win.
    [
      "a 20-year-old who left a stale guardian email",
      answers("myself", 20, guardianEmail),
      APPLICANT,
    ],
    [
      "a 17-year-old who left a stale guardian email",
      answers("myself", 17, { ...guardianEmail, ...parentEmail }),
      PARENT,
    ],
  ])("sends to the right person for %s", async (_, values, expected) => {
    const recipient = await applicantRecipient(values);
    expect(recipient).toBe(expected);
    expect(classifyRecipientField(recipient)).toBe("submitted");
  });
});
