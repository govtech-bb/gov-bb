/**
 * A condition must target a step or field that comes before what it controls,
 * except an `optionalIf` on a later field in its own step that can't be hidden
 * while the field it relaxes shows. ADR 0141 says why.
 *
 * Checked on the hydrated recipe, so fields a block expands into are in order.
 * A ref this script can't resolve (a custom component lives in the database)
 * keeps its place, with the field id and conditions the recipe sets on it.
 * Anything set only in the component itself isn't seen.
 *
 * Returns human-readable error strings (empty when clean).
 */
import { isDeepStrictEqual } from "node:util";
import {
  getCatalog,
  getRegistryItem,
  hydrateForm,
} from "@govtech-bb/form-builder";
import type {
  Behaviour,
  Condition,
  ServiceContractRecipe,
} from "@govtech-bb/form-types";

const CONDITION_TYPES = new Set([
  "stepConditionalOn",
  "fieldConditionalOn",
  "optionalIf",
]);

const conditionsOf = (
  behaviours: Behaviour[] | undefined,
): Array<Behaviour & Condition> =>
  (behaviours ?? []).filter((b): b is Behaviour & Condition =>
    CONDITION_TYPES.has(b.type),
  );

const visibilityOf = (el: { behaviours?: Behaviour[] }) =>
  conditionsOf(el.behaviours).filter((b) => b.type === "fieldConditionalOn");

export function checkConditionsTargetEarlier(
  recipe: ServiceContractRecipe,
  relative: string,
): string[] {
  const catalog = getCatalog();
  const { steps } = hydrateForm(
    {
      ...recipe,
      steps: recipe.steps.map((step) => ({
        ...step,
        elements: step.elements.map((el) =>
          getRegistryItem(el.ref, catalog)
            ? el
            : {
                ref: "components/generic-text",
                overrides: { fieldId: el.ref, ...el.overrides },
              },
        ),
      })),
    },
    catalog,
  );

  const stepIndex = new Map(steps.map((s, i) => [s.stepId, i]));
  const fieldIndex = (stepAt: number, fieldId: string): number =>
    steps[stepAt].elements.findIndex((el) => el.fieldId === fieldId);

  // Where the walk would read the target from, as [step, field] positions. A
  // field position of -1 means the step has no such field.
  const targetsOf = (
    c: Condition,
    ownStep: number,
  ): Array<[number, number]> => {
    if (c.targetStepId !== undefined) {
      const at = stepIndex.get(c.targetStepId);
      return at === undefined ? [] : [[at, fieldIndex(at, c.targetFieldId)]];
    }
    // With no targetStepId, a field condition reads its own step's answer
    // first, then any other non-repeatable step that has the field.
    const local = fieldIndex(ownStep, c.targetFieldId);
    if (local >= 0) return [[ownStep, local]];
    return steps.flatMap((step, at): Array<[number, number]> => {
      const field = fieldIndex(at, c.targetFieldId);
      const repeatable = step.behaviours?.some((b) => b.type === "repeatable");
      return field >= 0 && !repeatable ? [[at, field]] : [];
    });
  };

  const errors: string[] = [];
  const report = (
    where: string,
    c: Behaviour & Condition,
    target: [number, number],
  ) => {
    const [step, field] = target;
    const targetName =
      field >= 0
        ? `${steps[step].stepId}.${steps[step].elements[field].fieldId}`
        : steps[step].stepId;
    errors.push(
      `${relative}: ${where} has the condition ${c.type}, which reads ${targetName}. A condition can only read a step or field that comes before it (ADR 0141)`,
    );
  };

  // A condition that names no step reads its own step's field first, so it is
  // the same condition as one that names that step. A repeatable step is left
  // alone: there, naming the step reads the first instance only.
  const scoped = (c: Condition, ownStep: number): Condition =>
    c.targetStepId === undefined &&
    fieldIndex(ownStep, c.targetFieldId) >= 0 &&
    !steps[ownStep].behaviours?.some((b) => b.type === "repeatable")
      ? { ...c, targetStepId: steps[ownStep].stepId }
      : c;

  // Whether a later field in the same step shows whenever `el` does, so its
  // answer can't be a hidden one when `el`'s optionalIf reads it.
  const showsWith = (
    ownStep: number,
    el: { behaviours?: Behaviour[] },
    target: { behaviours?: Behaviour[]; isHidden?: boolean },
  ): boolean =>
    target.isHidden !== true &&
    visibilityOf(target).every((t) =>
      visibilityOf(el).some((own) =>
        isDeepStrictEqual(scoped(own, ownStep), scoped(t, ownStep)),
      ),
    );

  steps.forEach((step, s) => {
    for (const c of conditionsOf(step.behaviours)) {
      // A step's condition is judged before any of its own fields.
      const later = targetsOf(c, s).find(([at]) => at >= s);
      if (later) report(step.stepId, c, later);
    }
    step.elements.forEach((el, f) => {
      for (const c of conditionsOf(el.behaviours)) {
        const later = targetsOf(c, s).find(
          ([at, field]) =>
            at > s ||
            (at === s &&
              field >= f &&
              !(
                c.type === "optionalIf" &&
                field > f &&
                showsWith(s, el, step.elements[field])
              )),
        );
        if (later) report(`${step.stepId}.${el.fieldId}`, c, later);
      }
    });
  });
  return errors;
}
