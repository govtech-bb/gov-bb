import { serviceContractRecipeSchema } from "@govtech-bb/form-types";
import { BUILTIN_REGISTRY } from "@govtech-bb/registry";
import { checkEmergencyPhoneShowsExample } from "./emergency-phone-guards";

const { hint: EXAMPLE } = BUILTIN_REGISTRY["components/telephone"] as {
  hint: string;
};
const CONTEXT = "Make sure this number can receive phone calls.";

const phone = (fieldId: string, overrides: object = {}) => ({
  ref: "components/telephone",
  overrides: { fieldId, ...overrides },
});

const block = (overrides: object = {}) => ({
  ref: "blocks/emergency-contact-details",
  overrides,
});

function check(elements: unknown[], stepId = "emergency-contact") {
  const recipe = serviceContractRecipeSchema.parse({
    formId: "test-form",
    title: "Test form",
    processors: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    steps: [{ stepId, title: "Test step", elements }],
  });
  return checkEmergencyPhoneShowsExample(recipe, "r.json");
}

describe("checkEmergencyPhoneShowsExample", () => {
  it.each([
    ["a phone with the registry's hint", [phone("main")]],
    [
      "context, then the example",
      [phone("main", { hint: `${CONTEXT} ${EXAMPLE}` })],
    ],
    [
      "context alone when another phone shows the example",
      [phone("main", { hint: CONTEXT }), phone("other")],
    ],
    ["the shared block as it ships", [block()]],
    ["a step with no phone", [{ ref: "components/first-name" }]],
  ])("accepts %s", (_case, elements) => {
    expect(check(elements)).toEqual([]);
  });

  it.each([
    ["context alone", [phone("main", { hint: CONTEXT })]],
    ["an empty hint", [phone("main", { hint: "" })]],
    [
      "context alone when the phone with the example is hidden",
      [phone("main", { hint: CONTEXT }), phone("other", { isHidden: true })],
    ],
    [
      "context alone when the phone with the example is a hidden input",
      [
        phone("main", { hint: CONTEXT }),
        phone("other", { ui: { hidden: true } }),
      ],
    ],
    [
      "a different example number",
      [phone("main", { hint: `${CONTEXT} For example, 246-418-1234.` })],
    ],
    [
      "the shared block with its home telephone hidden",
      [block({ "home-telephone": { isHidden: true } })],
    ],
  ])("rejects %s", (_case, elements) => {
    const errors = check(elements);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("r.json: step emergency-contact");
  });

  it("still checks a step that also uses a component it can't resolve", () => {
    const elements = [
      { ref: "components/mda/widget", overrides: { fieldId: "widget" } },
      phone("main", { hint: CONTEXT }),
    ];
    expect(check(elements)).toHaveLength(1);
  });

  it("checks any step whose id starts with emergency", () => {
    const elements = [phone("main", { hint: CONTEXT })];
    expect(check(elements, "emergency")).toHaveLength(1);
  });

  it("checks the shared block on a step with another name", () => {
    const elements = [block({ "home-telephone": { isHidden: true } })];
    expect(check(elements, "next-of-kin")).toHaveLength(1);
  });

  it("leaves phones on other steps alone", () => {
    const elements = [phone("main", { hint: CONTEXT })];
    expect(check(elements, "contact-details")).toEqual([]);
  });
});
