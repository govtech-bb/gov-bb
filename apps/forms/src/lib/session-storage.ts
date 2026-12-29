import type { FormValues, SubmissionState } from "@forms/types";

function stripNonSerializableValues(value: unknown): unknown {
  if (typeof File !== "undefined" && value instanceof File) {
    return undefined;
  }

  if (typeof Blob !== "undefined" && value instanceof Blob) {
    return undefined;
  }

  if (Array.isArray(value)) {
    return value
      .map((entry) => stripNonSerializableValues(entry))
      .filter((entry) => entry !== undefined);
  }

  if (value && typeof value === "object") {
    const entries: [string, unknown][] = [];

    for (const [key, nestedValue] of Object.entries(
      value as Record<string, unknown>,
    )) {
      const sanitizedValue = stripNonSerializableValues(nestedValue);

      if (sanitizedValue !== undefined) {
        entries.push([key, sanitizedValue]);
      }
    }

    return Object.fromEntries(entries);
  }

  return value;
}

// Store form data in session storage
export function storeFormData(formId: string, data: FormValues) {
  sessionStorage.setItem(
    `formData_${formId}`,
    JSON.stringify(stripNonSerializableValues(data)),
  );
}

// Retrieve form data from session storage
export function getFormData(formId: string) {
  const data = sessionStorage.getItem(`formData_${formId}`);
  return data ? JSON.parse(data) : null;
}

export function storeRepeatCounts(
  formId: string,
  counts: Record<string, number>,
) {
  sessionStorage.setItem(`repeatCounts_${formId}`, JSON.stringify(counts));
}

export function getRepeatCounts(formId: string): Record<string, number> {
  const counts = sessionStorage.getItem(`repeatCounts_${formId}`);
  return counts ? JSON.parse(counts) : {};
}

// Clear a form's persisted progress (field values, repeat counts and completed steps).
// Note: this deliberately does NOT touch the persisted submissionState — it is
// called on submit success, and the committed outcome must survive so a refresh
// on the confirmation step can still render it. See clearSubmissionState.
export function clearFormState(formId: string) {
  sessionStorage.removeItem(`formData_${formId}`);
  sessionStorage.removeItem(`repeatCounts_${formId}`);
  sessionStorage.removeItem(`completedSteps_${formId}`);
}

// The submission outcome lives in React state, which is lost on a browser
// refresh. Persisting it lets the confirmation step re-render after a reload
// instead of bouncing the citizen back to check-your-answers.
export function storeSubmissionState(formId: string, state: SubmissionState) {
  sessionStorage.setItem(`submissionState_${formId}`, JSON.stringify(state));
}

export function getSubmissionState(formId: string): SubmissionState | null {
  const raw = sessionStorage.getItem(`submissionState_${formId}`);
  return raw ? JSON.parse(raw) : null;
}

export function clearSubmissionState(formId: string) {
  sessionStorage.removeItem(`submissionState_${formId}`);
}

// Get completed steps from session storage
export function getCompletedSteps(formId: string): string[] {
  const steps = sessionStorage.getItem(`completedSteps_${formId}`);
  return steps ? JSON.parse(steps) : [];
}

// Mark a step as completed in session storage
export function markStepCompleted(formId: string, stepId: string) {
  const completedSteps = getCompletedSteps(formId);
  if (!completedSteps.includes(stepId)) {
    completedSteps.push(stepId);
    sessionStorage.setItem(
      `completedSteps_${formId}`,
      JSON.stringify(completedSteps),
    );
  }
}

// Forget steps that no longer exist — removed repeat instances, whose ids are
// reused by count when the applicant adds another again (#2812).
export function unmarkStepsCompleted(formId: string, stepIds: string[]) {
  if (stepIds.length === 0) return;
  const remaining = getCompletedSteps(formId).filter(
    (id) => !stepIds.includes(id),
  );
  sessionStorage.setItem(`completedSteps_${formId}`, JSON.stringify(remaining));
}

/**
 * Returns the first step in `activeSteps` that has not yet been completed.
 *
 * Only the steps currently visible (condition-filtered) are considered —
 * hidden steps are not blocking, regardless of their stored completion state.
 * Returns null when every active step is already completed.
 */
export function getFirstIncompleteActiveStep(
  formId: string,
  activeSteps: { stepId: string }[],
): { stepId: string } | null {
  const completedSteps = getCompletedSteps(formId);
  return activeSteps.find((s) => !completedSteps.includes(s.stepId)) ?? null;
}

/**
 * Where Continue goes when the applicant arrived from a Change link on
 * check-your-answers (#2812): the first step before the review that still
 * needs them, otherwise the review itself.
 *
 * A step needs them when it is not completed (newly revealed by the change)
 * or when `isStepValid` rejects it — a cross-step condition can make a field
 * on an already-completed step required, which completion records can't see.
 *
 * The scan stops at the review: Continue on the review marks it completed, so
 * `getFirstIncompleteActiveStep` would carry on to the declaration.
 * Returns null only if there is no check-your-answers step.
 */
export function getReviewReturnStep<T extends { stepId: string }>(
  formId: string,
  activeSteps: T[],
  isStepValid: (step: T) => boolean,
): T | null {
  const completedSteps = getCompletedSteps(formId);
  for (const step of activeSteps) {
    if (step.stepId === "check-your-answers") return step;
    if (!completedSteps.includes(step.stepId) || !isStepValid(step)) {
      return step;
    }
  }
  return null;
}

// Duration tracking: stamp the start at form-start so form-submit can report
// elapsed seconds (legacy-parity duration_seconds).
export function persistFormStartTime(formId: string) {
  sessionStorage.setItem(`formStart_${formId}`, String(Date.now()));
}

export function getFormStartTime(formId: string): number | null {
  const raw = sessionStorage.getItem(`formStart_${formId}`);
  return raw ? Number(raw) : null;
}

export function clearFormStartTime(formId: string) {
  sessionStorage.removeItem(`formStart_${formId}`);
}

/**
 * Returns true when every step that precedes `targetStepId` inside
 * `activeSteps` has already been completed.
 *
 * This is the single source of truth for "can the user navigate here?":
 * - Step is not in activeSteps → false (hidden by condition, not reachable)
 * - Step is first in activeSteps → true (no prerequisites)
 * - All steps before it are completed → true
 * - Any step before it is incomplete → false
 */
export function isStepAccessible(
  formId: string,
  targetStepId: string,
  activeSteps: { stepId: string }[],
): boolean {
  const completedSteps = getCompletedSteps(formId);
  for (const step of activeSteps) {
    if (step.stepId === targetStepId) return true; // reached target: all preceding steps were complete
    if (!completedSteps.includes(step.stepId)) return false; // preceding step not complete
  }
  return false; // targetStepId not found in activeSteps
}
