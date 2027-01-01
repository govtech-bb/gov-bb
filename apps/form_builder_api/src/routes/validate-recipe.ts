import {
  validateFormContract,
  findRecipeIdCollisionsFromRecipe,
  formatCollisionIssues,
  collectUnknownRefs,
  collectGenericRequiredMessages,
  collectMissingDeclarantNameFields,
} from "@govtech-bb/form-builder";
import type { RequiredMessageDefect } from "@govtech-bb/form-builder";
import {
  checkCatchmentRoutingHasMapping,
  checkOverrideKeys,
  checkStepTitles,
  type ValidationResult,
  type ValidationIssue,
} from "@govtech-bb/form-types";
import { getFullCatalog } from "../catalog.js";

/**
 * What each defect actually does to the applicant, said accurately — the three
 * are not interchangeable. An absent message falls back to a field-less
 * default; a blank one does not fall back at all, because `requiredRunner`
 * reads `config.error ?? default` and `??` takes `""` as authored, so the
 * applicant is shown an error with no text.
 *
 * No wording is quoted here — @govtech-bb/form-validation owns the field-less
 * set, and a copy would drift the day it changes.
 */
const REQUIRED_DEFECT_CAUSE: Record<RequiredMessageDefect, string> = {
  generic:
    "is required, but its error message is a stock phrase that names no field.",
  missing:
    "is required but has no error message, so it falls back to a generic default that names no field.",
  blank:
    "is required but its error message is blank, so the applicant sees an error with no text at all.",
};

/**
 * The full author-time recipe validation, in eight layers, run against the live
 * catalog (builtin + DB custom components):
 *
 *   1. `validateFormContract` — the `serviceContractRecipeSchema` parse
 *      (kebab-case id enforcement from #741, repeatable-bounds from #771).
 *   2. `checkOverrideKeys` — an override key the schema doesn't know is
 *      stripped at parse and silently does nothing (#2713). It checks the
 *      `recipe` argument, not `result.data` (already stripped). On
 *      `/builder/registry/validate` that is the legacy Deploy's raw draft, whose
 *      overrides are committed exactly as sent. The AI `validate_form` tool and
 *      the services publish path parse through `fieldOverridesSchema` first, so
 *      the keys are already gone there and this layer is a no-op — harmless,
 *      since what those paths write is stripped the same way. Its issues are
 *      reported alongside any later layer's, so one Deploy attempt shows them
 *      all. Shared with `pnpm validate-recipes`.
 *   3. `findRecipeIdCollisionsFromRecipe` — recipe-wide fieldId/stepId
 *      uniqueness, which the Zod schema can't check without a catalog to
 *      resolve component defaults (ADR 0020).
 *   4. `collectUnknownRefs` — ref-existence: the schema validates ref *format*,
 *      so a ref to a removed/renamed component parses but would drop in preview
 *      / throw in the renderer (also ADR 0020).
 *   5. `collectGenericRequiredMessages` — every effectively-required field must
 *      fail with a message that names it, since the forms error summary uses
 *      the message as its link text (#2227). Catalog-aware for the same reason
 *      as layer 3: the effective message comes from the registry base merged
 *      with the override, and either side can be the one that names nothing.
 *      `pnpm validate-recipes` runs the same rule over the committed recipes;
 *      this is the half that catches a recipe before it is deployed from the
 *      builder, including one built on a DB custom component (#2714).
 *   6. `collectMissingDeclarantNameFields` — every step and field a
 *      `declarantName` source names must exist once refs resolve, or the
 *      declaration shows no name (#4195). Catalog-aware for the same reason as
 *      layer 3. `pnpm validate-recipes` runs the same check.
 *   7. `checkCatchmentRoutingHasMapping` — a catchment-routed recipe must keep
 *      a webhook with `mapping.programmeCode`, or the API refuses it at boot
 *      and the form is not served (#2877). The builder lets an author Remove
 *      that webhook (Save draft stays possible); this is what stops the draft
 *      being deployed. `pnpm validate-recipes` runs the same shared check.
 *   8. `checkStepTitles` — a blank step title or conditional title leaves the
 *      page heading and the Change link on Check your answers without a name
 *      (#4589). Runs with layer 2, so its issues are reported alongside any
 *      from layers 3 to 7. Shared with `pnpm validate-recipes`.
 *
 * Used by `POST /builder/registry/validate` (the client Deploy gate). It was
 * also the server backstop for `POST /builder/publish` until that dormant route
 * was removed; it stays factored out so a future server-side gate cannot drift
 * from the client one. Returns the same
 * `{ ok: true, data } | { ok: false, issues }` shape /validate emits.
 */
export async function validateRecipeFully(
  recipe: unknown,
): Promise<ValidationResult> {
  const result = validateFormContract(recipe);
  if (!result.ok) {
    return result;
  }

  const stepIssues: ValidationIssue[] = [
    ...checkOverrideKeys(recipe),
    ...checkStepTitles(result.data),
  ].map((message) => ({ path: "steps", message }));
  const fail = (issues: ValidationIssue[]): ValidationResult => ({
    ok: false,
    issues: [...stepIssues, ...issues],
  });

  const catalog = await getFullCatalog();

  const collisions = findRecipeIdCollisionsFromRecipe(result.data, catalog);
  const collisionIssues = formatCollisionIssues(collisions);
  if (collisionIssues.length > 0) {
    return fail(collisionIssues);
  }

  const unknownRefIssues: ValidationIssue[] = collectUnknownRefs(
    result.data,
    catalog,
  ).map(({ ref, path }) => ({
    path,
    message: `Unknown component/block ref "${ref}"`,
  }));
  if (unknownRefIssues.length > 0) {
    return fail(unknownRefIssues);
  }

  const genericRequiredIssues: ValidationIssue[] =
    collectGenericRequiredMessages(result.data, catalog).map(
      ({ path, fieldId, defect }) => ({
        path,
        message: `"${fieldId}" ${REQUIRED_DEFECT_CAUSE[defect]} Write one that names it, e.g. "Employer name is required".`,
      }),
    );
  if (genericRequiredIssues.length > 0) {
    return fail(genericRequiredIssues);
  }

  const declarantNameIssues: ValidationIssue[] =
    collectMissingDeclarantNameFields(result.data, catalog);
  if (declarantNameIssues.length > 0) {
    return fail(declarantNameIssues);
  }

  const catchmentIssues: ValidationIssue[] = checkCatchmentRoutingHasMapping(
    result.data,
  ).map((message) => ({ path: "processors", message }));
  if (catchmentIssues.length > 0) {
    return fail(catchmentIssues);
  }

  if (stepIssues.length > 0) {
    return fail([]);
  }

  return result;
}
