import type { SubmissionValues } from "@govtech-bb/form-types";
import {
  buildSubmissionSections,
  summaryValueToText,
  type SummarySection,
  type SubmissionVisibility,
} from "@govtech-bb/submission-summary";
import type { ClientFormStep, RepeatableStepSettings } from "@forms/types";

/** Print the questions each applicant saw, in the same order as the MDA email. */
export function buildPrintedAnswers({
  steps,
  visibleFieldIdsByStep,
  values,
  repeatSettings,
}: {
  steps: ClientFormStep[];
  visibleFieldIdsByStep: Record<string, string[]>;
  values: SubmissionValues;
  repeatSettings: RepeatableStepSettings;
}): SummarySection[] {
  // The summary builder accepts a separate list of visible fields per entry.
  // A question shown for one child must not expose another child's answer.
  const activeFieldIds: SubmissionVisibility["activeFieldIds"] = {};
  for (const { stepId } of steps) {
    const visible = visibleFieldIdsByStep[stepId];
    if (!visible) continue;
    const group = repeatSettings[stepId];
    if (!group) {
      activeFieldIds[stepId] = visible;
      continue;
    }
    const shared = group.sharedFieldIds.filter((id) => visible.includes(id));
    activeFieldIds[stepId] = group.orderedStepIds.map((id) => [
      ...shared,
      ...(visibleFieldIdsByStep[id] ?? []),
    ]);
  }

  const sections = buildSubmissionSections({
    contract: {
      steps: steps.map((step) => ({ ...step, elements: step.fields })),
    },
    values,
    visibility: {
      activeStepIds: Object.keys(activeFieldIds),
      hiddenStepIds: [],
      activeFieldIds,
      hiddenFieldIds: {},
    },
  });

  // Only names, never storage keys, belong in the persisted printed copy.
  return sections.map((section) => ({
    ...section,
    fields: section.fields.map((field) => ({
      ...field,
      value: summaryValueToText(field.value),
    })),
  }));
}
