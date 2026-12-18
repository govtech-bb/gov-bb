import type { Primitive } from "@govtech-bb/form-types";
import { describe, expect, it } from "vitest";
import { validateField } from "./index";

// #4373: a year typed into a number field shows one error, not one per rule.

const FUTURE = "Year awarded cannot be in the future";
const TOO_EARLY = "Year awarded must be 1990 or later";
const FORMAT = "Enter the year awarded as 4 digits, like 2020";

// The Pathways "Year awarded" shape: a 4-digit pattern plus year bounds, on a
// number field that also keeps generic-number's `min: 0`.
const withPattern = {
  fieldId: "year",
  label: "Year awarded",
  htmlType: "number",
  validations: {
    required: { value: true, error: "Year awarded is required" },
    min: { value: 0 },
    maxYear: { currentYear: true, error: FUTURE },
    minYear: { value: 1990, error: TOO_EARLY },
    pattern: { value: "^\\d{4}$", error: FORMAT },
  },
} as Primitive;

// The BYAC shape: no pattern, so minYear's message is what catches a short year.
const IN_FULL =
  "Enter the year you started primary school in full, for example 2015";
const withoutPattern = {
  fieldId: "start",
  label: "Year you started primary school",
  htmlType: "number",
  validations: {
    required: {
      value: true,
      error: "Year you started primary school is required",
    },
    min: { value: 0 },
    maxYear: {
      currentYear: true,
      error: "Year you started primary school cannot be in the future",
    },
    minYear: { value: 1990, error: IN_FULL },
  },
} as Primitive;

describe("a year number field with a 4-digit pattern", () => {
  it.each(["85", "202", "1", "-5", 85, -5])(
    "shows only the format message for %j",
    (value) => {
      expect(validateField(withPattern, value, {})).toEqual([FORMAT]);
    },
  );

  it("still says a 4-digit year is too early", () => {
    expect(validateField(withPattern, "1985", {})).toEqual([TOO_EARLY]);
  });

  it("still says a 4-digit year is in the future", () => {
    expect(validateField(withPattern, "2099", {})).toEqual([FUTURE]);
  });

  it("accepts a 4-digit year in range", () => {
    expect(validateField(withPattern, "2015", {})).toEqual([]);
  });
});

describe("a year number field with no pattern", () => {
  it.each(["85", "202", "1", "-5"])(
    "shows only the minYear message for %j, not 'in the future'",
    (value) => {
      expect(validateField(withoutPattern, value, {})).toEqual([IN_FULL]);
    },
  );
});

describe("a year number field with a minimum read from another field", () => {
  const AFTER_START =
    "Year you left must be the same as or after the year you started";
  const endYear = {
    ...withoutPattern,
    fieldId: "end",
    validations: {
      ...withoutPattern.validations,
      min: { referenceFieldId: "start", error: AFTER_START },
    },
  } as Primitive;

  it("shows only the minYear message for a short year", () => {
    expect(validateField(endYear, "85", {}, { start: "2015" })).toEqual([
      IN_FULL,
    ]);
  });

  it("still says a full year is before the start year", () => {
    expect(validateField(endYear, "2010", {}, { start: "2015" })).toEqual([
      AFTER_START,
    ]);
  });
});

describe("a year number field with only maxYear", () => {
  const maxOnly = {
    fieldId: "y",
    label: "Year",
    htmlType: "number",
    validations: { maxYear: { currentYear: true, error: FUTURE } },
  } as Primitive;

  it("still refuses a short year", () => {
    expect(validateField(maxOnly, "85", {})).toEqual([FUTURE]);
  });

  it("keeps every message when it fails beside another rule", () => {
    const withMin = {
      ...maxOnly,
      validations: {
        ...maxOnly.validations,
        min: { value: 0, error: "Too small" },
      },
    } as Primitive;
    expect(validateField(withMin, "-5", {})).toEqual([FUTURE, "Too small"]);
  });
});

describe("a number field with no format or year rule", () => {
  it("still shows every failing message", () => {
    const amount = {
      fieldId: "amount",
      label: "Amount",
      htmlType: "number",
      validations: {
        min: { value: 1, error: "Too small" },
        max: { value: 10, error: "Too big" },
      },
    } as Primitive;
    expect(validateField(amount, "abc", {})).toEqual(["Too small", "Too big"]);
  });
});
