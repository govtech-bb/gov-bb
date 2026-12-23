/**
 * An emergency contact step must show the registry's example telephone number
 * at least once (#4439). The agreed rule (#4201): the emergency number says
 * only "Make sure this number can receive phone calls." when another phone on
 * the step shows the example, and that sentence plus the example when none
 * does. An override replaces the registry hint, so adding the sentence alone
 * silently drops the example.
 *
 * Checked on the hydrated recipe, because a hint can come from the registry:
 * `blocks/emergency-contact-details` ships the short hint on `telephone` and
 * relies on `home-telephone` for the example, so hiding `home-telephone` loses
 * it. Show/hide conditions are ignored.
 *
 * Returns human-readable error strings (empty when clean).
 */
import { getCatalog, hydrateForm } from "@govtech-bb/form-builder";
import type { ServiceContractRecipe } from "@govtech-bb/form-types";
import { BUILTIN_REGISTRY } from "@govtech-bb/registry";

const EMERGENCY_BLOCK = "blocks/emergency-contact-details";

// Every telephone component ships this hint (telephone-pattern.spec.ts).
const { hint: EXAMPLE } = BUILTIN_REGISTRY["components/telephone"] as {
  hint: string;
};

export function checkEmergencyPhoneShowsExample(
  recipe: ServiceContractRecipe,
  relative: string,
): string[] {
  let steps;
  try {
    steps = hydrateForm(recipe, getCatalog()).steps;
  } catch {
    // An unresolvable ref; checkRegistryRefsResolve reports it.
    return [];
  }

  const emergencyStepIds = new Set(
    recipe.steps
      .filter(
        (step) =>
          step.stepId.startsWith("emergency") ||
          step.elements.some((el) => el.ref === EMERGENCY_BLOCK),
      )
      .map((step) => step.stepId),
  );

  const errors: string[] = [];
  for (const step of steps) {
    if (!emergencyStepIds.has(step.stepId)) continue;
    const phones = step.elements.filter(
      (el) => el.htmlType === "tel" && !el.isHidden,
    );
    if (phones.length === 0) continue;
    if (phones.some((el) => el.hint?.endsWith(EXAMPLE))) continue;
    errors.push(
      `${relative}: step ${step.stepId} — no telephone field (${phones.map((el) => el.fieldId).join(", ")}) shows the example number; end the emergency number's hint with "${EXAMPLE}"`,
    );
  }
  return errors;
}
