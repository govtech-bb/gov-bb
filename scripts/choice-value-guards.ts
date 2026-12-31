/**
 * A choice field's answer must be one of its options (#3666), on the browser
 * and on the API. Some answers reach a choice field without the applicant
 * picking them, so an off-list one would refuse every applicant on the form
 * with no option that fixes it:
 *
 *  - a recipe's `defaultValue` on a radio, select or checkbox;
 *  - the parish an address lookup writes into its `geocodeTargets.parishFieldId`
 *    field, from the geocoder or, on the API, from the coordinate
 *    (parish-boundaries.geojson, catchment routing). Both write the same
 *    values, which the caller passes in as `parishValues`.
 *
 * Checked on the hydrated recipe, because the options can come from the
 * registry component rather than the recipe.
 *
 * Returns human-readable error strings (empty when clean).
 */
import { getCatalog, hydrateForm } from "@govtech-bb/form-builder";
import type { Primitive, ServiceContractRecipe } from "@govtech-bb/form-types";
import {
  isChoiceField,
  validateFieldEntries,
} from "@govtech-bb/form-validation";

const isOffList = (field: Primitive, value: unknown): boolean =>
  validateFieldEntries(field, value, {}, {}).some(
    (e) => e.code === "invalid_option",
  );

export function checkChoiceValuesAreOptions(
  recipe: ServiceContractRecipe,
  relative: string,
  parishValues: readonly string[],
): string[] {
  let steps;
  try {
    steps = hydrateForm(recipe, getCatalog()).steps;
  } catch {
    // An unresolvable ref; checkRegistryRefsResolve reports it.
    return [];
  }

  const errors: string[] = [];
  for (const step of steps) {
    for (const el of step.elements) {
      const at = `${relative}: ${step.stepId}.${el.fieldId}`;
      if (
        isChoiceField(el.htmlType) &&
        el.defaultValue !== undefined &&
        isOffList(el, el.defaultValue)
      ) {
        errors.push(
          `${at} defaults to ${JSON.stringify(el.defaultValue)}, which is not one of its options`,
        );
      }

      const target = el.geocodeTargets?.parishFieldId;
      const parish = target
        ? step.elements.find((p) => p.fieldId === target)
        : undefined;
      if (!parish) continue;
      const refused = parishValues.filter((v) => isOffList(parish, v));
      if (refused.length > 0) {
        errors.push(
          `${relative}: ${step.stepId}.${parish.fieldId} is filled by the address lookup but has no option for ${refused.join(", ")}`,
        );
      }
    }
  }
  return errors;
}
