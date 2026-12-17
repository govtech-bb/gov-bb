import { serviceContractRecipeSchema } from "@govtech-bb/form-types";
import { checkChoiceValuesAreOptions } from "./choice-value-guards";

const PARISHES = ["christ-church", "st-michael"];

function recipe(elements: unknown[]) {
  return serviceContractRecipeSchema.parse({
    formId: "test-form",
    title: "Test form",
    processors: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    steps: [{ stepId: "details", title: "Details", elements }],
  });
}

const addressLookup = (parishFieldId: string) => ({
  ref: "components/address-lookup",
  overrides: {
    fieldId: "address-line-1",
    geocodeTargets: { parishFieldId },
  },
});

describe("checkChoiceValuesAreOptions", () => {
  it("accepts a choice field that defaults to one of its options", () => {
    const r = recipe([
      { ref: "components/sex", overrides: { defaultValue: "female" } },
    ]);
    expect(checkChoiceValuesAreOptions(r, "r.json", PARISHES)).toEqual([]);
  });

  it("rejects a choice field that defaults to a value that is not an option", () => {
    const r = recipe([
      { ref: "components/sex", overrides: { defaultValue: "unknown" } },
    ]);
    const errors = checkChoiceValuesAreOptions(r, "r.json", PARISHES);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("details.sex");
    expect(errors[0]).toContain('"unknown"');
  });

  it("accepts a parish field that has every value the address lookup writes", () => {
    const r = recipe([
      addressLookup("address-parish"),
      { ref: "components/parish", overrides: { fieldId: "address-parish" } },
    ]);
    expect(checkChoiceValuesAreOptions(r, "r.json", PARISHES)).toEqual([]);
  });

  it("rejects a parish field with no option for a value the address lookup writes", () => {
    const r = recipe([
      addressLookup("address-parish"),
      {
        ref: "components/parish",
        overrides: {
          fieldId: "address-parish",
          options: [{ label: "Christ Church", value: "christ-church" }],
        },
      },
    ]);
    const errors = checkChoiceValuesAreOptions(r, "r.json", PARISHES);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("details.address-parish");
    expect(errors[0]).toContain("st-michael");
  });
});
