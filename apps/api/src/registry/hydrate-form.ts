import type {
  Block,
  FieldOverrides,
  Primitive,
  ServiceContract,
  ServiceContractRecipe,
} from "@govtech-bb/form-types";
import { applyFieldOverrides } from "@govtech-bb/form-types";
import { REGISTRY_BLOCKS, REGISTRY_COMPONENTS } from "@govtech-bb/registry";

/** A DB-backed custom component, by its `components/<namespace>/<type>` ref. */
export interface CustomComponentEntry {
  ref: string;
  definition: Record<string, unknown>;
}

/** What one recipe ref stands for: a single field, or a block of fields. */
type RegistryItem = { primitive: Primitive } | { block: Block };

/**
 * An offending ref discovered during hydration, paired with the recipe path
 * that pointed at it.
 */
export interface UnknownRef {
  ref: string;
  path: string;
}

/**
 * Thrown by `hydrateForm` when a recipe references one or more
 * component/block refs that resolve nowhere. Collects *all* unknown refs in a
 * single pass so callers can surface a complete report.
 */
export class UnknownRefError extends Error {
  constructor(public readonly unknownRefs: UnknownRef[]) {
    super(
      `Unknown component/block ref(s): ${unknownRefs
        .map((u) => `"${u.ref}"`)
        .join(", ")}`,
    );
    this.name = "UnknownRefError";
  }
}

/** Custom components first, then the built-in registry. */
export function getRegistryItem(
  ref: string,
  custom: readonly CustomComponentEntry[],
): RegistryItem | undefined {
  if (ref.startsWith("components/")) {
    const found = custom.find((c) => c.ref === ref);
    if (found) {
      // A custom component's ref is always `components/…`, but its definition
      // can be a whole block (it has a `blockId`). Say which, so hydration
      // expands a block into its fields.
      return "blockId" in found.definition
        ? { block: found.definition as unknown as Block }
        : { primitive: found.definition as unknown as Primitive };
    }
    const registry = REGISTRY_COMPONENTS[ref as `components/${string}`];
    return registry ? { primitive: registry } : undefined;
  }
  if (ref.startsWith("blocks/")) {
    const registry = REGISTRY_BLOCKS[ref as `blocks/${string}`];
    return registry ? { block: registry } : undefined;
  }
  return undefined;
}

/**
 * The fields one recipe element resolves to: a component is itself, a block is
 * each of its children, in both cases with the element's overrides applied.
 */
function resolveElementFields(
  element: { ref: string; overrides?: unknown },
  item: RegistryItem,
): Primitive[] {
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
  // request.
  return [
    applyFieldOverrides(
      structuredClone(item.primitive),
      (element.overrides as FieldOverrides | undefined) ?? {},
    ),
  ];
}

export interface MissingDeclarantNameField {
  path: string;
  message: string;
}

/**
 * Collect every `declarantName` source whose step or name field does not exist
 * once refs are resolved. A step with `declarantName` no longer falls back to
 * matching the name by field id, so a renamed or removed field would leave the
 * declaration showing no name, with nothing erroring.
 *
 * Used by the `pnpm validate-recipes` guard. A source step with an unresolved
 * ref is skipped, since its fields can't be known: the script has no DB
 * custom components.
 */
export function collectMissingDeclarantNameFields(
  recipe: ServiceContractRecipe,
  custom: readonly CustomComponentEntry[] = [],
): MissingDeclarantNameField[] {
  const fieldIdsByStep = new Map<string, Set<string>>();
  const unresolvedSteps = new Set<string>();
  for (const recipeStep of recipe.steps) {
    const fieldIds = new Set<string>();
    for (const element of recipeStep.elements) {
      const item = getRegistryItem(element.ref, custom);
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
      // No editor can edit declarantName, so say what an author can do.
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
 * each component and block ref. Throws `UnknownRefError` listing every ref
 * that resolves nowhere.
 */
export function hydrateForm(
  recipe: ServiceContractRecipe,
  custom: readonly CustomComponentEntry[] = [],
): ServiceContract {
  const unknownRefs: UnknownRef[] = [];

  const steps = recipe.steps.map((recipeStep) => {
    const elements = recipeStep.elements.flatMap((element, index) => {
      const item = getRegistryItem(element.ref, custom);
      if (item) return resolveElementFields(element, item);
      unknownRefs.push({
        ref: element.ref,
        path: `steps[${recipeStep.stepId}].elements[${index}].ref`,
      });
      return [];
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

  if (unknownRefs.length > 0) {
    throw new UnknownRefError(unknownRefs);
  }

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
    // The recipe's own timestamps, never regenerated.
    createdAt: recipe.createdAt,
    updatedAt: recipe.updatedAt,
    // Lift the optional application deadline (#1936) onto the served contract.
    ...(recipe.meta?.closingDateTime !== undefined
      ? { closingDateTime: recipe.meta.closingDateTime }
      : {}),
  };
}
