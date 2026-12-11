import type {
  ServiceContract,
  ServiceContractRecipe,
  Primitive,
  FieldOverrides,
} from "@govtech-bb/form-types";
import { applyFieldOverrides } from "@govtech-bb/form-types";
import { requiredMessageDefect } from "@govtech-bb/form-validation";
import type { RequiredMessageDefect } from "@govtech-bb/form-validation";
import type { RegistryCatalog } from "./catalog";
import type { ComponentDefinition, BlockDefinition } from "./definition-types";
import { getRegistryItem } from "./catalog";
import { UnknownRefError, type UnknownRef } from "./errors";

/**
 * Collect every component/block ref in `recipe` that does not resolve against
 * `catalog`, paired with the recipe path that pointed at it. One pass, all
 * misses — callers can report them together rather than failing on the first.
 *
 * This is the single definition of "does this ref resolve against this
 * catalog?" — reused by `hydrateForm` (preview), the API `validateHandler`,
 * the AI convert path, and publish enforcement, so every entry point agrees.
 */
export function collectUnknownRefs(
  recipe: ServiceContractRecipe,
  catalog: RegistryCatalog,
): UnknownRef[] {
  const unknownRefs: UnknownRef[] = [];
  recipe.steps.forEach((recipeStep) => {
    recipeStep.elements.forEach((field, index) => {
      if (!getRegistryItem(field.ref, catalog)) {
        unknownRefs.push({
          ref: field.ref,
          path: `steps[${recipeStep.stepId}].elements[${index}].ref`,
        });
      }
    });
  });
  return unknownRefs;
}

/**
 * The fields one recipe element resolves to: a component is itself, a block is
 * each of its children, in both cases with the element's overrides applied.
 */
function resolveElementFields(
  element: { ref: string; overrides?: unknown },
  item: ComponentDefinition | BlockDefinition,
): Primitive[] {
  // By what the ref resolved to, not its prefix: a custom component
  // (`components/<ns>/<type>`) can be a block too.
  if ("block" in item) {
    const childOverrides =
      (element.overrides as Record<string, FieldOverrides> | undefined) ?? {};
    // Clone for the same singleton-aliasing reason as the component branch.
    return item.block.elements.map((child) =>
      applyFieldOverrides(
        structuredClone(child),
        childOverrides[child.fieldId] ?? {},
      ),
    );
  }
  // structuredClone before merging: applyFieldOverrides shallow-spreads, so
  // without this the served element's nested objects (validations / ui /
  // options) alias the module-level REGISTRY_* singleton. In a long-lived
  // process a single in-place mutation would then corrupt every subsequent
  // request. The retired api-side resolver cloned here too.
  return [
    applyFieldOverrides(
      structuredClone(item.primitive),
      (element.overrides as FieldOverrides | undefined) ?? {},
    ),
  ];
}

export interface GenericRequiredMessage {
  path: string;
  fieldId: string;
  defect: RequiredMessageDefect;
}

/**
 * Collect every effectively-required field in `recipe` that would show the
 * applicant a message naming no field, resolved against `catalog` the way the
 * serving path does.
 *
 * The effective message can come from either side of the merge: the generic
 * primitives ship the sentinel, so a recipe that overrides only `fieldId` and
 * `label` inherits it; and because `validations` merge per rule key, an
 * override that restates `required: { value: true }` over a component with a
 * good message replaces the whole rule and drops it (#2710). Both resolve here.
 *
 * The rule itself is `requiredMessageDefect` in @govtech-bb/form-validation —
 * shared with the `pnpm validate-recipes` guard so the trunk check and the
 * Deploy gate cannot disagree (#2227, #2714). Unresolved refs are skipped;
 * `collectUnknownRefs` owns those and runs first.
 */
export function collectGenericRequiredMessages(
  recipe: ServiceContractRecipe,
  catalog: RegistryCatalog,
): GenericRequiredMessage[] {
  const found: GenericRequiredMessage[] = [];

  recipe.steps.forEach((recipeStep) => {
    recipeStep.elements.forEach((element, index) => {
      const item = getRegistryItem(element.ref, catalog);
      if (!item) return;

      const path = `steps[${recipeStep.stepId}].elements[${index}]`;
      for (const field of resolveElementFields(element, item)) {
        const defect = requiredMessageDefect(field);
        if (defect) found.push({ path, fieldId: field.fieldId, defect });
      }
    });
  });

  return found;
}

export interface MissingDeclarantNameField {
  path: string;
  message: string;
}

/**
 * Collect every `declarantName` source whose step or name field does not exist
 * once refs are resolved against `catalog`. A step with `declarantName` no
 * longer falls back to matching the name by field id, so a renamed or removed
 * field would leave the declaration showing no name, with nothing erroring.
 *
 * Shared by the `pnpm validate-recipes` guard and the Deploy gate. A source
 * step with an unresolved ref is skipped, since its fields can't be known:
 * the script's catalog has no DB custom components, and in the Deploy gate
 * `collectUnknownRefs` rejects unresolved refs first.
 */
export function collectMissingDeclarantNameFields(
  recipe: ServiceContractRecipe,
  catalog: RegistryCatalog,
): MissingDeclarantNameField[] {
  const fieldIdsByStep = new Map<string, Set<string>>();
  const unresolvedSteps = new Set<string>();
  for (const recipeStep of recipe.steps) {
    const fieldIds = new Set<string>();
    for (const element of recipeStep.elements) {
      const item = getRegistryItem(element.ref, catalog);
      if (!item) {
        unresolvedSteps.add(recipeStep.stepId);
        continue;
      }
      for (const field of resolveElementFields(element, item)) {
        fieldIds.add(field.fieldId);
      }
    }
    fieldIdsByStep.set(recipeStep.stepId, fieldIds);
  }

  const found: MissingDeclarantNameField[] = [];
  for (const recipeStep of recipe.steps) {
    recipeStep.declarantName?.forEach(({ stepId, ...parts }, index) => {
      const path = `steps[${recipeStep.stepId}].declarantName[${index}]`;
      // editor_v2's publish shows only the message, so it names the entry too.
      const entry = `declarantName[${index}] on step "${recipeStep.stepId}"`;
      // Neither builder can edit declarantName, so say what an author can do.
      const fix = "Put it back, or ask a developer to update declarantName.";
      const fieldIds = fieldIdsByStep.get(stepId);
      if (!fieldIds) {
        found.push({
          path,
          message: `${entry}: step "${stepId}" does not exist. ${fix}`,
        });
        return;
      }
      if (unresolvedSteps.has(stepId)) return;
      for (const [part, fieldId] of Object.entries(parts)) {
        if (fieldId === undefined || fieldIds.has(fieldId)) continue;
        found.push({
          path,
          message: `${entry}: "${part}" field "${fieldId}" is not on step "${stepId}". ${fix}`,
        });
      }
    });
  }
  return found;
}

/**
 * Resolve a ServiceContractRecipe into a full ServiceContract by expanding
 * component and block refs using the provided catalog.
 */
export function hydrateForm(
  recipe: ServiceContractRecipe,
  catalog: RegistryCatalog,
): ServiceContract {
  // Reject up front if any ref is unresolvable — collect them all together,
  // then throw (the API resolver throws too — this keeps the preview path
  // consistent instead of silently dropping fields).
  const unknownRefs = collectUnknownRefs(recipe, catalog);
  if (unknownRefs.length > 0) {
    throw new UnknownRefError(unknownRefs);
  }

  const steps = recipe.steps.map((recipeStep) => {
    const elements: Primitive[] = [];

    recipeStep.elements.forEach((field) => {
      // Guaranteed present: collectUnknownRefs above already rejected misses,
      // and getRegistryItem returns undefined for any other ref prefix — so a
      // prefix check here would always pass. collectGenericRequiredMessages
      // resolves the same way.
      const item = getRegistryItem(field.ref, catalog)!;
      elements.push(...resolveElementFields(field, item));
    });

    return {
      stepId: recipeStep.stepId,
      title: recipeStep.title,
      // Per-answer title overrides (#871). The live serving path reads
      // `conditionalTitle` off the resolved step (resolveStepTitle in
      // form-conditions), so it must survive hydration or the heading never
      // adapts.
      ...(recipeStep.conditionalTitle !== undefined
        ? { conditionalTitle: recipeStep.conditionalTitle }
        : {}),
      ...(recipeStep.description !== undefined
        ? { description: recipeStep.description }
        : {}),
      elements,
      ...(recipeStep.behaviours !== undefined
        ? { behaviours: recipeStep.behaviours }
        : {}),
      // Recipe-authored markdown (e.g. a confirmation "What you need to know"
      // section) carried through to the citizen-facing form.
      ...(recipeStep.markdownContent !== undefined
        ? { markdownContent: recipeStep.markdownContent }
        : {}),
      // Per-answer passages inside that markdown (#2068). Like
      // `conditionalTitle`, omitting it would strip the property from the
      // served contract and leave every `{token}` in the body unfilled.
      ...(recipeStep.conditionalMarkdown !== undefined
        ? { conditionalMarkdown: recipeStep.conditionalMarkdown }
        : {}),
      ...(recipeStep.declarantName !== undefined
        ? { declarantName: recipeStep.declarantName }
        : {}),
      ...(recipeStep.declarantLabel !== undefined
        ? { declarantLabel: recipeStep.declarantLabel }
        : {}),
    };
  });

  return {
    formId: recipe.formId,
    title: recipe.title,
    ...(recipe.description !== undefined
      ? { description: recipe.description }
      : {}),
    // Carry service contact details through to the citizen-facing form (#452).
    ...(recipe.contactDetails !== undefined
      ? { contactDetails: recipe.contactDetails }
      : {}),
    version: recipe.version,
    steps,
    ...(recipe.processors !== undefined
      ? { processors: recipe.processors }
      : {}),
    // Carry coordinate-based catchment routing through to the served
    // contract (#2137).
    ...(recipe.catchmentRouting !== undefined
      ? { catchmentRouting: recipe.catchmentRouting }
      : {}),
    // Preserve the recipe's own timestamps rather than regenerating them, so a
    // client-side hydrated preview matches exactly what the API serves.
    createdAt: recipe.createdAt,
    updatedAt: recipe.updatedAt,
    // Lift the optional application deadline (#1936) onto the served contract.
    ...(recipe.meta?.closingDateTime !== undefined
      ? { closingDateTime: recipe.meta.closingDateTime }
      : {}),
  };
}
