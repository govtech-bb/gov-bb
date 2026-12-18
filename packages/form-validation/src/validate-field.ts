import type {
  Primitive,
  SubmissionValues,
  ValidationType,
} from "@govtech-bb/form-types";
import type { FieldErrorEntry } from "./types";
import { invalidOptionEntry } from "./invalid-option";
import { RULE_REGISTRY } from "./rules";
import { runRule } from "./rules/run-rule";
import { validateDateField } from "./validate-date";

const NUMBER_ERROR_PRIORITY: ValidationType[] = [
  "pattern",
  "minYear",
  "maxYear",
];

const EMPTY_BY_TYPE: Partial<Record<string, unknown>> = {
  number: undefined,
  checkbox: [],
  "checkbox-accordion": [],
  select: [],
  file: [],
};

function isEmpty(value: unknown, htmlType: string): boolean {
  const emptyValue = EMPTY_BY_TYPE[htmlType];
  if (emptyValue !== undefined) {
    if (Array.isArray(emptyValue))
      return Array.isArray(value) && value.length === 0;
    return value === emptyValue;
  }
  return value === undefined || value === null || value === "";
}

/**
 * Validate a field, returning each failure as a `{ code, message }` entry. The
 * `code` is the stable rule type that failed (or a synthetic date code); the
 * `message` is the user-facing wording. `validateField` below discards the
 * codes for the string-only display path; analytics uses the codes.
 */
export function validateFieldEntries(
  field: Primitive,
  value: unknown,
  allValues: SubmissionValues,
  stepValues: Record<string, unknown> = {},
): FieldErrorEntry[] {
  const { validations, htmlType } = field;
  // A choice field's answer must be one of its options, whatever rules the
  // recipe sets, so this is checked even with no validations block (#3666).
  const invalidOption = invalidOptionEntry(field, value);
  if (!validations) return invalidOption ? [invalidOption] : [];

  // Date fields follow the GOV.UK date input error guidance: a single
  // highest-priority message (missing/incomplete > impossible > other rules).
  if (htmlType === "date") {
    const dateError = validateDateField(field, value, allValues, stepValues);
    if (!dateError) return [];
    return [
      { code: dateError.code ?? "invalid_date", message: dateError.message },
    ];
  }

  const entries: FieldErrorEntry[] = [];
  const requiredConfig = validations["required"];
  const isRequired =
    requiredConfig !== undefined &&
    (requiredConfig.value === undefined || requiredConfig.value !== false);

  if (isRequired) {
    const runner = RULE_REGISTRY["required"]!;
    const msg = runner(value, requiredConfig!, allValues);
    if (msg !== null) return [{ code: "required", message: msg }];
  }

  if (isEmpty(value, htmlType)) return [];
  // The only error, as `required` is: no other rule runs on a value that is
  // not an answer to this question.
  if (invalidOption) return [invalidOption];

  for (const [type, config] of Object.entries(validations) as [
    ValidationType,
    (typeof validations)[ValidationType],
  ][]) {
    if (type === "required" || type === "conditionalOn") continue;
    const runner = RULE_REGISTRY[type];
    if (!runner || !config) continue;
    const msg = runRule(runner, value, config, allValues, stepValues);
    if (msg !== null) entries.push({ code: type, message: msg });
  }

  // When a number field fails its format or a year rule, that one message is
  // shown, as date fields show one. A value in the wrong format can't be judged
  // against a range, and a year that fails both year rules is unreadable, which
  // minYear's message is written for (#4373).
  if (htmlType === "number") {
    const first = NUMBER_ERROR_PRIORITY.map((code) =>
      entries.find((e) => e.code === code),
    ).find((e) => e !== undefined);
    if (first) return [first];
  }

  return entries;
}

export function validateField(
  field: Primitive,
  value: unknown,
  allValues: SubmissionValues,
  stepValues: Record<string, unknown> = {},
): string[] {
  return validateFieldEntries(field, value, allValues, stepValues).map(
    (e) => e.message,
  );
}
