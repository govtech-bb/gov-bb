import { serviceContractRecipeSchema } from "@govtech-bb/form-types";
import { checkConditionsTargetEarlier } from "./condition-order-guards";

const field = (fieldId: string, behaviours?: unknown[]) => ({
  ref: "components/generic-text",
  overrides: { fieldId, label: fieldId, ...(behaviours && { behaviours }) },
});

const when = (type: string, targetFieldId: string, targetStepId?: string) => ({
  type,
  targetFieldId,
  ...(targetStepId && { targetStepId }),
  operator: "equal",
  value: "yes",
});

function recipe(steps: unknown[]) {
  return serviceContractRecipeSchema.parse({
    formId: "test-form",
    title: "Test form",
    processors: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    steps,
  });
}

const step = (stepId: string, elements: unknown[], behaviours?: unknown[]) => ({
  stepId,
  title: stepId,
  elements,
  ...(behaviours && { behaviours }),
});

describe("checkConditionsTargetEarlier", () => {
  it("accepts conditions on an earlier step and an earlier field", () => {
    const r = recipe([
      step("first", [field("a")]),
      step(
        "second",
        [
          field("b", [when("fieldConditionalOn", "a", "first")]),
          field("c", [when("fieldConditionalOn", "b")]),
        ],
        [when("stepConditionalOn", "a", "first")],
      ),
    ]);
    expect(checkConditionsTargetEarlier(r, "r.json")).toEqual([]);
  });

  it("rejects a step condition on a later step", () => {
    const r = recipe([
      step("first", [field("a")], [when("stepConditionalOn", "b", "second")]),
      step("second", [field("b")]),
    ]);
    expect(checkConditionsTargetEarlier(r, "r.json")).toEqual([
      "r.json: first has the condition stepConditionalOn, which reads second.b. A condition can only read a step or field that comes before it (ADR 0141)",
    ]);
  });

  it("rejects a step condition on one of its own fields", () => {
    const r = recipe([
      step("first", [field("a")], [when("stepConditionalOn", "a", "first")]),
    ]);
    expect(checkConditionsTargetEarlier(r, "r.json")).toHaveLength(1);
  });

  it("rejects a field condition on a later field in the same step", () => {
    const r = recipe([
      step("first", [
        field("a", [when("fieldConditionalOn", "b")]),
        field("b"),
      ]),
    ]);
    expect(checkConditionsTargetEarlier(r, "r.json")).toEqual([
      "r.json: first.a has the condition fieldConditionalOn, which reads first.b. A condition can only read a step or field that comes before it (ADR 0141)",
    ]);
  });

  it("rejects a field condition on a later step's field, found with or without targetStepId", () => {
    const r = recipe([
      step("first", [
        field("a", [when("fieldConditionalOn", "c", "second")]),
        field("b", [when("optionalIf", "c")]),
      ]),
      step("second", [field("c")]),
    ]);
    const errors = checkConditionsTargetEarlier(r, "r.json");
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain(
      "first.a has the condition fieldConditionalOn, which reads second.c",
    );
    expect(errors[1]).toContain(
      "first.b has the condition optionalIf, which reads second.c",
    );
  });

  it("accepts an optionalIf on a later field in its own step, as the passport show-hide uses", () => {
    const r = recipe([
      step("first", [
        field("national-id", [when("optionalIf", "passport-toggle", "first")]),
        field("passport-toggle"),
      ]),
    ]);
    expect(checkConditionsTargetEarlier(r, "r.json")).toEqual([]);
  });

  it("rejects an optionalIf on a later field that can be hidden while its own field shows", () => {
    const r = recipe([
      step("first", [
        field("gate"),
        field("national-id", [when("optionalIf", "passport-toggle")]),
        field("passport-toggle", [when("fieldConditionalOn", "gate")]),
      ]),
    ]);
    expect(checkConditionsTargetEarlier(r, "r.json")).toHaveLength(1);
  });

  it("accepts an optionalIf on a later field that hides with its own field", () => {
    const r = recipe([
      step("first", [
        field("gate"),
        field("national-id", [
          when("fieldConditionalOn", "gate"),
          when("optionalIf", "passport-toggle"),
        ]),
        field("passport-toggle", [when("fieldConditionalOn", "gate")]),
      ]),
    ]);
    expect(checkConditionsTargetEarlier(r, "r.json")).toEqual([]);
  });

  it.each(["fieldConditionalOn", "optionalIf"])(
    "rejects a field whose %s reads the field itself",
    (type) => {
      const r = recipe([step("first", [field("a", [when(type, "a")])])]);
      expect(checkConditionsTargetEarlier(r, "r.json")).toHaveLength(1);
    },
  );

  it("reads a field in its own step before the same field in a later step", () => {
    const r = recipe([
      step("first", [
        field("a"),
        field("b", [when("fieldConditionalOn", "a")]),
      ]),
      step("second", [field("a")]),
    ]);
    expect(checkConditionsTargetEarlier(r, "r.json")).toEqual([]);
  });

  it("ignores a later repeatable step when the condition names no step", () => {
    const r = recipe([
      step("first", [field("a", [when("fieldConditionalOn", "b")])]),
      step("second", [field("b")], [{ type: "repeatable", min: 1, max: 3 }]),
    ]);
    expect(checkConditionsTargetEarlier(r, "r.json")).toEqual([]);
  });

  it.each([
    ["accepts", "a step that isn't repeatable", undefined, 0],
    [
      "rejects",
      "a repeatable step",
      [{ type: "repeatable", min: 1, max: 3 }],
      1,
    ],
  ])(
    "%s a shared condition where only one field names their step, in %s",
    (_verb, _where, behaviours, errors) => {
      const r = recipe([
        step(
          "first",
          [
            field("gate"),
            field("national-id", [
              when("fieldConditionalOn", "gate"),
              when("optionalIf", "passport-toggle"),
            ]),
            field("passport-toggle", [
              when("fieldConditionalOn", "gate", "first"),
            ]),
          ],
          behaviours,
        ),
      ]);
      expect(checkConditionsTargetEarlier(r, "r.json")).toHaveLength(errors);
    },
  );

  it("rejects an optionalIf on a later field that is always hidden", () => {
    const r = recipe([
      step("first", [
        field("national-id", [when("optionalIf", "passport-toggle")]),
        {
          ref: "components/generic-text",
          overrides: { fieldId: "passport-toggle", isHidden: true },
        },
      ]),
    ]);
    expect(checkConditionsTargetEarlier(r, "r.json")).toHaveLength(1);
  });

  it("keeps a custom component it can't resolve in its place", () => {
    const custom = {
      ref: "components/gov/nis-number",
      overrides: { fieldId: "b" },
    };
    const a = field("a", [when("fieldConditionalOn", "b")]);
    const later = step("second", [field("b")]);
    const before = recipe([step("first", [custom, a]), later]);
    const after = recipe([step("first", [a, custom]), later]);
    expect(checkConditionsTargetEarlier(before, "r.json")).toEqual([]);
    expect(checkConditionsTargetEarlier(after, "r.json")).toHaveLength(1);
  });

  it("still checks a recipe that uses a custom component it can't resolve", () => {
    const r = recipe([
      step(
        "first",
        [{ ref: "components/gov/nis-number" }],
        [when("stepConditionalOn", "b", "second")],
      ),
      step("second", [field("b")]),
    ]);
    expect(checkConditionsTargetEarlier(r, "r.json")).toHaveLength(1);
  });
});
