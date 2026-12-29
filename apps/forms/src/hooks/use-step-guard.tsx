import { useEffect, useCallback, useLayoutEffect, useRef } from "react";
import { shallow } from "@tanstack/react-store";
import { useNavigate } from "@tanstack/react-router";
import type { ClientFormStep, UseStepGuardProps } from "@forms/types";
import {
  getFirstIncompleteActiveStep,
  getReviewReturnStep,
  isStepAccessible,
  markStepCompleted,
} from "../lib/session-storage";

// Module-level so the default keeps a stable identity across renders.
const everyStepValid = () => true;

/**
 * Condition-aware step guard for multi-step form navigation.
 *
 * Accessibility rules enforced on every render:
 *  1. No step ID in URL            → redirect to first incomplete active step.
 *  2. Step ID not in activeSteps   → step was hidden by a condition change;
 *                                    redirect to first incomplete active step.
 *  3. Step ID in activeSteps but a
 *     preceding step is incomplete → URL manipulation / direct link;
 *                                    redirect to first incomplete active step.
 *  4. All preceding steps complete → user may stay on the requested step.
 *
 * Hidden/conditional steps are fully excluded from accessibility checks —
 * their completion records in session storage are retained but never used
 * to block or allow navigation while the step is not in activeSteps.
 */
export function useStepGuard({
  formId,
  activeSteps,
  currentStepId,
  returnToReview = false,
  isStepValid = everyStepValid,
}: UseStepGuardProps) {
  const navigate = useNavigate({ from: "/forms/$formId/" });

  // ─── Internal primitive: write the step ID into the URL ──────────────────
  // Arriving at the review, by any route, ends a change journey: dropping
  // `returnTo` here stops it riding along to the declaration (#2812).
  const navigateToStepId = useCallback(
    (stepId: string) => {
      void navigate({
        search: (prev: Record<string, unknown>) => ({
          ...prev,
          step: stepId,
          ...(stepId === "check-your-answers" && { returnTo: undefined }),
        }),
      });
    },
    [navigate],
  );

  // ─── Safe navigation by step ID ──────────────────────────────────────────
  /**
   * Navigate to `targetStepId` if it is accessible, otherwise redirect to
   * the first incomplete active step.
   *
   * @param targetStepId  The step the caller wants to navigate to.
   * @param stepsOverride Optional updated steps list — pass when the caller
   *                      has already computed a future version of activeSteps
   *                      (e.g. after inserting a repeatable step) so the check
   *                      runs against the correct set rather than the stale
   *                      memoised list.
   */
  const navigateToStep = useCallback(
    (targetStepId: string, stepsOverride?: ClientFormStep[]) => {
      const steps = stepsOverride ?? activeSteps;
      if (isStepAccessible(formId, targetStepId, steps)) {
        navigateToStepId(targetStepId);
        return;
      }
      // Target is not accessible — land on the first step the user still owes.
      const fallback =
        getFirstIncompleteActiveStep(formId, steps) ??
        steps[steps.length - 1] ??
        steps[0];
      if (fallback) navigateToStepId(fallback.stepId);
    },
    [formId, activeSteps, navigateToStepId],
  );

  // Continue can wait for an address lookup while answers change. Read the
  // path and validator from the same committed view when validation finishes.
  const latest = useRef({ activeSteps, isStepValid });
  useLayoutEffect(() => {
    latest.current = { activeSteps, isStepValid };
  }, [activeSteps, isStepValid]);

  // ─── Mark complete and advance to the next active step ───────────────────
  /**
   * Record `completedStepId` as done, then navigate to the immediately
   * following step in `stepsOverride ?? activeSteps`.
   *
   * @param completedStepId  The step the user just finished.
   * @param stepsOverride    Future-state steps list (same semantics as in
   *                         `navigateToStep`).
   */
  const completeAndContinue = useCallback(
    (completedStepId: string, stepsOverride?: ClientFormStep[]) => {
      // TODO: Validate current step before marking as completed and navigating to the next step
      markStepCompleted(formId, completedStepId);
      const steps = stepsOverride ?? latest.current.activeSteps;
      const currentIdx = steps.findIndex((s) => s.stepId === completedStepId);
      // Came from a Change link: skip the steps already answered and go back
      // to the review, stopping first anywhere the change left a gap (#2812).
      // Only a step before the review returns — the review and declaration
      // carry on as normal even if a stray `returnTo` is in the URL.
      // Validity is only judged ahead of the step just completed: the steps
      // up to it have passed the on-screen validators, and re-judging them
      // could bounce the applicant between two steps forever if the two
      // checks ever disagreed. Completion is still checked everywhere.
      const reviewIdx = steps.findIndex(
        (s) => s.stepId === "check-your-answers",
      );
      const returnStep =
        returnToReview &&
        currentIdx < reviewIdx &&
        getReviewReturnStep(
          formId,
          steps,
          (s) =>
            steps.indexOf(s) <= currentIdx || latest.current.isStepValid(s),
        );
      if (returnStep) {
        navigateToStepId(returnStep.stepId);
        return;
      }
      const nextStep = steps[currentIdx + 1];
      if (nextStep) navigateToStepId(nextStep.stepId);
    },
    [formId, returnToReview, navigateToStepId],
  );

  // Filtering hidden steps can produce a new array on every keystroke. Only
  // recheck access when the requested page or the path to it changes.
  const checkedPath = useRef<string[]>([]);
  useEffect(() => {
    const path = [formId, currentStepId, ...activeSteps.map((s) => s.stepId)];
    if (shallow(checkedPath.current, path)) return;
    checkedPath.current = path;
    if (activeSteps.length === 0) return;

    // Terminal step: completed-step records are cleared on a successful
    // submission, so its prerequisites no longer look complete. The renderer
    // gates this step on submissionState, so the guard must not bounce the
    // citizen off their confirmation here.
    if (currentStepId === "submission-confirmation") return;

    // Rule 1 — no step in URL
    if (!currentStepId) {
      const target =
        getFirstIncompleteActiveStep(formId, activeSteps) ??
        activeSteps[activeSteps.length - 1];
      navigateToStepId(target.stepId);
      return;
    }

    const stepIsActive = activeSteps.some((s) => s.stepId === currentStepId);

    // Rule 2 — step was hidden by a condition change
    if (!stepIsActive) {
      const target =
        getFirstIncompleteActiveStep(formId, activeSteps) ??
        activeSteps[activeSteps.length - 1];
      navigateToStepId(target.stepId);
      return;
    }

    // Rule 3 — step exists but is not yet reachable (URL manipulation)
    if (!isStepAccessible(formId, currentStepId, activeSteps)) {
      const target =
        getFirstIncompleteActiveStep(formId, activeSteps) ?? activeSteps[0];
      navigateToStepId(target.stepId);
    }
    // Rule 4 — all checks passed: user is on a valid, accessible step
  }, [currentStepId, activeSteps, formId, navigateToStepId]);

  // ─── Derived index — stable when URL and activeSteps are in sync ─────────
  /**
   * Index of currentStepId inside activeSteps.
   * Will be -1 during the brief moment before the guard effect redirects away
   * from a step that was conditionally removed — callers should guard against
   * this: `Math.max(0, currentIndex)`.
   */
  const currentIndex = activeSteps.findIndex((s) => s.stepId === currentStepId);

  return {
    navigateToStep,
    completeAndContinue,
    currentIndex,
  };
}
