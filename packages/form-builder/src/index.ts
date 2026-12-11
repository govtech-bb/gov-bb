export * from "./ai";

// Types
export type {
  RecipeDraft,
  RecipeStepDraft,
  RecipeFieldDraft,
  RecipeProcessorDraft,
  AuthorableProcessorType,
  AuthorableProcessorPreset,
  ChildOverrides,
} from "./types";

// Catalog
export { getCatalog, getRegistryItem } from "./catalog";
export type {
  RegistryCatalog,
  ComponentDefinition,
  BlockDefinition,
  CustomComponentEntry,
} from "./catalog";

// Single-slot TTL cache shared by the builder catalog memoizers
export { ttlCache } from "./ttl-cache";

// Behaviors
export { BEHAVIOUR_TYPE_DESCRIPTORS } from "./behaviors/behaviour-builder";
export type {
  BehaviourTypeDescriptor,
  BehaviourParamDescriptor,
  BehaviourScope,
  ParamKind,
} from "./behaviors/behaviour-builder";
export { VALIDATION_RULE_DESCRIPTORS } from "./behaviors/validation-builder";
export type { ValidationRuleDescriptor } from "./behaviors/validation-builder";

// Type-specific settings (#2873): which override keys each htmlType's renderer
// honours beyond Label/Hint, and the control that edits each.
export { CUSTOM_ATTRIBUTE_DESCRIPTORS } from "./custom-attributes";
export type {
  CustomAttributeDescriptor,
  CustomAttributeKey,
  CustomAttributeStringKey,
} from "./custom-attributes";

// Processor authoring defaults
export { makeDefaultProcessor, REQUIRED_STEP_IDS } from "./processor-defaults";

// Payment processors as a DB sibling (#716): reconcile recipe + DB on open,
// split them back apart on save.
export {
  mergeDbProcessors,
  extractDbProcessors,
  firstIncompletePaymentProcessor,
} from "./processor-config";

// Core utilities
export {
  hydrateForm,
  collectUnknownRefs,
  collectGenericRequiredMessages,
  collectMissingDeclarantNameFields,
} from "./resolution";
export type {
  GenericRequiredMessage,
  MissingDeclarantNameField,
} from "./resolution";
// Re-exported so a consumer of GenericRequiredMessage can name the type of
// its `defect` field without depending on @govtech-bb/form-validation.
export type { RequiredMessageDefect } from "@govtech-bb/form-validation";
// Same reason, for the authoring surfaces: the editor's generic-message
// warning has to test the wording the Deploy gate tests, or it stays silent
// on copy the gate will reject (#2715).
export { isFieldlessRequiredWording } from "@govtech-bb/form-validation";
export { UnknownRefError } from "./errors";
export type { UnknownRef } from "./errors";
export {
  serializeRecipeDraft,
  deserializeRecipe,
  foldLegacyNextSteps,
} from "./serialization";
export { validateFormContract } from "./validation";
export type {
  ValidationResult,
  ValidationIssue,
  RecipeValidateResponse,
} from "./validation";

// Duplicate id detection (fieldId/stepId uniqueness)
export {
  resolveFieldIds,
  findDuplicateFieldIds,
  findDuplicateStepIds,
  findRecipeIdCollisions,
  findRecipeIdCollisionsFromRecipe,
  formatCollisionIssues,
  fieldIdDuplicatesAnother,
} from "./duplicate-ids";
export type {
  ResolvedFieldId,
  FieldIdCollision,
  StepIdCollision,
} from "./duplicate-ids";

// Ref-swap: changing a field's registry ref to a similar type, migrating
// compatible overrides (issue #642).
export {
  SWAP_GROUPS,
  getSwappableRefs,
  migrateOverridesForRef,
} from "./ref-swap";
export type { SwapGroup, SwappableRef } from "./ref-swap";
