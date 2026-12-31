import { serviceContractRecipeSchema } from "@govtech-bb/form-types";
import { NATIONAL_ID_FORMAT, NATIONAL_ID_LABEL } from "@govtech-bb/registry";
import {
  CARD_NAME,
  CHILD_LABEL,
  GENERIC_NATIONAL_ID_FIELDS,
  SPECIMEN,
  checkNationalIdNaming,
  checkNationalIdWording,
  checkNeighbourWording,
  checkPinnedIdFieldsExist,
  hasIdFormat,
  type HydratedField,
} from "./national-id-guards";

describe("checkNeighbourWording", () => {
  it("catches a passport toggle that still uses the old name", () => {
    expect(
      checkNeighbourWording("f", {
        fieldId: "passport-toggle",
        label: "Use passport number instead",
        hint: "If you don't have a National ID number, use your passport number.",
      })[0],
    ).toContain("names the ID another way");
  });

  it("passes a neighbour that uses the one name, or doesn't mention it", () => {
    expect(
      checkNeighbourWording("f", {
        fieldId: "passport-toggle",
        label: "Use passport number instead",
        hint: `If you don't have a ${NATIONAL_ID_LABEL}, use your passport number.`,
      }),
    ).toEqual([]);
  });
});

describe("hasIdFormat", () => {
  it("recognises the mask, the registry pattern and a restated one", () => {
    expect(hasIdFormat({ fieldId: "a", mask: "999999-9999" })).toBe(true);
    expect(
      hasIdFormat({
        fieldId: "a",
        validations: { pattern: { value: "^[0-9]{6}-[0-9]{4}$" } },
      }),
    ).toBe(true);
    expect(
      hasIdFormat({
        fieldId: "a",
        validations: { pattern: { value: "^\\d{6}$" } },
      }),
    ).toBe(false);
    expect(
      hasIdFormat({
        fieldId: "licence",
        validations: { pattern: { value: "^[A-Za-z0-9 -]+$" } },
      }),
    ).toBe(false);
    expect(
      hasIdFormat({
        fieldId: "a",
        validations: { pattern: { value: "\\d{6}-\\d{4}" } },
      }),
    ).toBe(true);
  });
});

describe("checkNationalIdWording", () => {
  const ok: HydratedField = {
    fieldId: "national-id-number",
    label: NATIONAL_ID_LABEL,
    hint: `For example, ${SPECIMEN}`,
    validations: {
      required: { value: true, error: `${NATIONAL_ID_LABEL} is required` },
      pattern: {
        value: NATIONAL_ID_FORMAT.pattern,
        error: NATIONAL_ID_FORMAT.error,
      },
    },
  };
  const check = (field: HydratedField) =>
    checkNationalIdWording("f", field, { idFormat: true });

  it("passes the canonical field and the child variant", () => {
    expect(check(ok)).toEqual([]);
    expect(
      check({
        ...ok,
        label: CHILD_LABEL,
        validations: {
          ...ok.validations,
          required: { value: true, error: `${CHILD_LABEL} is required` },
        },
      }),
    ).toEqual([]);
  });

  it("catches a label differing only by case", () => {
    expect(
      check({
        ...ok,
        label: "Barbados National Identification (ID) Number",
      })[0],
    ).toContain("label");
  });

  it("catches a required error that names the field another way", () => {
    expect(
      check({
        ...ok,
        validations: {
          ...ok.validations,
          required: { value: true, error: "ID Number is required" },
        },
      })[0],
    ).toContain("required error");
  });

  it("lets a required error go on to say how to recover, in the one name", () => {
    const withRecovery = (error: string) =>
      check({
        ...ok,
        validations: {
          ...ok.validations,
          required: { value: true, error },
        },
      });
    expect(
      withRecovery(
        `${NATIONAL_ID_LABEL} is required. If you do not have one, select 'Use passport number instead'`,
      ),
    ).toEqual([]);
    expect(
      withRecovery(
        `${NATIONAL_ID_LABEL} is required. If you do not have an NRN, use your passport`,
      )[0],
    ).toContain("names the ID another way");
    expect(
      withRecovery(`${NATIONAL_ID_LABEL} is required, or use your passport`)[0],
    ).toContain("required error");
  });

  it("catches another name in any other validation error", () => {
    expect(
      check({
        ...ok,
        validations: {
          ...ok.validations,
          minLength: {
            value: 2,
            error: "National ID must be at least 2 characters",
          },
        },
      })[0],
    ).toContain("minLength error");
  });

  it("ignores the error of a field that isn't required", () => {
    expect(
      check({
        ...ok,
        validations: { ...ok.validations, required: { value: false } },
      }),
    ).toEqual([]);
  });

  it("catches an overridden pattern error", () => {
    expect(
      check({
        ...ok,
        validations: {
          ...ok.validations,
          pattern: {
            value: NATIONAL_ID_FORMAT.pattern,
            error: "Enter a valid ID number (for example, 850101-0001)",
          },
        },
      })[0],
    ).toContain("should be the registry's");
    // An equivalent regex restated by a recipe still drifts from the registry.
    expect(
      check({
        ...ok,
        validations: {
          ...ok.validations,
          pattern: {
            value: "^[0-9]{6}-[0-9]{4}$",
            error: NATIONAL_ID_FORMAT.error,
          },
        },
      })[0],
    ).toContain("should be the registry's");
  });

  it("catches another name or example number in the hint, but keeps useful hints", () => {
    expect(
      check({ ...ok, hint: "Your National Registration Number" })[0],
    ).toContain("names the ID another way");
    expect(check({ ...ok, hint: "For example, 450702-0130" })[0]).toContain(
      `use ${SPECIMEN}`,
    );
    expect(check({ ...ok, hint: "Enter only if known" })).toEqual([]);
    expect(check({ ...ok, hint: "Format: YYMMDD-XXXX" })).toEqual([]);
    expect(
      check({ ...ok, hint: `You can find this on your ${CARD_NAME}.` }),
    ).toEqual([]);
    expect(
      check({ ...ok, hint: "You can find this on your national ID card." })[0],
    ).toContain("names the ID another way");
  });
});

function recipeWith(elements: unknown[], formId = "test-form") {
  return serviceContractRecipeSchema.parse({
    formId,
    title: "Test form",
    processors: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    steps: [{ stepId: "your-details", title: "Your details", elements }],
  });
}

describe("checkNationalIdNaming", () => {
  const check = (elements: unknown[], formId?: string) =>
    checkNationalIdNaming(recipeWith(elements, formId), "r.json");
  const component = (overrides: object = {}) => ({
    ref: "components/national-id-number",
    overrides,
  });

  it.each([
    ["components/national-id-number", { label: "NRN" }],
    ["blocks/personal-information", { "national-id-number": { label: "NRN" } }],
    [
      "blocks/proving-your-identity",
      { "national-id-number": { label: "NRN" } },
    ],
  ])("covers the ID field in %s", (ref, renamed) => {
    expect(check([{ ref }])).toEqual([]);
    expect(check([{ ref, overrides: renamed }])).toContainEqual(
      expect.stringContaining(
        'r.json: your-details.national-id-number: label "NRN"',
      ),
    );
  });

  it("checks a pinned plain-text field, only on its own form", () => {
    const [formId, fieldId] = GENERIC_NATIONAL_ID_FIELDS[0].split("/");
    const elements = [
      {
        ref: "components/generic-text",
        overrides: { fieldId, label: "ID Number" },
      },
    ];
    expect(check(elements, formId)[0]).toContain('label "ID Number"');
    expect(check(elements)).toEqual([]);
  });

  it("checks other fields only on a step that asks for the ID", () => {
    const toggle = {
      ref: "components/generic-text",
      overrides: {
        fieldId: "other",
        label: "Other",
        hint: "If you don't have a National ID number, use your passport.",
      },
    };
    expect(check([toggle])).toEqual([]);
    expect(check([component(), toggle])).toEqual([
      expect.stringContaining("r.json: your-details.other:"),
    ]);
  });

  it("still checks a step that also uses a component it can't resolve", () => {
    const custom = {
      ref: "components/mda/widget",
      overrides: { fieldId: "widget" },
    };
    expect(check([custom, component({ label: "NRN" })])).not.toEqual([]);
  });
});

describe("checkPinnedIdFieldsExist", () => {
  const pinnedRecipes = GENERIC_NATIONAL_ID_FIELDS.map((pinned) => {
    const [formId, fieldId] = pinned.split("/");
    return recipeWith(
      [{ ref: "components/generic-text", overrides: { fieldId } }],
      formId,
    );
  });

  it("passes when every pinned field is there", () => {
    expect(checkPinnedIdFieldsExist(pinnedRecipes)).toEqual([]);
  });

  it("names a pinned field that no recipe has any more", () => {
    expect(checkPinnedIdFieldsExist(pinnedRecipes.slice(1))).toEqual([
      expect.stringContaining(GENERIC_NATIONAL_ID_FIELDS[0]),
    ]);
  });
});
