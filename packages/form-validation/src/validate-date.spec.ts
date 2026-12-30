import {
  validateDateField,
  isDateValidationError,
  isCompleteDateValue,
  formatDateValue,
} from "./validate-date";
import type {
  DatePrimitive,
  Primitive,
  ValidationRule,
} from "@govtech-bb/form-types";

const makeField = (validations: ValidationRule = {}): Primitive =>
  ({
    fieldId: "dob",
    label: "Date of birth",
    htmlType: "date",
    validations: { required: { value: true }, ...validations },
  }) as Primitive;

describe("validateDateField", () => {
  describe("priority 1 — missing or incomplete", () => {
    it("returns 'Enter [label]' when nothing is entered and the field is required", () => {
      const err = validateDateField(makeField(), undefined, {});
      expect(err).toEqual({
        message: "Enter date of birth",
        parts: ["day", "month", "year"],
        code: "required",
      });
    });

    it("treats an all-empty parts object as nothing entered", () => {
      const err = validateDateField(makeField(), {}, {});
      expect(err?.message).toBe("Enter date of birth");
    });

    it("treats empty-string parts as nothing entered", () => {
      const err = validateDateField(
        makeField(),
        { day: "", month: "", year: "" },
        {},
      );
      expect(err?.message).toBe("Enter date of birth");
    });

    it("keeps an acronym label's casing in the 'Enter' message", () => {
      const field = {
        ...makeField(),
        label: "NIS registration date",
      } as Primitive;
      const err = validateDateField(field, undefined, {});
      expect(err?.message).toBe("Enter NIS registration date");
    });

    it("honours a configured required error override", () => {
      const field = makeField();
      field.validations!.required = { value: true, error: "Custom required" };
      const err = validateDateField(field, undefined, {});
      expect(err?.message).toBe("Custom required");
    });

    it("returns null when empty and not required", () => {
      const field = {
        ...makeField(),
        validations: { past: {} },
      } as Primitive;
      expect(validateDateField(field, undefined, {})).toBeNull();
      expect(validateDateField(field, {}, {})).toBeNull();
    });

    it("names the single missing part and highlights it", () => {
      const err = validateDateField(
        makeField(),
        { day: "5", year: "1990" },
        {},
      );
      expect(err).toEqual({
        message: "Date of birth must include a month",
        parts: ["month"],
        code: "incomplete_date",
      });
    });

    it("names two missing parts and highlights both", () => {
      const err = validateDateField(makeField(), { year: "1990" }, {});
      expect(err).toEqual({
        message: "Date of birth must include a day and month",
        parts: ["day", "month"],
        code: "incomplete_date",
      });
    });

    it("flags incomplete dates even when the field is not required", () => {
      const field = { ...makeField(), validations: { past: {} } } as Primitive;
      const err = validateDateField(field, { day: "5" }, {});
      expect(err?.message).toBe("Date of birth must include a month and year");
    });

    it("requires 4 numbers in the year", () => {
      const err = validateDateField(
        makeField(),
        { day: "5", month: "6", year: "90" },
        {},
      );
      expect(err).toEqual({
        message: "Year must include 4 numbers",
        parts: ["year"],
        code: "incomplete_date",
      });
    });

    it("validates numeric parts identically to string parts (migration tolerance)", () => {
      const err = validateDateField(
        makeField(),
        { day: 5, month: 6, year: 90 },
        {},
      );
      expect(err).toEqual({
        message: "Year must include 4 numbers",
        parts: ["year"],
        code: "incomplete_date",
      });
    });

    it("rejects a 3-digit year", () => {
      const err = validateDateField(
        makeField(),
        { day: "5", month: "6", year: "925" },
        {},
      );
      expect(err).toEqual({
        message: "Year must include 4 numbers",
        parts: ["year"],
        code: "incomplete_date",
      });
    });

    it("rejects a 5-digit year", () => {
      const err = validateDateField(
        makeField(),
        { day: "5", month: "6", year: "12345" },
        {},
      );
      expect(err).toEqual({
        message: "Year must include 4 numbers",
        parts: ["year"],
        code: "incomplete_date",
      });
    });
  });

  describe("priority 2 — information that cannot be correct", () => {
    it("rejects a 4-digit but implausible year with the year bound message", () => {
      const err = validateDateField(
        makeField(),
        { day: "5", month: "6", year: "1899" },
        {},
      );
      expect(err).toEqual({
        message: "Year must be 1900 or later",
        parts: ["year"],
        code: "invalid_date",
      });
    });

    it("rejects 1800 — four numbers, but not a plausible year", () => {
      const err = validateDateField(
        makeField(),
        { day: "5", month: "6", year: "1800" },
        {},
      );
      expect(err).toEqual({
        message: "Year must be 1900 or later",
        parts: ["year"],
        code: "invalid_date",
      });
    });

    // "0090" is literally four numbers, so it is not an incompleteness error.
    it("rejects a zero-padded implausible year", () => {
      const err = validateDateField(
        makeField(),
        { day: "5", month: "6", year: "0090" },
        {},
      );
      expect(err).toEqual({
        message: "Year must be 1900 or later",
        parts: ["year"],
        code: "invalid_date",
      });
    });

    it("rejects an impossible month and highlights the month field", () => {
      const err = validateDateField(
        makeField(),
        { day: "5", month: "13", year: "1990" },
        {},
      );
      expect(err).toEqual({
        message: "Date of birth must be a real date",
        parts: ["month"],
        code: "invalid_date",
      });
    });

    it("rejects an impossible day for the month and highlights the day field", () => {
      const err = validateDateField(
        makeField(),
        { day: "31", month: "2", year: "1990" },
        {},
      );
      expect(err).toEqual({
        message: "Date of birth must be a real date",
        parts: ["day"],
        code: "invalid_date",
      });
    });

    it("accepts 29 February in a leap year", () => {
      const err = validateDateField(
        makeField(),
        { day: "29", month: "2", year: "2024" },
        {},
      );
      expect(err).toBeNull();
    });

    it("accepts a valid date whose parts carry leading zeros", () => {
      const err = validateDateField(
        makeField(),
        { day: "09", month: "06", year: "1990" },
        {},
      );
      expect(err).toBeNull();
    });

    it("rejects 29 February in a non-leap year", () => {
      const err = validateDateField(
        makeField(),
        { day: "29", month: "2", year: "2023" },
        {},
      );
      expect(err?.message).toBe("Date of birth must be a real date");
    });

    it("highlights the whole input when more than one part is impossible", () => {
      const err = validateDateField(
        makeField(),
        { day: "32", month: "13", year: "1990" },
        {},
      );
      expect(err).toEqual({
        message: "Date of birth must be a real date",
        parts: ["day", "month", "year"],
        code: "invalid_date",
      });
    });

    it("takes priority over configured rules", () => {
      const field = makeField({ past: {} });
      const err = validateDateField(
        field,
        { day: "31", month: "2", year: "1990" },
        {},
      );
      expect(err?.message).toBe("Date of birth must be a real date");
    });
  });

  describe("priority 3 — configured rules", () => {
    it("uses '[label] must be in the past' for the past rule", () => {
      const field = makeField({ past: {} });
      const err = validateDateField(
        field,
        { day: "1", month: "1", year: "9000" },
        {},
      );
      expect(err).toEqual({
        message: "Date of birth must be in the past",
        parts: ["day", "month", "year"],
        code: "past",
      });
    });

    it("uses '[label] must be today or in the past' for pastOrToday", () => {
      const field = makeField({ pastOrToday: {} });
      const err = validateDateField(
        field,
        { day: "1", month: "1", year: "9000" },
        {},
      );
      expect(err?.message).toBe("Date of birth must be today or in the past");
    });

    it("uses '[label] must be in the future' for the future rule", () => {
      const field = makeField({ future: {} });
      const err = validateDateField(
        field,
        { day: "1", month: "1", year: "2000" },
        {},
      );
      expect(err?.message).toBe("Date of birth must be in the future");
    });

    it("uses '[label] must be today or in the future' for futureOrToday", () => {
      const field = makeField({ futureOrToday: {} });
      const err = validateDateField(
        field,
        { day: "1", month: "1", year: "2000" },
        {},
      );
      expect(err?.message).toBe("Date of birth must be today or in the future");
    });

    it("formats a literal threshold date in comparison messages", () => {
      const field = makeField({ after: { value: "01/09/2017" } });
      const err = validateDateField(
        field,
        { day: "1", month: "1", year: "2017" },
        {},
      );
      expect(err?.message).toBe("Date of birth must be after 1 September 2017");
    });

    it("uses 'the same as or after' wording for onOrAfter", () => {
      const field = makeField({ onOrAfter: { value: "01/09/2017" } });
      const err = validateDateField(
        field,
        { day: "1", month: "1", year: "2017" },
        {},
      );
      expect(err?.message).toBe(
        "Date of birth must be the same as or after 1 September 2017",
      );
    });

    it("reads the current step's date once for the comparison and its message", () => {
      const field = makeField({
        before: { referenceFieldId: "courseStart" },
      });
      let reads = 0;
      const step = {
        get courseStart() {
          reads++;
          return { day: "1", month: "9", year: "2017" };
        },
      };
      const err = validateDateField(
        field,
        { day: "1", month: "1", year: "2020" },
        { other: { courseStart: "2025-01-01" } },
        step,
      );
      expect(err?.message).toBe(
        "Date of birth must be before 1 September 2017",
      );
      expect(reads).toBe(1);
    });

    it("uses 'the same as or before' wording for onOrBefore", () => {
      const field = makeField({ onOrBefore: { value: "31/08/2017" } });
      const err = validateDateField(
        field,
        { day: "1", month: "1", year: "2020" },
        {},
      );
      expect(err?.message).toBe(
        "Date of birth must be the same as or before 31 August 2017",
      );
    });

    it("prefers a configured error string over the default wording", () => {
      const field = makeField({ past: { error: "Custom past message" } });
      const err = validateDateField(
        field,
        { day: "1", month: "1", year: "9000" },
        {},
      );
      expect(err?.message).toBe("Custom past message");
    });

    it("skips comparison rules whose reference is missing", () => {
      const field = makeField({ after: { referenceFieldId: "otherDate" } });
      const err = validateDateField(
        field,
        { day: "1", month: "1", year: "2020" },
        {},
      );
      expect(err).toBeNull();
    });

    it("returns null for a valid date", () => {
      const field = makeField({ past: {} });
      const err = validateDateField(
        field,
        { day: "5", month: "6", year: "1990" },
        {},
      );
      expect(err).toBeNull();
    });
  });

  describe("configured date parts", () => {
    const month: DatePrimitive = {
      fieldId: "start",
      label: "Start date",
      htmlType: "date",
      dateParts: ["month", "year"],
      validations: { required: { value: true } },
    };
    const year: DatePrimitive = { ...month, dateParts: ["year"] };

    it("requires only the requested parts and still requires a full date by default", () => {
      const value = { month: "09", year: "2024" };
      expect(validateDateField(month, value, {})).toBeNull();
      expect(validateDateField(year, { year: 2024 }, {})).toBeNull();
      expect(validateDateField(makeField(), value, {})?.parts).toEqual(["day"]);
      expect(validateDateField(month, {}, {})?.parts).toEqual([
        "month",
        "year",
      ]);
      expect(validateDateField(year, undefined, {})?.parts).toEqual(["year"]);
      expect(validateDateField(month, { year: "2024" }, {})).toMatchObject({
        message: "Start date must include a month",
        parts: ["month"],
        code: "incomplete_date",
      });
    });

    it("accepts an empty optional date but rejects partial or impossible answers", () => {
      const optional = {
        ...month,
        validations: { required: { value: false } },
      };
      expect(validateDateField(optional, {}, {})).toBeNull();
      expect(validateDateField(optional, { month: "09" }, {})?.parts).toEqual([
        "year",
      ]);
      for (const m of ["00", "13", "2.5", "abc", "1e1"]) {
        expect(
          validateDateField(optional, { month: m, year: "2024" }, {})?.parts,
        ).toEqual(["month"]);
      }
      expect(validateDateField(year, { year: "24" }, {})?.code).toBe(
        "incomplete_date",
      );
      expect(validateDateField(year, { year: "1899" }, {})?.code).toBe(
        "invalid_date",
      );
    });

    it("checks the requested parts even without authored validation rules", () => {
      const full: DatePrimitive = {
        ...month,
        dateParts: ["day", "month", "year"],
        validations: undefined,
      };
      expect(
        validateDateField(full, { month: "09", year: "2024" }, {})?.parts,
      ).toEqual(["day"]);
      expect(
        validateDateField(
          { ...month, validations: undefined },
          { month: "09", year: "2024" },
          {},
        ),
      ).toBeNull();
    });

    it("compares past and future at the precision the applicant supplied", () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date("2026-06-15T12:00:00Z"));
        const past = { ...year, validations: { past: {} } };
        expect(validateDateField(past, { year: "2025" }, {})).toBeNull();
        expect(validateDateField(past, { year: "2026" }, {})?.code).toBe(
          "past",
        );
        const future = { ...month, validations: { futureOrToday: {} } };
        expect(
          validateDateField(future, { year: "2026", month: "06" }, {}),
        ).toBeNull();
        expect(
          validateDateField(future, { year: "2026", month: "05" }, {})?.code,
        ).toBe("futureOrToday");
      } finally {
        vi.useRealTimers();
      }
    });

    it("compares two month/year answers and names the reference without a day", () => {
      const field = {
        ...month,
        label: "End date",
        validations: { after: { referenceFieldId: "start" } },
      };
      const step = { start: { month: "09", year: "2024" } };
      expect(
        validateDateField(field, { month: "10", year: "2024" }, {}, step),
      ).toBeNull();
      expect(validateDateField(field, step.start, {}, step)?.message).toBe(
        "End date must be after September 2024",
      );
    });

    it.each([
      {
        start: { month: "09", year: "2024" },
        boundary: "September 2024",
        later: { day: "01", month: "10", year: "2024" },
      },
      {
        start: { year: "2024" },
        boundary: "2024",
        later: { day: "01", month: "01", year: "2025" },
      },
    ])(
      "compares a full date with $boundary at the shared precision",
      ({ start, boundary, later }) => {
        const field = makeField({ after: { referenceFieldId: "start" } });
        const same = { day: "30", month: "09", year: "2024" };
        expect(validateDateField(field, same, {}, { start })).toEqual({
          message: `Date of birth must be after ${boundary}`,
          parts: ["day", "month", "year"],
          code: "after",
        });
        expect(validateDateField(field, later, {}, { start })).toBeNull();
      },
    );

    it("uses the shared precision of a month and a year-only reference", () => {
      const field = {
        ...month,
        validations: { after: { referenceFieldId: "since" } },
      };
      const since = { year: "2024" };
      expect(
        validateDateField(field, { month: "09", year: "2025" }, {}, { since }),
      ).toBeNull();
      expect(
        validateDateField(field, { month: "09", year: "2024" }, {}, { since })
          ?.message,
      ).toBe("Start date must be after 2024");
    });

    it("names the shifted month in a comparison with an offset", () => {
      const field = {
        ...month,
        label: "End",
        validations: {
          onOrBefore: { referenceFieldId: "since", offsetMonths: 6 },
        },
      };
      const since = { month: "09", year: "2024" };
      expect(
        validateDateField(field, { month: "03", year: "2025" }, {}, { since }),
      ).toBeNull();
      expect(
        validateDateField(field, { month: "04", year: "2025" }, {}, { since })
          ?.message,
      ).toBe("End must be the same as or before March 2025");
    });

    it("counts only whole years of an offset when the reference has no month", () => {
      const check = (offsetMonths: number) =>
        validateDateField(
          {
            ...month,
            validations: {
              onOrBefore: { referenceFieldId: "since", offsetMonths },
            },
          },
          { month: "03", year: "2025" },
          {},
          { since: { year: "2024" } },
        );
      expect(check(6)?.message).toBe(
        "Start date must be the same as or before 2024",
      );
      expect(check(12)).toBeNull();
    });

    it("honours configured year bounds without asking for a day", () => {
      const field = {
        ...month,
        validations: { minYear: { value: 2020, error: "Too early" } },
      };
      expect(validateDateField(field, { month: 1, year: 2020 }, {})).toBeNull();
      expect(validateDateField(field, { month: 12, year: 2019 }, {})).toEqual({
        message: "Too early",
        code: "minYear",
        parts: ["month", "year"],
      });
    });
  });

  describe("legacy string values", () => {
    it("validates ISO string dates against configured rules", () => {
      const field = makeField({ past: {} });
      expect(validateDateField(field, "1990-06-05", {})).toBeNull();
      expect(validateDateField(field, "9000-01-01", {})?.message).toBe(
        "Date of birth must be in the past",
      );
    });

    it("compares an ISO date with a month without inventing a day", () => {
      const field = makeField({ onOrBefore: { referenceFieldId: "end" } });
      const step = { end: { month: "09", year: "2024" } };
      expect(validateDateField(field, "2024-09-30", {}, step)).toBeNull();
    });

    it("rejects an unparseable string as not a real date", () => {
      const err = validateDateField(makeField(), "not-a-date", {});
      expect(err).toEqual({
        message: "Date of birth must be a real date",
        parts: ["day", "month", "year"],
        code: "invalid_date",
      });
    });
  });

  describe("helpers", () => {
    it("isDateValidationError narrows structured errors and rejects strings", () => {
      expect(isDateValidationError({ message: "x", parts: ["day"] })).toBe(
        true,
      );
      expect(isDateValidationError("plain error")).toBe(false);
      expect(isDateValidationError(null)).toBe(false);
      expect(isDateValidationError({ message: "x" })).toBe(false);
    });

    it("isCompleteDateValue accepts both string and numeric { day, month, year }", () => {
      // Tolerant during the migration (ADR 0076): either shape counts as complete.
      expect(isCompleteDateValue({ day: "5", month: "6", year: "1990" })).toBe(
        true,
      );
      expect(
        isCompleteDateValue({ day: "09", month: "06", year: "2024" }),
      ).toBe(true);
      expect(isCompleteDateValue({ day: 5, month: 6, year: 1990 })).toBe(true);
      expect(isCompleteDateValue({ day: "5", month: "6" })).toBe(false);
      expect(isCompleteDateValue({ day: "", month: "6", year: "1990" })).toBe(
        false,
      );
      expect(isCompleteDateValue("1990-06-05")).toBe(false);
      expect(isCompleteDateValue(null)).toBe(false);
    });

    it("formatDateValue renders the GOV.UK long format from either shape", () => {
      expect(formatDateValue({ day: "1", month: "9", year: "2017" })).toBe(
        "1 September 2017",
      );
      expect(formatDateValue({ day: 1, month: 9, year: 2017 })).toBe(
        "1 September 2017",
      );
    });

    it("formatDateValue handles parts carrying leading zeros", () => {
      expect(formatDateValue({ day: "09", month: "06", year: "2024" })).toBe(
        "9 June 2024",
      );
    });
  });
});
