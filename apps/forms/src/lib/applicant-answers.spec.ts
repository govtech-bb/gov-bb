import { describe, expect, it } from "vitest";
import type { FormStep } from "@govtech-bb/form-types";
import { buildApplicantAnswers } from "./applicant-answers";
import { mapStepToLocale } from "./form-builder/field-mapper";
import { evaluateFormView } from "./form-builder/helpers/behavior-helper";

function answers(steps: FormStep[], values: Record<string, unknown>) {
  return buildApplicantAnswers(
    evaluateFormView(steps.map(mapStepToLocale), values),
  );
}

describe("applicant answers for review and print", () => {
  it("keeps the questions' ordering and labels, including when choices were ticked in reverse", () => {
    const sections = answers(
      [
        {
          stepId: "details",
          title: "Your details",
          elements: [
            { fieldId: "dob", label: "Date of birth", htmlType: "date" },
            {
              fieldId: "parish",
              label: "Parish",
              htmlType: "select",
              options: [{ value: "st-john", label: "Saint John" }],
            },
            {
              fieldId: "activities",
              label: "Activities",
              htmlType: "checkbox",
              options: [
                { value: "dance", label: "Dance" },
                { value: "art", label: "Art" },
              ],
            },
          ],
        },
      ],
      {
        details_activities: ["art", "dance"],
        details_parish: "st-john",
        details_dob: { day: "05", month: "06", year: "1994" },
      },
    );
    expect(sections[0].fields).toEqual([
      { fieldId: "dob", label: "Date of birth", value: "June 5th, 1994" },
      { fieldId: "parish", label: "Parish", value: "St John" },
      { fieldId: "activities", label: "Activities", value: "Dance, Art" },
    ]);
  });

  it("keeps the declaration confirmed after review on the printed copy", () => {
    const sections = answers(
      [
        {
          stepId: "declaration",
          title: "Declaration",
          elements: [
            {
              fieldId: "confirm",
              label: "Declaration",
              htmlType: "checkbox",
              options: [{ value: "yes", label: "I confirm my answers" }],
            },
          ],
        },
      ],
      { declaration_confirm: "yes" },
    );
    expect(sections).toMatchObject([
      { stepId: "declaration", fields: [{ value: "I confirm my answers" }] },
    ]);
  });

  it("persists only filenames, never the upload keys or URLs", () => {
    const sections = answers(
      [
        {
          stepId: "files",
          title: "Documents",
          elements: [
            { fieldId: "id", label: "ID scan", htmlType: "file" },
            { fieldId: "extra", label: "Other documents", htmlType: "file" },
          ],
        },
      ],
      {
        files_id: [
          {
            name: "scan.png",
            key: "uploads/abc/scan.png",
            url: "https://example.org/temporary",
          },
        ],
      },
    );
    expect(sections[0].fields).toEqual([
      { fieldId: "id", label: "ID scan", value: "scan.png" },
      { fieldId: "extra", label: "Other documents", value: "No file selected" },
    ]);
  });

  it("keeps shared answers once and hides a skipped or machine-written question", () => {
    const shared = { type: "sharedFields" as const, fieldIds: ["school"] };
    const child = (stepId: string): FormStep => ({
      stepId,
      title: "Child",
      behaviours: [
        { type: "repeatable", min: 1, max: 3, instanceLabel: "Child" },
        shared,
      ],
      elements: [
        { fieldId: "name", label: "First name", htmlType: "text" },
        {
          fieldId: "internal",
          label: "Internal",
          htmlType: "text",
          ui: { hidden: true },
        },
        {
          fieldId: "dob",
          label: "Date of birth",
          htmlType: "date",
          behaviours: [
            {
              type: "fieldConditionalOn",
              targetFieldId: "name",
              operator: "equal",
              value: "Ada",
            },
          ],
        },
      ],
    });
    const sections = answers(
      [
        {
          stepId: "children",
          title: "School",
          elements: [{ fieldId: "school", label: "School", htmlType: "text" }],
        },
        child("children~1"),
        child("children~2"),
        {
          stepId: "hidden",
          title: "Skipped",
          behaviours: [
            {
              type: "stepConditionalOn",
              targetStepId: "children",
              targetFieldId: "school",
              operator: "equal",
              value: "other",
            },
          ],
          elements: [{ fieldId: "name", label: "Name", htmlType: "text" }],
        },
      ],
      {
        children_school: "St Giles",
        "children~1_name": "Ada",
        "children~1_dob": { day: "5", month: "6", year: "2015" },
        "children~2_name": "Blaise",
        "children~2_dob": { day: "2", month: "9", year: "2017" },
        "children~2_internal": "private",
        hidden_name: "old answer",
      },
    );
    expect(sections.map((s) => s.title)).toEqual([
      "School",
      "Child",
      "Child — Child 2",
    ]);
    expect(sections.map((s) => s.fields.map((f) => f.value))).toEqual([
      ["St Giles"],
      ["Ada", "June 5th, 2015"],
      ["Blaise"],
    ]);
  });

  it("uses each ordinary entry's own answer when deciding whether a follow-up is visible", () => {
    const child = (stepId: string): FormStep => ({
      stepId,
      title: "Child",
      elements: [
        { fieldId: "has-allergy", label: "Allergies?", htmlType: "text" },
        {
          fieldId: "allergy",
          label: "Which allergy?",
          htmlType: "text",
          behaviours: [
            {
              type: "fieldConditionalOn",
              targetFieldId: "has-allergy",
              operator: "equal",
              value: "yes",
            },
          ],
        },
      ],
    });
    const sections = answers([child("kids"), child("kids~1")], {
      "kids_has-allergy": "yes",
      kids_allergy: "Peanuts",
      "kids~1_has-allergy": "no",
      "kids~1_allergy": "Shellfish",
    });
    expect(sections.map((s) => s.fields.map((f) => f.value))).toEqual([
      ["yes", "Peanuts"],
      ["no"],
    ]);
  });
});
