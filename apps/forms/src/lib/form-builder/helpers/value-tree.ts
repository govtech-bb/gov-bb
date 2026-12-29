import { stepFieldIdConcactenator } from "../field-mapper";

// Client form state is keyed by the composite `field.id` (`stepId_fieldId`),
// while the shared conditional/validation evaluators key by stepId →
// bare-fieldId. Split a composite id back into its parts using the same
// last-separator convention the rest of the app uses (`getStepIdFromFieldName`,
// `splitCompositeId` in `validation-builder`): the field id never contains the
// separator, the step id may.
export const splitCompositeId = (
  compositeId: string,
): { stepId: string; fieldId: string } => {
  const idx = compositeId.lastIndexOf(stepFieldIdConcactenator);
  if (idx <= 0) return { stepId: "", fieldId: compositeId };
  return {
    stepId: compositeId.slice(0, idx),
    fieldId: compositeId.slice(idx + stepFieldIdConcactenator.length),
  };
};

// Repeats are still separate pages here. Only submission folds them into arrays.
export const buildStepScopedValues = (
  formValues: Record<string, unknown>,
): Record<string, Record<string, unknown>> => {
  const tree: Record<string, Record<string, unknown>> = {};
  for (const [compositeId, value] of Object.entries(formValues)) {
    const { stepId, fieldId } = splitCompositeId(compositeId);
    (tree[stepId] ??= {})[fieldId] = value;
  }
  return tree;
};
