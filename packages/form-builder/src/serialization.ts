import type {
  ServiceContractRecipe,
  RecipeFormStep,
  RecipeFormStepField,
  FieldOverrides,
} from "@govtech-bb/form-types";
import { normalizeRuleValues } from "@govtech-bb/form-types";
import type { RecipeDraft, RecipeStepDraft, RecipeFieldDraft } from "./types";
import type { RegistryCatalog } from "./catalog";

// The builder's Value box is a text input, so a rule value can reach here as
// raw text — either freshly typed or carried in from an older recipe the author
// never reopened. This is the one choke point every save and Deploy passes
// through, so normalising here is what stops the builder re-emitting an
// off-shape value (a comma string for `fileTypes`, "5242880" for a byte
// count) that the recipe schema then rejects in CI. (#2384)
const withNormalizedValidations = (
  overrides: FieldOverrides,
): FieldOverrides =>
  overrides.validations
    ? { ...overrides, validations: normalizeRuleValues(overrides.validations) }
    : overrides;

// Legacy confirmation copy (#2442): builder state saved before the migration
// carries a step-level `nextSteps` and no `markdownContent`. hydrateStep never
// served `nextSteps`, so a republish that simply dropped it would lose the copy
// with nothing to flag it. Fold it into markdown on read instead — the same
// shape the recipe sweep used: each section is `## {title}`, then its content,
// then its items as a bullet list. Returns undefined when there is nothing to
// carry.
type LegacyNextStep = { title?: string; content?: string; items?: string[] };
function markdownFromLegacyNextSteps(step: unknown): string | undefined {
  const sections = (step as { nextSteps?: LegacyNextStep[] }).nextSteps;
  if (!Array.isArray(sections) || sections.length === 0) return undefined;
  const markdown = sections
    .map((section) =>
      [
        section.title ? `## ${section.title}` : "",
        section.content ?? "",
        Array.isArray(section.items) && section.items.length > 0
          ? section.items.map((item) => `- ${item}`).join("\n")
          : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
    )
    .filter(Boolean)
    .join("\n\n");
  return markdown || undefined;
}

/**
 * Fold a recipe's legacy `nextSteps` into `markdownContent` and drop the retired
 * key (#2442). Apply this to a RAW stored recipe at the point it is read, BEFORE
 * any schema parse: `formStepSchema` now rejects `nextSteps` (`z.never`), so an
 * old builder draft row that was never re-saved would otherwise throw on open or
 * save in the service workbench. `deserializeRecipe` folds per step on its own;
 * this wrapper covers the server read path that parses the row directly.
 */
export function foldLegacyNextSteps<T extends { steps: unknown[] }>(
  recipe: T,
): T {
  return {
    ...recipe,
    steps: recipe.steps.map((step) => {
      const { nextSteps: _retired, ...rest } = step as Record<string, unknown>;
      const markdownContent =
        (rest.markdownContent as string | undefined) ??
        markdownFromLegacyNextSteps(step);
      return markdownContent ? { ...rest, markdownContent } : rest;
    }),
  };
}

/**
 * Serialize a RecipeDraft (UI state) into a ServiceContractRecipe (persisted format).
 */
export function serializeRecipeDraft(
  draft: RecipeDraft,
): ServiceContractRecipe {
  const now = new Date().toISOString();

  const steps: RecipeFormStep[] = draft.steps.map(
    (stepDraft: RecipeStepDraft) => {
      const elements: RecipeFormStepField[] = stepDraft.fields.map(
        (field: RecipeFieldDraft): RecipeFormStepField => {
          if (field.kind === "block") {
            const hasChildOverrides =
              field.childOverrides &&
              Object.keys(field.childOverrides).length > 0;
            return {
              ref: field.ref as `blocks/${string}`,
              ...(hasChildOverrides
                ? {
                    overrides: Object.fromEntries(
                      Object.entries(
                        field.childOverrides as Record<string, FieldOverrides>,
                      ).map(([fieldId, childOverrides]) => [
                        fieldId,
                        withNormalizedValidations(childOverrides),
                      ]),
                    ),
                  }
                : {}),
            };
          } else {
            // "component" | "custom"
            const hasOverrides =
              field.overrides && Object.keys(field.overrides).length > 0;
            return {
              ref: field.ref as `components/${string}`,
              ...(hasOverrides
                ? {
                    overrides: withNormalizedValidations(
                      field.overrides as FieldOverrides,
                    ),
                  }
                : {}),
            };
          }
        },
      );

      const step: RecipeFormStep = {
        stepId: stepDraft.stepId,
        title: stepDraft.title,
        ...(stepDraft.description !== undefined
          ? { description: stepDraft.description }
          : {}),
        elements,
        behaviours: stepDraft.behaviours,
        // Confirmation-step content (#1292). `!== undefined` keeps "absent"
        // distinct from an explicit empty string/array.
        ...(stepDraft.markdownContent !== undefined
          ? { markdownContent: stepDraft.markdownContent }
          : {}),
        ...(stepDraft.conditionalMarkdown !== undefined
          ? { conditionalMarkdown: stepDraft.conditionalMarkdown }
          : {}),
        ...(stepDraft.declarantName !== undefined
          ? { declarantName: stepDraft.declarantName }
          : {}),
        ...(stepDraft.declarantLabel !== undefined
          ? { declarantLabel: stepDraft.declarantLabel }
          : {}),
      };

      return step;
    },
  );

  return {
    formId: draft.formId,
    title: draft.title,
    ...(draft.description !== undefined
      ? { description: draft.description }
      : {}),
    // Carry contact details through (issue #452). `!== undefined` keeps an
    // explicitly-set object distinct from "absent" — same guard as processors.
    ...(draft.contactDetails !== undefined
      ? { contactDetails: draft.contactDetails }
      : {}),
    // Carry processors through, stripping the editor-only id (never persisted,
    // per ADR 0019) AND every `payment` processor: payment config is now a
    // per-environment DB sibling living in `form_config.config` (#716, ADR
    // 0057), never in the committed recipe — so it must never reach the wire
    // here. `!== undefined` (not a truthiness/length check) keeps "absent"
    // distinct from an explicit `[]`. The filter can collapse a non-empty draft
    // array to `[]` (a form whose only processor was payment) — that's the
    // correct wire shape, and the editor still holds the payment entry to send
    // in the DB sibling field.
    ...(draft.processors !== undefined
      ? {
          processors: draft.processors
            .filter((p) => p.type !== "payment")
            .map(({ id: _id, ...rest }) => rest),
        }
      : {}),
    // Carry recipe-level metadata (launch-gate visibility, #1646/#1682)
    // through verbatim. `!== undefined` keeps "absent" (legacy recipe → public)
    // distinct from an explicit object — same guard as contactDetails.
    ...(draft.meta !== undefined ? { meta: draft.meta } : {}),
    // Carry the Environmental Health catchment routing through. The builder
    // cannot author it, but a Deploy that omits it unroutes the form: the API
    // resolves `catchment.mdaEmail` and the per-polyclinic programme code from
    // this block, so losing it sends every submission nowhere (#2376/#2377).
    ...(draft.catchmentRouting !== undefined
      ? { catchmentRouting: draft.catchmentRouting }
      : {}),
    steps,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Deserialize a ServiceContractRecipe (persisted format) into a RecipeDraft (UI state).
 */
export function deserializeRecipe(
  recipe: ServiceContractRecipe,
  catalog?: RegistryCatalog,
): RecipeDraft {
  const steps: RecipeStepDraft[] = recipe.steps.map(
    (recipeStep: RecipeFormStep): RecipeStepDraft => {
      const fields: RecipeFieldDraft[] = (recipeStep.elements ?? []).map(
        (field: RecipeFormStepField): RecipeFieldDraft => {
          const isCustom =
            catalog?.custom.some((c) => c.ref === field.ref) ?? false;
          const kind: RecipeFieldDraft["kind"] = field.ref.startsWith("blocks/")
            ? "block"
            : isCustom
              ? "custom"
              : "component";

          // Editor-only id; two same-ref entries on a step would otherwise be indistinguishable.
          const id = crypto.randomUUID();

          if (kind === "block") {
            return {
              id,
              kind: "block",
              ref: field.ref,
              overrides: {},
              childOverrides:
                (
                  field as {
                    ref: string;
                    overrides?: Record<string, FieldOverrides>;
                  }
                ).overrides ?? {},
            };
          } else {
            return {
              id,
              kind,
              ref: field.ref,
              overrides:
                (field as { ref: string; overrides?: FieldOverrides })
                  .overrides ?? {},
            };
          }
        },
      );

      // Confirmation copy survives an open → deploy cycle (#1292). A
      // pre-migration recipe with `nextSteps` and no `markdownContent` is folded
      // into markdown here (#2442) so the republish writes markdownContent
      // rather than silently dropping the copy.
      const markdownContent =
        recipeStep.markdownContent ?? markdownFromLegacyNextSteps(recipeStep);
      return {
        stepId: recipeStep.stepId,
        title: recipeStep.title,
        ...(recipeStep.description !== undefined
          ? { description: recipeStep.description }
          : {}),
        fields,
        behaviours: recipeStep.behaviours ?? [],
        ...(markdownContent !== undefined ? { markdownContent } : {}),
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
    },
  );

  return {
    formId: recipe.formId,
    title: recipe.title,
    ...(recipe.description !== undefined
      ? { description: recipe.description }
      : {}),
    // Symmetric read so contact details survive an open → deploy cycle (issue
    // #452). No editor-only id to mint — it's a single plain object.
    ...(recipe.contactDetails !== undefined
      ? { contactDetails: recipe.contactDetails }
      : {}),
    // Symmetric read so processors survive an open → deploy cycle (issue #255).
    // Mint an editor-only id per processor (mirrors RecipeFieldDraft); stripped
    // again on serialize. `!== undefined` keeps "absent" distinct from `[]`.
    ...(recipe.processors !== undefined
      ? {
          processors: recipe.processors.map((p) => ({
            ...p,
            id: crypto.randomUUID(),
          })),
        }
      : {}),
    // Symmetric read so recipe-level metadata (visibility, #1646/#1682) survives
    // an open → deploy cycle. A legacy recipe with no `meta` stays absent — the
    // builder treats that as `public` (getRecipeVisibility), not `draft`.
    ...(recipe.meta !== undefined ? { meta: recipe.meta } : {}),
    // Symmetric read so catchment routing survives an open → deploy cycle. A
    // recipe with no routing stays absent — the API treats that as "not
    // catchment-routed", not as empty routing.
    ...(recipe.catchmentRouting !== undefined
      ? { catchmentRouting: recipe.catchmentRouting }
      : {}),
    steps,
  };
}
