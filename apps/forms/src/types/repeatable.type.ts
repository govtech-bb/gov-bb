// Leaf types for repeatable-step configuration. Kept free of any back-edge to
// behavior-helper.type / renderer.type so both can import these without forming
// an import cycle (#1407).

type sourceStepId = string;

export interface RepeatableConfig {
  minRepeats: number;
  maxRepeats: number;
  // One id per entry, in submission order. A separate shared-values page
  // belongs only in formMeta.steps, never in this list.
  orderedStepIds: string[];
  // Read these answers from the base page when assembling each entry.
  sharedFieldIds: string[];
}

export type RepeatableStepSettings = Record<sourceStepId, RepeatableConfig>;
