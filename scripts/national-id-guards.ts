/**
 * One name for one document (#2732). A Barbados ID field was labelled nine
 * ways across the forms, its required error worded seventeen ways, and its
 * hint example given as four different numbers, so a resident met a new name
 * for the same card on every service. The registry now owns the name
 * (NATIONAL_ID_LABEL); this keeps recipes from drifting away from it again.
 *
 * A field counts as asking for a Barbados ID when it carries the registry's
 * mask, or any pattern that accepts an ID: that is how the component (directly
 * or via a block) arrives after hydration, and it also catches a recipe that
 * restates the pattern in its own words. Plain-text fields that ask for the
 * same number are pinned by id below, so they stay checked if they lose it.
 *
 * Checked on the hydrated recipe, because the wording can come from the
 * registry. A component this script can't resolve (a custom one lives in the
 * database) is left out.
 *
 * Returns human-readable error strings (empty when clean).
 */
import {
  getCatalog,
  getRegistryItem,
  hydrateForm,
} from "@govtech-bb/form-builder";
import type { ServiceContractRecipe } from "@govtech-bb/form-types";
import { NATIONAL_ID_FORMAT, NATIONAL_ID_LABEL } from "@govtech-bb/registry";

export const CHILD_LABEL = `Child's ${NATIONAL_ID_LABEL}`;
export const SPECIMEN = "850101-0001";
// The card itself, as a hint may point at it ("you can find this on…").
export const CARD_NAME = "Barbados National Identification (ID) card";

/** Plain-text fields that ask for a Barbados ID without the component. */
export const GENERIC_NATIONAL_ID_FIELDS = [
  "school-uniform-grant-barbados/parent-national-id",
  "seniors-recreational-activities-programme/national-registration-number",
  "smart-stream-vendor-registration/nrn",
];

// Other names this document has gone by. Checked in hints once the
// canonical label and card name have been taken out.
const OTHER_NAMES =
  /national\s+(id|identification|registration)|\bNRN\b|\bID\s+number\b/i;

type Rule = { value?: unknown; error?: string };
export type HydratedField = {
  fieldId: string;
  mask?: string;
  label?: string;
  hint?: string;
  options?: { label?: string }[];
  validations?: { required?: Rule; pattern?: Rule } & Record<string, Rule>;
};
type HydratedStep = { stepId: string; elements?: HydratedField[] };

/** True when `text` calls the document something other than its one name. */
function namesItAnotherWay(text: string): boolean {
  const rest = [CHILD_LABEL, NATIONAL_ID_LABEL, CARD_NAME].reduce(
    (t, name) => t.split(name).join(""),
    text,
  );
  return OTHER_NAMES.test(rest);
}

/** True when a field's mask or pattern means it takes a Barbados ID. */
export function hasIdFormat(field: HydratedField): boolean {
  if (field.mask === NATIONAL_ID_FORMAT.mask) return true;
  const pattern = field.validations?.pattern?.value;
  if (typeof pattern !== "string") return false;
  try {
    // Accepts an ID but not a letter in it, so a looser pattern (a licence or
    // business name) that happens to accept one isn't mistaken for an ID one.
    // Unanchored restatements (\d{6}-\d{4}) still count, and then fail the
    // check against the registry's pattern.
    const re = new RegExp(pattern);
    return re.test(SPECIMEN) && !re.test("A50101-0001");
  } catch {
    return false;
  }
}

/**
 * The other fields on a step that asks for the ID, such as the "use passport
 * number instead" toggle, mustn't call it something else a line below it.
 */
export function checkNeighbourWording(
  where: string,
  field: HydratedField,
): string[] {
  const texts = [
    field.label,
    field.hint,
    ...(field.options ?? []).map((o) => o.label),
    ...Object.values(field.validations ?? {}).map((r) => r.error),
  ];
  return texts
    .filter((t): t is string => typeof t === "string" && namesItAnotherWay(t))
    .map((t) => `${where}: "${t}" names the ID another way`);
}

/** Human-readable problems for one national ID field ([] means it agrees). */
export function checkNationalIdWording(
  where: string,
  field: HydratedField,
  { idFormat }: { idFormat: boolean },
): string[] {
  const problems: string[] = [];
  const { label, hint, validations } = field;

  if (label !== NATIONAL_ID_LABEL && label !== CHILD_LABEL) {
    problems.push(
      `${where}: label "${label}" should be "${NATIONAL_ID_LABEL}" ` +
        `(delete the label override to inherit it) or "${CHILD_LABEL}"`,
    );
  }
  // The error may go on to say how to recover, such as pointing to the passport
  // toggle. The loop below still checks that sentence for other names.
  const required = validations?.required;
  const requiredError = `${label} is required`;
  if (
    required?.value === true &&
    required.error !== requiredError &&
    !required.error?.startsWith(`${requiredError}. `)
  ) {
    problems.push(
      `${where}: required error "${required.error}" should be "${requiredError}"`,
    );
  }
  if (
    idFormat &&
    (validations?.pattern?.value !== NATIONAL_ID_FORMAT.pattern ||
      validations?.pattern?.error !== NATIONAL_ID_FORMAT.error)
  ) {
    problems.push(
      `${where}: pattern "${validations?.pattern?.value}" / "${validations?.pattern?.error}" should be the registry's ` +
        `(delete the pattern override to inherit it)`,
    );
  }
  for (const [rule, { error }] of Object.entries(validations ?? {})) {
    if (error && namesItAnotherWay(error)) {
      problems.push(
        `${where}: ${rule} error "${error}" names the ID another way`,
      );
    }
  }
  if (hint) {
    if (namesItAnotherWay(hint)) {
      problems.push(`${where}: hint "${hint}" names the ID another way`);
    }
    const specimens = hint.match(/\d{6}-\d{4}/g) ?? [];
    if (specimens.some((s) => s !== SPECIMEN)) {
      problems.push(
        `${where}: hint "${hint}" should use ${SPECIMEN} as its example`,
      );
    }
  }
  return problems;
}

function hydratedSteps(recipe: ServiceContractRecipe): HydratedStep[] {
  const catalog = getCatalog();
  const { steps } = hydrateForm(
    {
      ...recipe,
      steps: recipe.steps.map((step) => ({
        ...step,
        elements: step.elements.filter((el) =>
          getRegistryItem(el.ref, catalog),
        ),
      })),
    },
    catalog,
  );
  return steps as unknown as HydratedStep[];
}

export function checkNationalIdNaming(
  recipe: ServiceContractRecipe,
  relative: string,
): string[] {
  const isPinned = (field: HydratedField) =>
    GENERIC_NATIONAL_ID_FIELDS.includes(`${recipe.formId}/${field.fieldId}`);

  const errors: string[] = [];
  for (const { stepId, elements: fields = [] } of hydratedSteps(recipe)) {
    const isIdField = (field: HydratedField) =>
      hasIdFormat(field) || isPinned(field);
    // Neighbours are the step's own fields, where the passport toggle sits.
    const stepAsksForId = fields.some(isIdField);
    for (const field of fields) {
      const where = `${relative}: ${stepId}.${field.fieldId}`;
      if (isIdField(field)) {
        errors.push(
          ...checkNationalIdWording(where, field, {
            idFormat: hasIdFormat(field),
          }),
        );
      } else if (stepAsksForId) {
        errors.push(...checkNeighbourWording(where, field));
      }
    }
  }
  return errors;
}

/**
 * Every pinned field must still exist across all the recipes. Without this, a
 * renamed form or field would stop being checked and nothing would say so.
 */
export function checkPinnedIdFieldsExist(
  recipes: ServiceContractRecipe[],
): string[] {
  const seen = new Set(
    recipes.flatMap((recipe) =>
      hydratedSteps(recipe).flatMap(({ elements = [] }) =>
        elements.map((field) => `${recipe.formId}/${field.fieldId}`),
      ),
    ),
  );
  return GENERIC_NATIONAL_ID_FIELDS.filter((pinned) => !seen.has(pinned)).map(
    (pinned) =>
      `${pinned}: no recipe has this pinned national ID field; if it was renamed or removed, update GENERIC_NATIONAL_ID_FIELDS in scripts/national-id-guards.ts`,
  );
}
