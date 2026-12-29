import {
  DATE_PARTS,
  isDateComplete,
  type DatePart,
  type DateValue,
  type DateValueInput,
  type Primitive,
  type SubmissionValues,
  type ValidationConfig,
  type ValidationType,
} from "@govtech-bb/form-types";
import { RULE_REGISTRY } from "./rules";
import { runRule } from "./rules/run-rule";
import { parseDate, today } from "./rules/date";
import { resolveReference, MISSING } from "./rules/resolve-reference";

export { DATE_PARTS, type DatePart };

/**
 * A date-field validation failure following the GOV.UK date input error
 * guidance: a single highest-priority message plus the parts of the date
 * input to highlight. Whole-field errors name only the parts shown.
 */
export interface DateValidationError {
  readonly message: string;
  readonly parts: readonly DatePart[];
  /**
   * Stable reason code for analytics: `required` when nothing was entered,
   * `incomplete_date` for a partial date, `invalid_date` for an impossible
   * date, or the failing rule type (`before`/`after`/…) for a configured rule.
   * Optional so existing display consumers (which only read message/parts) are
   * unaffected.
   */
  readonly code?: string;
}

/**
 * Narrows the mixed string/structured error shape that date fields emit
 * through generic error channels (e.g. TanStack field errors).
 */
export const isDateValidationError = (e: unknown): e is DateValidationError => {
  if (typeof e !== "object" || e === null) return false;
  const { message, parts } = e as { message?: unknown; parts?: unknown };
  return typeof message === "string" && Array.isArray(parts);
};

/**
 * Returns true when `value` is the complete `{ day, month, year }` object the
 * date picker stores: all three parts present. Tolerant of both shapes during
 * the number→string parts migration (#815 / ADR 0076) — a part counts as
 * present when it is a finite number or a non-empty string.
 */
export const isCompleteDateValue = (value: unknown): value is DateValue =>
  isDateComplete(value);

/** Format only the parts requested by the recipe, never a missing day or month. */
export function formatDateValue(
  value: unknown,
  parts: readonly DatePart[] = DATE_PARTS,
): string {
  if (!isDateComplete(value, parts)) return "";
  if (parts.length === 1) return String(value.year);
  const year = Number(value.year);
  const month = Number(value.month) - 1;
  if (parts.length === 2) {
    return new Date(Date.UTC(year, month)).toLocaleDateString("en-GB", {
      timeZone: "UTC",
      month: "long",
      year: "numeric",
    });
  }
  return formatForMessage(new Date(Date.UTC(year, month, Number(value.day))));
}

const formatForMessage = (d: Date): string =>
  d.toLocaleDateString("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "long",
    year: "numeric",
  });

/**
 * Lowercase the label's first letter for use mid-sentence ("Enter date of
 * birth"), unless it doesn't continue in lowercase ("NIS number", "D.O.B.")
 * — those are treated as proper casing and kept as-is.
 */
const asPhrase = (label: string): string =>
  /^[A-Z][a-z]/.test(label)
    ? label.charAt(0).toLowerCase() + label.slice(1)
    : label;

// Date rules that compare against today. The highlighted area is always the
// date input as a whole.
const SIMPLE_DATE_RULES = [
  "past",
  "pastOrToday",
  "future",
  "futureOrToday",
] as const satisfies readonly ValidationType[];
type SimpleDateRule = (typeof SIMPLE_DATE_RULES)[number];

const SIMPLE_RULE_MESSAGES: Record<
  SimpleDateRule,
  (l: string, now?: string) => string
> = {
  past: (l) => `${l} must be in the past`,
  pastOrToday: (l, now = "today") => `${l} must be ${now} or in the past`,
  future: (l) => `${l} must be in the future`,
  futureOrToday: (l, now = "today") => `${l} must be ${now} or in the future`,
};

// Date rules that compare against another date (a literal threshold or a
// referenced field), e.g. "The date your course ends must be after
// 1 September 2017".
const COMPARISON_DATE_RULES = [
  "after",
  "onOrAfter",
  "before",
  "onOrBefore",
] as const satisfies readonly ValidationType[];
type ComparisonDateRule = (typeof COMPARISON_DATE_RULES)[number];

const COMPARISON_RULE_MESSAGES: Record<
  ComparisonDateRule,
  (l: string, d: string) => string
> = {
  after: (l, d) => `${l} must be after ${d}`,
  onOrAfter: (l, d) => `${l} must be the same as or after ${d}`,
  before: (l, d) => `${l} must be before ${d}`,
  onOrBefore: (l, d) => `${l} must be the same as or before ${d}`,
};

const isSimpleDateRule = (t: ValidationType): t is SimpleDateRule =>
  (SIMPLE_DATE_RULES as readonly ValidationType[]).includes(t);

const isComparisonDateRule = (t: ValidationType): t is ComparisonDateRule =>
  (COMPARISON_DATE_RULES as readonly ValidationType[]).includes(t);

const isPartsObject = (
  v: unknown,
): v is { day?: unknown; month?: unknown; year?: unknown } =>
  typeof v === "object" && v !== null && !Array.isArray(v);

// Accept legacy numeric parts and the digit strings the input stores (ADR 0076).
const asPart = (v: unknown): number | undefined => {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  return typeof v === "string" && /^\d+$/.test(v) ? Number(v) : undefined;
};

const joinParts = (parts: readonly DatePart[]): string => parts.join(" and ");

/**
 * Validates a date field per the GOV.UK date input error guidance, returning
 * the single highest-priority error (or null when valid). Priority order:
 *
 * 1. Missing or incomplete information — "Enter [label]" when nothing is
 *    entered (required only), "[label] must include a [day/month/year]" when
 *    partially entered, "Year must include 4 numbers" when the year box does
 *    not hold exactly four digits.
 * 2. Information that cannot be correct — "Year must be 1900 or later" for a
 *    four-digit but implausible year, otherwise "[label] must be a real date",
 *    highlighting the impossible part (or the whole input when more than one
 *    part is wrong).
 * 3. Information that fails validation for another reason — the configured
 *    date rules (past/future/comparisons), highlighting the whole input.
 *
 * An author-configured `error` string on a rule always overrides the default
 * wording. The required rule's `error` overrides the "Enter [label]" default.
 */
export function validateDateField(
  field: Primitive,
  value: unknown,
  allValues: SubmissionValues,
  stepValues: Record<string, unknown> = {},
): DateValidationError | null {
  const { validations, label } = field;
  const configured = field.htmlType === "date" ? field.dateParts : undefined;
  if (!validations && !configured) return null;
  const parts: readonly DatePart[] = configured ?? DATE_PARTS;

  const requiredConfig = validations?.required;
  const isRequired =
    requiredConfig !== undefined &&
    (requiredConfig.value === undefined || requiredConfig.value !== false);

  const requiredError = (): DateValidationError => ({
    message: requiredConfig?.error ?? `Enter ${asPhrase(label)}`,
    parts,
    code: "required",
  });

  // ── Priority 1: missing or incomplete ──────────────────────────────────
  if (value === undefined || value === null || value === "") {
    return isRequired ? requiredError() : null;
  }

  // Legacy string/ISO values (stored submissions) carry no per-part
  // information — skip the incompleteness checks and parse directly.
  if (!isPartsObject(value)) {
    if (parts.length !== 3 || parseDate(value) === null) {
      return {
        message: `${label} must be a real date`,
        parts,
        code: "invalid_date",
      };
    }
    return runConfiguredRules(field, value, allValues, stepValues, parts);
  }

  if (
    parts.length < 3 &&
    Object.keys(value).some((key) => !parts.includes(key as DatePart))
  ) {
    return {
      message: `${label} must include only ${joinParts(parts)}`,
      parts,
      code: "invalid_date",
    };
  }

  const missing = parts.filter(
    (part) => value[part] == null || value[part] === "",
  );
  if (missing.length) {
    if (missing.length === parts.length) {
      return isRequired ? requiredError() : null;
    }
    return {
      message: `${label} must include a ${joinParts(missing)}`,
      parts: missing,
      code: "incomplete_date",
    };
  }

  // The year box must hold exactly four digits. Tested on the raw part rather
  // than the parsed number so "0090" counts as four numbers (it is implausible,
  // not incomplete — the bound below catches it) and "12345" does not.
  const year = asPart(value.year);
  if (year === undefined || !/^\d{4}$/.test(String(value.year))) {
    return {
      message: "Year must include 4 numbers",
      parts: ["year"],
      code: "incomplete_date",
    };
  }

  // ── Priority 2: information that cannot be correct ─────────────────────
  // A four-digit year can still be implausible ("0090", "1800"). This floor
  // stays here rather than deferring to the configurable minYear rule: only one
  // recipe sets minYear, so dropping it would let year 0005 through everywhere
  // else. Wording matches minYearRunner's default (rules/date.ts).
  if (year < 1900) {
    return {
      message: "Year must be 1900 or later",
      parts: ["year"],
      code: "invalid_date",
    };
  }

  const badParts: DatePart[] = [];
  const month = asPart(value.month);
  if (
    parts.includes("month") &&
    (month === undefined || !Number.isInteger(month) || month < 1 || month > 12)
  ) {
    badParts.push("month");
  }
  if (parts.includes("day")) {
    const day = asPart(value.day);
    // An impossible month should not also flag a plausible day.
    const maxDay =
      badParts.length || month === undefined
        ? 31
        : new Date(Date.UTC(year, month, 0)).getUTCDate();
    if (day === undefined || !Number.isInteger(day) || day < 1 || day > maxDay)
      badParts.push("day");
  }
  if (badParts.length > 0) {
    return {
      message: `${label} must be a real date`,
      // Whole input when more than one part is wrong (per the guidance).
      parts: badParts.length > 1 ? parts : badParts,
      code: "invalid_date",
    };
  }

  // ── Priority 3: everything else (configured rules) ─────────────────────
  return runConfiguredRules(field, value, allValues, stepValues, parts);
}

// Shift the boundary once, so the comparison and its message agree.
function periodTarget(target: unknown, offsetMonths = 0): DateValueInput {
  const date = target instanceof Date ? target : parseDate(target);
  const source = date
    ? { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 }
    : target;
  if (!isDateComplete(source, ["year"])) return {};
  const year = Number(source.year);
  if (source.month === undefined)
    return { year: year + Math.trunc(offsetMonths / 12) };
  const shifted = new Date(
    Date.UTC(year, Number(source.month) - 1 + offsetMonths),
  );
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1 };
}

// A month and a year-only answer can only be compared by year.
function periodMatches(
  type: SimpleDateRule | ComparisonDateRule,
  value: DateValueInput,
  target: DateValueInput,
): boolean {
  const years = Number(value.year) - Number(target.year);
  const delta =
    years === 0 && value.month !== undefined && target.month !== undefined
      ? Number(value.month) - Number(target.month)
      : years;
  switch (type) {
    case "past":
    case "before":
      return delta < 0;
    case "pastOrToday":
    case "onOrBefore":
      return delta <= 0;
    case "future":
    case "after":
      return delta > 0;
    case "futureOrToday":
    case "onOrAfter":
      return delta >= 0;
  }
}

function runConfiguredRules(
  field: Primitive,
  value: unknown,
  allValues: SubmissionValues,
  stepValues: Record<string, unknown>,
  parts: readonly DatePart[],
): DateValidationError | null {
  const { validations, label } = field;
  if (!validations) return null;

  for (const [type, config] of Object.entries(validations) as [
    ValidationType,
    ValidationConfig | undefined,
  ][]) {
    if (type === "required" || type === "conditionalOn") continue;
    const runner = RULE_REGISTRY[type];
    if (!runner || !config) continue;

    if (
      parts.length < 3 &&
      isDateComplete(value, parts) &&
      (isSimpleDateRule(type) || isComparisonDateRule(type))
    ) {
      const target = isSimpleDateRule(type)
        ? today()
        : config.referenceFieldId
          ? resolveReference(config, allValues, stepValues)
          : config.value;
      if (target === MISSING) continue;
      const reference = periodTarget(target, config.offsetMonths);
      if (periodMatches(type, value, reference)) continue;
      const message = isSimpleDateRule(type)
        ? SIMPLE_RULE_MESSAGES[type](
            label,
            parts.includes("month") ? "this month" : "this year",
          )
        : COMPARISON_RULE_MESSAGES[type](
            label,
            formatDateValue(
              reference,
              reference.month === undefined ? ["year"] : parts,
            ) || "the other date",
          );
      return { message: config.error ?? message, parts, code: type };
    }

    const patched =
      config.error !== undefined
        ? config
        : {
            ...config,
            error: defaultRuleMessage(
              type,
              label,
              config,
              allValues,
              stepValues,
            ),
          };

    const input =
      parts.length < 3 &&
      (type === "minYear" || type === "maxYear") &&
      isPartsObject(value)
        ? value.year
        : value;
    const msg = runRule(runner, input, patched, allValues, stepValues);
    if (msg !== null) return { message: msg, parts, code: type };
  }

  return null;
}

// GOV.UK default wording for a date rule, or undefined to keep the runner's
// own default (minYear/maxYear and any non-date rules).
function defaultRuleMessage(
  type: ValidationType,
  label: string,
  config: ValidationConfig,
  allValues: SubmissionValues,
  stepValues: Record<string, unknown>,
): string | undefined {
  if (isSimpleDateRule(type)) return SIMPLE_RULE_MESSAGES[type](label);
  if (!isComparisonDateRule(type)) return undefined;

  const target =
    config.referenceFieldId !== undefined
      ? resolveReference(config, allValues, stepValues)
      : config.value;
  if (target === MISSING) return undefined; // rule will be skipped anyway

  const targetDate = parseDate(target);
  return COMPARISON_RULE_MESSAGES[type](
    label,
    targetDate ? formatForMessage(targetDate) : String(target),
  );
}
