import type { Primitive, FieldOverrides } from "./primitive.type";
import { shallowMergeDefined } from "./merge";

/**
 * Merge `FieldOverrides` onto a `Primitive`: top-level keys are shallow-spread
 * (override wins), but `validations` and `ui` are deep-merged so an override
 * that restates one key does not drop the primitive's other shipped keys.
 *
 * This is the SINGLE source of recipe override-merge semantics, called by the
 * api's hydrator (apps/api/src/registry/hydrate-form.ts). A wholesale spread
 * here previously regressed `validations` (#371) and `ui` (#789).
 */
export function applyFieldOverrides(
  primitive: Primitive,
  overrides: FieldOverrides,
): Primitive {
  const {
    validations: baseValidations,
    ui: baseUi,
    ...restPrimitive
  } = primitive;
  const {
    validations: overrideValidations,
    ui: overrideUi,
    includeOther,
    ...restOverrides
  } = overrides;

  const mergedValidations = shallowMergeDefined(
    baseValidations,
    overrideValidations,
  );
  const mergedUi = shallowMergeDefined(baseUi, overrideUi);
  const merged = {
    ...restPrimitive,
    ...restOverrides,
    ...(mergedValidations !== undefined
      ? { validations: mergedValidations }
      : {}),
    ...(mergedUi !== undefined ? { ui: mergedUi } : {}),
  } as Primitive;
  return includeOther ? withOther(merged) : merged;
}

const OTHER = { label: "Other", value: "other" };

// "Other" goes last, in a new array and as a new object: the options may still
// be the registry's shared list, and a shared "Other" would carry any in-place
// change into every later request. A field with no options list (a text field,
// or an accordion, whose options sit in `groups`) is returned as it is.
function withOther(field: Primitive): Primitive {
  if (!("options" in field) || !Array.isArray(field.options)) return field;
  if (field.options.some((option) => option.value === OTHER.value))
    return field;
  return { ...field, options: [...field.options, { ...OTHER }] } as Primitive;
}
