export interface RepeatableConfig {
  minRepeats: number;
  maxRepeats: number;
  // One id per entry, in submission order. A separate shared-values page
  // belongs only in navigation, never in this list.
  orderedStepIds: string[];
  // Read these answers from the base page when assembling each entry.
  sharedFieldIds: string[];
}

export type RepeatableStepSettings = Record<string, RepeatableConfig>;
