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
 * it. A component this script can't resolve (a custom one lives in the
 * database) is left out. Show/hide conditions are ignored.
 *
 * An emergency step is one whose id starts with "emergency" or that uses the
 * shared block. This checks the example only, not the sentence before it.
 *
 * Returns human-readable error strings (empty when clean).
 */
import {
  getCatalog,
  getRegistryItem,
  hydrateForm,
} from "@govtech-bb/form-builder";
import type { ServiceContractRecipe } from "@govtech-bb/form-types";
import { BUILTIN_REGISTRY } from "@govtech-bb/registry";

const EMERGENCY_BLOCK = "blocks/emergency-contact-details";

// The telephone components all ship this hint (telephone-pattern.spec.ts).
const { hint: EXAMPLE } = BUILTIN_REGISTRY["components/telephone"] as {
  hint: string;
};

export function checkEmergencyPhoneShowsExample(
  recipe: ServiceContractRecipe,
  relative: string,
): string[] {
  const catalog = getCatalog();
  const { steps } = hydrateForm(
    {
      ...recipe,
      steps: recipe.steps
        .filter(
          (step) =>
            step.stepId.startsWith("emergency") ||
            step.elements.some((el) => el.ref === EMERGENCY_BLOCK),
        )
        .map((step) => ({
          ...step,
          elements: step.elements.filter((el) =>
            getRegistryItem(el.ref, catalog),
          ),
        })),
    },
    catalog,
  );

  const errors: string[] = [];
  for (const step of steps) {
    const phones = step.elements.filter(
      (el) => el.htmlType === "tel" && !el.isHidden && !el.ui?.hidden,
    );
    if (phones.length === 0) continue;
    if (phones.some((el) => el.hint?.endsWith(EXAMPLE))) continue;
    errors.push(
      `${relative}: step ${step.stepId} — no telephone field (${phones.map((el) => el.fieldId).join(", ")}) shows the example number; set the emergency number's hint to "Make sure this number can receive phone calls. ${EXAMPLE}"`,
    );
  }
  return errors;
}
