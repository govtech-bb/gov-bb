import type {
  ClientFormStep,
  ClientServiceContract,
  ClientPrimitive,
  FieldValidationProperties,
} from "@forms/types";
import { valueIsEmpty } from "./validation-methods";
import type { EvaluatedFormView } from "./helpers/behavior-helper";
import { placeBeingLocated, ROUTING_COORDINATE } from "../api/geocode";
import { uploadBlock, uploadBlockCode } from "../api/files";
import {
  isChoiceField,
  validateDateField,
  validateField,
  validateFieldEntries,
} from "@govtech-bb/form-validation";
import {
  pickDateParts,
  type DateValueInput,
  type FieldValue,
  type Primitive,
} from "@govtech-bb/form-types";

export const buildDefaultValues = (
  contract: ClientServiceContract,
): Record<string, FieldValue> => {
  const defaults: Record<string, FieldValue> = {};
  for (const step of contract.steps) {
    for (const field of step.fields) {
      if (field.htmlType !== "content" && field.defaultValue) {
        defaults[field.id] = field.defaultValue;
      }
    }
  }
  return defaults;
};

const clientPrimitiveToPrimitive = (field: ClientPrimitive): Primitive => {
  return {
    // The shared validator keys everything by the bare `fieldId` and resolves
    // cross-field references via `referenceFieldId`, so the primitive must carry
    // the real `fieldId` (not the display `name`) for references to resolve.
    fieldId: field.fieldId,
    label: field.label,
    htmlType: field.htmlType,
    validations: field.validations,
    ...(field.dateParts && { dateParts: field.dateParts }),
    ...(field.options && { options: field.options }),
    // An accordion's options sit in its groups: without them every answer
    // would be refused as off the list (#3666).
    ...(field.groups && { groups: field.groups }),
  } as Primitive;
};

// optionalIf: when a field's condition matches, its `required` rule is relaxed
// (the field becomes optional) without affecting visibility — the field always
// renders. Clone the primitive without its `required` validation; all other
// (format) rules are preserved so they still fire when it is filled.
const stripRequired = (primitive: Primitive): Primitive => {
  if (!primitive.validations?.required) return primitive;
  const validations = { ...primitive.validations };
  delete validations.required;
  return { ...primitive, validations };
};

// Mirror of the shared validator's per-htmlType notion of "empty". When the app
// considers the current value empty (via `valueIsEmpty`), substitute the empty
// shape the shared `validateField` recognises so its required-first /
// empty-skip orchestration fires on exactly the values the local path treated
// as empty (e.g. a boolean-`false` checkbox or a blank number).
// Keep this aligned with `EMPTY_BY_TYPE` in
// `packages/form-validation/src/validate-field.ts`.
const SHARED_EMPTY_BY_TYPE: Record<string, unknown> = {
  number: undefined,
  checkbox: [],
  select: [],
  file: [],
};
const emptyForType = (htmlType: string): unknown =>
  htmlType in SHARED_EMPTY_BY_TYPE ? SHARED_EMPTY_BY_TYPE[htmlType] : "";

// Adapt the live current-field value for the shared validator: collapse
// "empty" values to the shared empty shape.
const adaptCurrentValue = (field: ClientPrimitive, value: unknown): unknown => {
  // Change and analytics need to distinguish incomplete dates from blanks.
  if (field.htmlType === "date") {
    return field.dateParts &&
      value &&
      typeof value === "object" &&
      !Array.isArray(value)
      ? pickDateParts(value as DateValueInput, field.dateParts)
      : value;
  }
  if (valueIsEmpty(value as FieldValue)) return emptyForType(field.htmlType);
  return value;
};

// Normalise only the field being validated. The other validators share the
// original answers and must not see this field's type-specific empty value.
const validationInput = (field: ClientPrimitive, view: EvaluatedFormView) => {
  const primitive = clientPrimitiveToPrimitive(field);
  const value = adaptCurrentValue(field, view.values[field.id]);
  const answers = view.answersByStep[field.stepId];
  const stepValues =
    answers && answers[field.fieldId] === value
      ? answers
      : { ...answers, [field.fieldId]: value };
  return {
    primitive: view.isFieldOptional(field)
      ? stripRequired(primitive)
      : primitive,
    value,
    stepValues,
    allValues:
      stepValues === answers
        ? view.answersByStep
        : { ...view.answersByStep, [field.stepId]: stepValues },
  };
};

// Reproduce the local error formatting the app relied on: de-duplicate
// messages, and strip the field name out of every error after the first (the
// first error keeps the full message). The shared runners emit the configured
// `error` strings verbatim, so user-facing wording is preserved.
const formatErrors = (errors: string[], fieldName: string): string[] => {
  const out: string[] = [];
  errors.forEach((msg, index) => {
    const formatted = index === 0 ? msg : msg.replace(fieldName, "");
    if (!out.includes(formatted)) out.push(formatted);
  });
  return out;
};

// An address that routes the application must be located — picked from the
// suggestions or placed on the map, which writes its coordinate — not just
// typed: a typed address the lookup cannot find may not exist. Shared by the
// field's validator and collectStepErrorCodes, so the screen and analytics
// judge it the same way (#3400).
const addressNotLocated = (
  field: ClientPrimitive,
  value: unknown,
  values: Record<string, unknown> | undefined,
): boolean => {
  const coordinatesFieldId = field.geocodeTargets?.coordinatesFieldId;
  if (field.htmlType !== "address-lookup" || !coordinatesFieldId) return false;
  if (typeof value !== "string" || !value.trim()) return false;
  const coordinatesId = `${field.id.slice(0, field.id.length - field.fieldId.length)}${coordinatesFieldId}`;
  const coordinate = values?.[coordinatesId];
  return !(
    typeof coordinate === "string" && ROUTING_COORDINATE.test(coordinate)
  );
};

type ReadView = (values: Record<string, unknown>) => EvaluatedFormView;

export const buildFieldValidationProperties = (
  field: ClientPrimitive,
  readView: ReadView,
): FieldValidationProperties => {
  const properties = buildRuleValidationProperties(field, readView);
  if (field.htmlType === "file") {
    // A file still uploading, or refused, isn't a value yet: say why Continue
    // has to wait before judging the value itself (#2940).
    return {
      ...properties,
      onDynamic(input) {
        const blocked = uploadBlock(field.id);
        return blocked ? [blocked] : properties.onDynamic?.(input);
      },
    };
  }
  if (
    field.htmlType !== "address-lookup" ||
    !field.geocodeTargets?.coordinatesFieldId
  ) {
    return properties;
  }

  const notLocated = (
    input: Parameters<NonNullable<FieldValidationProperties["onDynamic"]>>[0],
  ) =>
    addressNotLocated(
      field,
      input.value,
      input.fieldApi?.form?.state?.values as Record<string, unknown>,
    )
      ? ["Choose the address from the list, or find it on the map"]
      : undefined;
  return {
    ...properties,
    onDynamic(input) {
      const errors = properties.onDynamic?.(input);
      if (errors) return errors;
      // A pick whose coordinate is on its way is judged once it arrives.
      if (placeBeingLocated(field.id)) return undefined;
      return notLocated(input);
    },
    async onDynamicAsync(input) {
      const pending = placeBeingLocated(field.id);
      if (!pending) return undefined;
      await pending;
      return notLocated(input);
    },
  };
};

const buildRuleValidationProperties = (
  field: ClientPrimitive,
  readView: ReadView,
): FieldValidationProperties => {
  // A parish filled from a located address is read-only: the address field
  // already refuses an address that is not located, so it has nothing to check.
  if (field.filledByAddressLookup) {
    return {
      onDynamic(_input) {
        return undefined;
      },
    };
  }

  // The show-hide toggle stores a boolean (open/closed state) and never has its
  // own validation rules; a content element carries no submission value at
  // all. Choice and configured date fields must still check their shape even
  // without an authored validation rule.
  if (
    field.htmlType === "show-hide" ||
    field.htmlType === "content" ||
    (!field.validations && !field.dateParts && !isChoiceField(field.htmlType))
  ) {
    return {
      onDynamic(_input) {
        return undefined;
      },
    };
  }

  return {
    onDynamic({ value, fieldApi }) {
      // The live input can be one edit ahead of the form store.
      const values = fieldApi?.form?.state?.values ?? {};
      const view = readView(
        values[field.id] === value ? values : { ...values, [field.id]: value },
      );
      const input = validationInput(field, view);
      if (field.htmlType === "date") {
        const dateError = validateDateField(
          input.primitive,
          input.value,
          input.allValues,
          input.stepValues,
        );
        return dateError ? [dateError] : undefined;
      }
      if (valueIsEmpty(value as FieldValue) === undefined) return undefined;
      const errors = validateField(
        input.primitive,
        input.value,
        input.allValues,
        input.stepValues,
      );
      if (errors.length === 0) return undefined;
      return formatErrors(errors, field.name);
    },
  };
};

/** Stable reason codes for the fields that failed on screen or on return from Change. */
export const collectStepErrorCodes = (
  fields: ClientPrimitive[],
  view: EvaluatedFormView,
): { fieldId: string; codes: string[] }[] => {
  const out: { fieldId: string; codes: string[] }[] = [];
  for (const field of fields) {
    // An upload that stopped Continue is the reason, as on screen — even on a
    // file field with no rules of its own (#2940).
    const blocked = field.htmlType === "file" && uploadBlockCode(field.id);
    if (blocked) {
      out.push({ fieldId: field.fieldId, codes: [blocked] });
      continue;
    }
    if (field.htmlType === "show-hide" || field.htmlType === "content")
      continue;
    const codes =
      field.validations || field.dateParts || isChoiceField(field.htmlType)
        ? ruleCodes(field, view)
        : [];
    // The address gate, judged as on screen: after the field's own rules, and
    // not while a picked place is still being located (#3400).
    if (
      codes.length === 0 &&
      !placeBeingLocated(field.id) &&
      addressNotLocated(field, view.values[field.id], view.values)
    ) {
      codes.push("addressNotLocated");
    }
    if (codes.length > 0) out.push({ fieldId: field.fieldId, codes });
  }
  return out;
};

const ruleCodes = (
  field: ClientPrimitive,
  view: EvaluatedFormView,
): string[] => {
  const { primitive, value, allValues, stepValues } = validationInput(
    field,
    view,
  );
  return validateFieldEntries(primitive, value, allValues, stepValues).map(
    (e) => e.code,
  );
};

// Whether a step the applicant is NOT on still passes validation, for the
// return from a Change on check-your-answers (#2812, ADR 0130).
// form.validateField only runs validators on mounted fields, so this judges
// the step's visible fields directly — the visibility filter matters: a hidden
// required field must not count. Repeatable steps are still trusted on
// completion alone (#2932).
export const stepPassesValidation = (
  step: ClientFormStep,
  view: EvaluatedFormView,
): boolean => {
  if (step.behaviours?.some((b) => b.type === "repeatable")) return true;
  return collectStepErrorCodes(view.visibleFields(step), view).length === 0;
};
