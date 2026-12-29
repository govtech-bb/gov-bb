import type {
  ClientFormStep,
  ClientPrimitive,
  RepeatableStepSettings,
} from "@forms/types";
import {
  evaluateFormConditions,
  resolveFieldHint,
  resolveFieldLabel,
  resolveStepTitle,
  type ConditionStep,
} from "@govtech-bb/form-conditions";
import { pickDateParts, type DateInputParts } from "@govtech-bb/form-types";
import { buildStepScopedValues } from "./value-tree";

// The browser has already expanded repeats into separate pages (`step~N`).
// An unqualified condition reads from the field's own page.
const toConditionSteps = (steps: ClientFormStep[]): ConditionStep[] =>
  steps.map((step) => ({
    stepId: step.stepId,
    behaviours: step.behaviours?.filter((b) => b.type !== "repeatable"),
    elements: step.fields.map((field) => ({
      fieldId: field.fieldId,
      isHidden: field.hidden,
      behaviours: field.behaviours?.map((b) =>
        (b.type === "fieldConditionalOn" || b.type === "optionalIf") &&
        !b.targetStepId
          ? { ...b, targetStepId: field.stepId }
          : b,
      ),
    })),
  }));

/** One condition walk for a snapshot of the live steps and answers (ADRs 0067 and 0141). */
export function evaluateFormView(
  steps: ClientFormStep[],
  values: Record<string, unknown>,
) {
  const answersByStep = buildStepScopedValues(values);
  // Old drafts may contain finer date parts. References must see the same
  // parts as the submission, without changing the original answers.
  for (const { stepId, fields } of steps) {
    const answers = answersByStep[stepId];
    if (!answers) continue;
    for (const { fieldId, dateParts } of fields) {
      if (!dateParts) continue;
      const value = answers[fieldId];
      if (value && typeof value === "object" && !Array.isArray(value)) {
        answers[fieldId] = pickDateParts(value, dateParts);
      }
    }
  }
  const {
    hiddenStepIds,
    activeFieldsByInstance,
    optionalFieldsByInstance,
    visibleValues,
  } = evaluateFormConditions({ steps: toConditionSteps(steps) }, answersByStep);
  const isFieldVisible = (field: ClientPrimitive) =>
    activeFieldsByInstance.get(field.stepId)?.[0]?.has(field.fieldId) ?? false;

  return {
    steps,
    values,
    answersByStep,
    visibleValues,
    // Navigation needs the original step objects to insert and remove repeats.
    visibleSteps: hiddenStepIds.size
      ? steps.filter((step) => !hiddenStepIds.has(step.stepId))
      : steps,
    visibleFields: (step: ClientFormStep) => step.fields.filter(isFieldVisible),
    // The payload and printed copy need opposite sides of the same decision.
    // A hidden repeat must not contribute even an empty entry.
    submissionFields(repeats: RepeatableStepSettings) {
      const hiddenFields: ClientPrimitive[] = [];
      const datePartsById: Record<string, DateInputParts> = {};
      const visibleFieldIdsByStep: Record<string, string[]> = {};
      const visibleRepeats: RepeatableStepSettings = {};
      for (const step of steps) {
        const id = step.stepId;
        const active = activeFieldsByInstance.get(id)?.[0];
        if (active) {
          visibleFieldIdsByStep[id] = [...active];
          if (repeats[id]) visibleRepeats[id] = repeats[id];
        }
        for (const field of step.fields) {
          if (!active?.has(field.fieldId)) hiddenFields.push(field);
          else if (field.dateParts) datePartsById[field.id] = field.dateParts;
        }
      }
      return {
        hiddenFields,
        visibleFieldIdsByStep,
        visibleRepeats,
        datePartsById,
      };
    },
    // optionalIf is judged at the field's turn, not against the final visible values.
    isFieldOptional: (field: ClientPrimitive) =>
      optionalFieldsByInstance.get(field.stepId)?.[0]?.has(field.fieldId) ??
      false,
    title: (step: ClientFormStep) => resolveStepTitle(step, visibleValues),
    // Keep the full field list for grouping nested reveals. Only the display
    // copy changes; a hidden answer remains in the form if its field returns.
    displayField(field: ClientPrimitive): ClientPrimitive {
      if (!isFieldVisible(field)) return { ...field, hidden: true };
      if (!field.conditionalLabel?.length && !field.conditionalHint?.length)
        return field;
      return {
        ...field,
        label: resolveFieldLabel(field, visibleValues),
        hint: resolveFieldHint(field, visibleValues),
      };
    },
  };
}

export type EvaluatedFormView = ReturnType<typeof evaluateFormView>;
