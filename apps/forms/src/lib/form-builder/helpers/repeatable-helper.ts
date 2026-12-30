import type {
  ClientFormStep,
  ClientPrimitive,
  RepeatableConfig,
  RepeatableStepSettings,
} from "@forms/types";
import type { RepeatableBehaviour } from "@govtech-bb/form-types";
import { getFullFieldId } from "../field-mapper";
import { splitCompositeId } from "./value-tree";

// #771: min/max are 1-based totals. Legacy recipes may carry min: 0 (old
// "base step only" semantics — renders identically to min: 1), a missing
// max ("unlimited"), or junk; normalise once so the branch logic only ever
// sees min >= 1 and a usable cap.
export const getEffectiveRepeatBounds = (
  behaviour: RepeatableBehaviour,
): { min: number; max: number } => {
  const min = Math.max(1, Math.floor(behaviour.min) || 1);
  const max =
    Math.floor(behaviour.max) >= min ? Math.floor(behaviour.max) : Infinity;
  return { min, max };
};

export const repeatStepConcactenator = "~";

export const getRepeatStepId = (
  stepId: string,
  repeatStepCount: number,
): string => `${stepId}${repeatStepConcactenator}${repeatStepCount}`;

export const getRepeatStepCount = (stepId: string): number | undefined => {
  const parts = stepId.split(repeatStepConcactenator);
  if (parts.length <= 1) return 0;
  const count = Number(parts[parts.length - 1]);
  return isNaN(count) ? undefined : count;
};

const sharedFields = (step: ClientFormStep) =>
  step.behaviours?.find((b) => b.type === "sharedFields")?.fieldIds ?? [];

// A group with shared fields uses the base page for those answers and starts
// its entries at ~1. Otherwise the base page is itself the first entry.
function entryId(base: string, index: number, shared: boolean) {
  const suffix = shared ? index + 1 : index;
  return suffix === 0 ? base : getRepeatStepId(base, suffix);
}

/** Restore consecutive entries, including drafts saved before counts were stored. */
export function restoreRepeatCounts(
  definitions: ClientFormStep[],
  values: Record<string, unknown>,
  openedCounts: Record<string, number> = {},
): Record<string, number> {
  const saved = new Set(
    Object.keys(values).map((id) => splitCompositeId(id).stepId),
  );
  const counts: Record<string, number> = {};
  for (const step of definitions) {
    const repeat = step.behaviours?.find((b) => b.type === "repeatable");
    if (!repeat) continue;
    const { min, max } = getEffectiveRepeatBounds(repeat);
    const shared = sharedFields(step).length > 0;
    let count = min;
    while (count < max && saved.has(entryId(step.stepId, count, shared)))
      count++;
    // Only the last page opened by Continue can still have no draft keys.
    // A saved Yes alone may just be an edit to an already completed entry.
    if (count < max && openedCounts[step.stepId] === count + 1) count++;
    counts[step.stepId] = count;
  }
  return counts;
}

/** Yes keeps an existing successor or adds one. No drops later entries. */
export function nextRepeatCount(
  config: RepeatableConfig,
  stepId: string,
  answer: "yes" | "no",
): number {
  const { orderedStepIds, minRepeats, maxRepeats } = config;
  const index = orderedStepIds.indexOf(stepId);
  if (index < 0) return orderedStepIds.length;
  return answer === "yes"
    ? Math.min(maxRepeats, Math.max(orderedStepIds.length, index + 2))
    : Math.max(minRepeats, index + 1);
}

/** Derive the navigation pages and submission order without editing the cached definition. */
export function buildRepeatPages(
  definitions: ClientFormStep[],
  counts: Record<string, number> = {},
) {
  const repeatSettings: RepeatableStepSettings = {};
  const steps = definitions.flatMap((step) => {
    const repeat = step.behaviours?.find((b) => b.type === "repeatable");
    if (!repeat || getRepeatStepCount(step.stepId) !== 0) return [step];

    const { min, max } = getEffectiveRepeatBounds(repeat);
    const base = step.stepId;
    const sharedFieldIds = sharedFields(step);
    const shared = sharedFieldIds.length > 0;
    const count = Math.max(min, Math.min(counts[base] ?? min, max));
    const orderedStepIds = Array.from({ length: count }, (_, index) =>
      entryId(base, index, shared),
    );
    repeatSettings[base] = {
      minRepeats: min,
      maxRepeats: max,
      orderedStepIds,
      sharedFieldIds,
    };

    const entryFields = step.fields.filter(
      (f) => !sharedFieldIds.includes(f.fieldId),
    );
    // Extra entries follow the last required page. A rule explicitly pointing
    // to a different page (such as the first of two required entries) stays there.
    const sourceStepId = orderedStepIds[min - 1];
    const pages = orderedStepIds.map((stepId, index) => {
      const fields: ClientPrimitive[] = entryFields.map((field) => ({
        ...field,
        stepId,
        id: getFullFieldId(stepId, field.fieldId),
        behaviours: field.behaviours?.map((b) =>
          (b.type === "fieldConditionalOn" || b.type === "optionalIf") &&
          (!b.targetStepId || b.targetStepId === sourceStepId)
            ? {
                ...b,
                targetStepId: sharedFieldIds.includes(b.targetFieldId)
                  ? base
                  : stepId,
              }
            : b,
        ),
      }));
      if (index >= min - 1 && index < max - 1) {
        fields.push(
          generateRepeatableAddAnotherField(stepId, repeat.addAnotherLabel),
        );
      }
      return { ...step, stepId, fields };
    });
    if (shared) {
      pages.unshift({
        ...step,
        fields: step.fields.filter((f) => sharedFieldIds.includes(f.fieldId)),
      });
    }
    return pages;
  });
  return { steps, repeatSettings };
}

export const generateRepeatableAddAnotherField = (
  stepId: string,
  label?: string,
): ClientPrimitive => ({
  id: getFullFieldId(stepId, "addAnother"),
  fieldId: "addAnother",
  stepId,
  name: "Add Another",
  label: label ?? "Add another?",
  htmlType: "radio",
  disabled: false,
  hidden: false,
  options: [
    { label: "Yes", value: "yes" },
    { label: "No", value: "no" },
  ],
  validations: {
    required: {
      value: true,
      error: "This question is required",
    },
  },
});

// #801: the first entry is never marked, so a lone entry renders as before.
export type RepeatInstanceMarker = {
  text: string;
  hasLabel: boolean;
};

export const getInstanceMarker = (
  step: ClientFormStep,
): RepeatInstanceMarker | undefined => {
  const count = getRepeatStepCount(step.stepId);
  if (!count) return undefined;
  const displayNumber = sharedFields(step).length ? count : count + 1;
  if (displayNumber <= 1) return undefined;

  const label = step.behaviours?.find(
    (b) => b.type === "repeatable",
  )?.instanceLabel;
  return label
    ? { text: `${label} ${displayNumber}`, hasLabel: true }
    : { text: `${displayNumber}`, hasLabel: false };
};
