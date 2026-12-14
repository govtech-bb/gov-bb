import { applyFieldOverrides } from "./resolution-merge";
import type { Primitive, FieldOverrides } from "./primitive.type";

const basePrimitive = (): Primitive =>
  ({
    fieldId: "given-name",
    label: "First name",
    htmlType: "text",
    validations: {
      required: { error: "Required" },
      maxLength: { value: 20 },
    },
    ui: { width: "short", hideLabel: false },
  }) as Primitive;

describe("applyFieldOverrides", () => {
  it("shallow-replaces top-level keys the override restates", () => {
    const merged = applyFieldOverrides(basePrimitive(), {
      label: "Given name",
    } as FieldOverrides);

    expect(merged.label).toBe("Given name");
    expect(merged.fieldId).toBe("given-name");
  });

  it("deep-merges validations: an override key must not drop other shipped keys (#371)", () => {
    const merged = applyFieldOverrides(basePrimitive(), {
      validations: { maxLength: { value: 50 } },
    } as FieldOverrides);

    // override wins on the restated key
    expect(merged.validations).toEqual({
      required: { error: "Required" },
      maxLength: { value: 50 },
    });
  });

  it("deep-merges ui: an override key must not drop other shipped keys (#789)", () => {
    const merged = applyFieldOverrides(basePrimitive(), {
      ui: { hideLabel: true },
    } as FieldOverrides);

    expect(merged.ui).toEqual({ width: "short", hideLabel: true });
  });

  it("omits validations and ui entirely when neither base nor override has them", () => {
    const bare = {
      fieldId: "given-name",
      label: "First name",
      htmlType: "text",
    } as Primitive;

    const merged = applyFieldOverrides(bare, {
      label: "Given name",
    } as FieldOverrides);

    expect(merged).not.toHaveProperty("validations");
    expect(merged).not.toHaveProperty("ui");
    expect(merged.label).toBe("Given name");
  });

  it("leaves validations and ui untouched when the override omits them", () => {
    const merged = applyFieldOverrides(basePrimitive(), {
      label: "Given name",
    } as FieldOverrides);

    expect(merged.validations).toEqual({
      required: { error: "Required" },
      maxLength: { value: 20 },
    });
    expect(merged.ui).toEqual({ width: "short", hideLabel: false });
  });
});

describe("applyFieldOverrides with includeOther (#3949)", () => {
  const OTHER = { label: "Other", value: "other" };

  const schoolSelect = (): Primitive =>
    ({
      fieldId: "primary-school",
      label: "Primary School",
      htmlType: "select",
      options: [
        { label: "A Dacosta Edwards", value: "a-dacosta-edwards" },
        { label: "Workman's Primary", value: "workmans-primary" },
      ],
    }) as Primitive;

  const optionsOf = (field: Primitive) =>
    (field as { options?: { label: string; value: string }[] }).options;

  it("adds Other after the shipped options", () => {
    const merged = applyFieldOverrides(schoolSelect(), {
      includeOther: true,
    } as FieldOverrides);

    expect(optionsOf(merged)).toEqual([
      { label: "A Dacosta Edwards", value: "a-dacosta-edwards" },
      { label: "Workman's Primary", value: "workmans-primary" },
      OTHER,
    ]);
  });

  it("leaves the options as shipped when the flag is absent or false", () => {
    for (const overrides of [{ label: "School" }, { includeOther: false }]) {
      const merged = applyFieldOverrides(
        schoolSelect(),
        overrides as FieldOverrides,
      );
      expect(optionsOf(merged)).toEqual(optionsOf(schoolSelect()));
    }
  });

  it("does not add a second Other when the list already has one", () => {
    const withOther = {
      ...schoolSelect(),
      options: [{ label: "Friend", value: "friend" }, OTHER],
    } as Primitive;

    const merged = applyFieldOverrides(withOther, {
      includeOther: true,
    } as FieldOverrides);

    expect(optionsOf(merged)).toEqual([
      { label: "Friend", value: "friend" },
      OTHER,
    ]);
  });

  it("adds Other after a recipe's own options override", () => {
    const merged = applyFieldOverrides(schoolSelect(), {
      options: [{ label: "Harrison College", value: "harrison-college" }],
      includeOther: true,
    } as FieldOverrides);

    expect(optionsOf(merged)).toEqual([
      { label: "Harrison College", value: "harrison-college" },
      OTHER,
    ]);
  });

  it("does not serve the flag itself", () => {
    const merged = applyFieldOverrides(schoolSelect(), {
      includeOther: true,
    } as FieldOverrides);

    expect(merged).not.toHaveProperty("includeOther");
  });

  it("does not change the primitive's own options array", () => {
    const registryField = schoolSelect();
    const shipped = optionsOf(registryField);

    applyFieldOverrides(registryField, {
      includeOther: true,
    } as FieldOverrides);

    expect(optionsOf(registryField)).toBe(shipped);
    expect(shipped).toHaveLength(2);
  });

  it("gives each field its own Other option object", () => {
    const first = optionsOf(
      applyFieldOverrides(schoolSelect(), {
        includeOther: true,
      } as FieldOverrides),
    );
    const second = optionsOf(
      applyFieldOverrides(schoolSelect(), {
        includeOther: true,
      } as FieldOverrides),
    );

    expect(first?.at(-1)).toEqual(OTHER);
    expect(first?.at(-1)).not.toBe(second?.at(-1));
  });

  it("ignores the flag on a field with no options list", () => {
    const merged = applyFieldOverrides(basePrimitive(), {
      includeOther: true,
    } as FieldOverrides);

    expect(merged).not.toHaveProperty("options");
    expect(merged).not.toHaveProperty("includeOther");
  });
});
