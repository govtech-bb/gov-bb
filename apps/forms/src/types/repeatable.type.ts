// Leaf types for repeatable-step configuration. Kept free of any back-edge to
// behavior-helper.type / renderer.type so both can import these without forming
// an import cycle (#1407).

import type { FormValues } from "./field-mapper.type";

type sourceStepId = string;
type stepId = string;

export interface RepeatableConfig {
  minRepeats: number;
  maxRepeats: number;
  stepData: Record<stepId, FormValues>;
  // One id per entry, in submission order. A separate shared-values page
  // belongs only in formMeta.steps, never in this list.
  orderedStepIds: string[];
  // Answers collected once and included with each entry.
  sharedData?: FormValues;
}

export type RepeatableStepSettings = Record<sourceStepId, RepeatableConfig>;
