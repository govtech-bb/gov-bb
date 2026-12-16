import type { Primitive } from "@govtech-bb/form-types";
import { defaultValidationMessage } from "./default-messages";
import { requiredMessageDefect } from "./required-message";
import type { FieldErrorEntry } from "./types";

// The values a choice field accepts: its options as served, so the "Other" a
// recipe adds with `includeOther` (#3949) is in the list only when the flag is
// set. `null` means the field has no options to choose from.
function listedValues(field: Primitive): Set<string> | null {
  switch (field.htmlType) {
    case "radio":
    case "select":
    case "checkbox":
      return new Set((field.options ?? []).map((o) => o.value));
    case "checkbox-accordion":
      return new Set(
        (field.groups ?? []).flatMap((g) => g.options.map((o) => o.value)),
      );
    default:
      return null;
  }
}

// `required` decides whether a blank answer is allowed. A cleared select and an
// unticked single checkbox send "", which `isEmpty` does not count as empty for
// those types, so blank is judged here rather than reusing it.
const isBlank = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Array.isArray(value) && value.length === 0);

function isListed(field: Primitive, value: unknown, listed: Set<string>) {
  const one = (item: unknown) => typeof item === "string" && listed.has(item);
  if (Array.isArray(value)) {
    return field.htmlType === "checkbox" ||
      field.htmlType === "checkbox-accordion"
      ? value.every(one)
      : false;
  }
  // A checkbox with one option (a declaration) sends that option as a string.
  return field.htmlType !== "checkbox-accordion" && one(value);
}

// A stale answer matches no option, so the question looks unanswered: the
// field's own required message ("Select your parish") is the right thing to
// say. It must name the question (#2227), so a field-less one, or a field
// that isn't required, gets the default instead.
function message(field: Primitive): string {
  const required = field.validations?.required;
  if (
    required &&
    required.value !== false &&
    typeof required.error === "string" &&
    requiredMessageDefect(field) === null
  ) {
    return required.error;
  }
  return defaultValidationMessage("invalid_option");
}

/**
 * The error for an answer that is not one of a choice field's options, or
 * `null` when the answer is listed, blank, or the field has no options (#3666).
 * Browsers only offer listed options, so this meets a hand-made submission or
 * a draft saved before an option was renamed or removed.
 */
export function invalidOptionEntry(
  field: Primitive,
  value: unknown,
): FieldErrorEntry | null {
  const listed = listedValues(field);
  if (!listed || isBlank(value) || isListed(field, value, listed)) return null;
  return { code: "invalid_option", message: message(field) };
}
