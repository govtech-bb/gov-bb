import type {
  FieldOverrides,
  Behaviour,
  Processor,
  ContactDetails,
  FormStep,
  RecipeMeta,
  CatchmentRouting,
} from "@govtech-bb/form-types";

// Per-child field overrides for a block (keyed by child fieldId)
export type ChildOverrides = Record<string, FieldOverrides>;

export interface RecipeFieldDraft {
  // Editor-only; not persisted. Serializer drops it, deserialize mints a fresh one.
  id: string;
  kind: "component" | "block" | "custom";
  ref: string; // e.g. "components/first-name", "blocks/personal-information"
  overrides: FieldOverrides;
  childOverrides?: ChildOverrides; // for blocks only
}

export interface RecipeStepDraft {
  stepId: string;
  title: string;
  description?: string;
  fields: RecipeFieldDraft[];
  behaviours: Behaviour[];
  // Confirmation-step content. The submission-confirmation step renders
  // `markdownContent` (editable in StepEditor); it is dropped from the served
  // contract on republish unless round-tripped here (#1292).
  markdownContent?: string;
  // Per-answer passages inside `markdownContent` (#2068). No editor yet, so it
  // is carried through untouched — without that a republish would strip the
  // segments and leave every `{token}` in the body unfilled.
  conditionalMarkdown?: FormStep["conditionalMarkdown"];
  // Whose name the declaration step shows. No editor yet, so it is carried
  // through untouched, or a republish would show the wrong person's name.
  declarantName?: FormStep["declarantName"];
  declarantLabel?: FormStep["declarantLabel"];
}

// Editor-only id mirrors RecipeFieldDraft.id: minted on deserialize, stripped on
// serialize, never persisted (per ADR 0019). Intersecting with the Processor
// discriminated union keeps the `type` discriminant intact across all members.
export type RecipeProcessorDraft = Processor & { id: string };

// The processor types the builder can author. `payment` is now authorable
// (#716): its config is editable in the builder and persisted to the DB sibling
// `form_config.config` (never the recipe), unlike the other types which live in
// the recipe. So this is just every processor type.
export type AuthorableProcessorType = Processor["type"];

// What the builder's "Add" list offers: every authorable type, plus UI-only
// presets that seed a processor of an existing type with a different shape.
// `webhook-cams` seeds a mapped (Case Management System) webhook (#2684).
export type AuthorableProcessorPreset =
  | AuthorableProcessorType
  | "webhook-cams";

export interface RecipeDraft {
  formId: string;
  title: string;
  description?: string;
  // Service "Contact Details" shown on the citizen-facing form (issue #452).
  // A single optional structured object — no editor-only id, unlike processors.
  // Round-tripped with the same `!== undefined` guard so absent stays distinct.
  contactDetails?: ContactDetails;
  // The selected per-environment MDA contact (issue #607). DB-only: it is
  // persisted to `form_config` and travels as a sibling field of the save
  // request, NEVER inside the serialized recipe/ServiceContractRecipe — so
  // serializeRecipeDraft must not emit it. `null` means "explicitly none";
  // `undefined`/absent means "untouched".
  mdaContactId?: string | null;
  steps: RecipeStepDraft[];
  // Carried through with an editor-only id per entry (issue #255). Serializer
  // drops the id; deserialize mints a fresh one. Authoring UI: Session 2.
  processors?: RecipeProcessorDraft[];
  // Recipe-level metadata — the launch-gate `visibility` (#1646/#1682). Round-
  // tripped with the `!== undefined` guard (like contactDetails). Absent on a
  // legacy draft (predating the control) → treated as `public` by
  // getRecipeVisibility; a new draft seeds `{ visibility: "draft" }`.
  meta?: RecipeMeta;
  // Environmental Health catchment routing — the "stepId.fieldId" paths the API
  // reads to pick a serving polyclinic. Not authorable in the builder, but it
  // has to survive an open → deploy cycle: dropping it silently unroutes the
  // form (no `catchment.mdaEmail` recipient, no per-polyclinic programme code).
  // Same `!== undefined` guard as contactDetails/meta.
  catchmentRouting?: CatchmentRouting;
}
