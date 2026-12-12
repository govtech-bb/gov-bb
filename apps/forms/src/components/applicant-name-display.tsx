import { useStore, type AnyFormApi } from "@tanstack/react-form";
import type { DeclarantNameSource } from "@govtech-bb/form-types";
import type { ClientFormStep, FormValues } from "@forms/types";
import { getVisibleValues } from "@forms/lib";

interface ApplicantNameDisplayProps {
  form: AnyFormApi;
  steps: ClientFormStep[];
  declarantName?: DeclarantNameSource[];
  declarantLabel?: string;
}

/**
 * Field-id suffixes that identify the applicant's name parts, normalized to
 * lowercase with separators stripped. Recipes name these fields differently —
 * most use the `applicant-details` block (`applicant-first-name`, …), some use
 * camelCase ids (`firstName`, `otherNames`, … e.g. the temp-teacher form),
 * forms filled in on a child's behalf name the applicant the parent/guardian
 * (`parent-first-name`, … e.g. the summer-camp form), and the Environmental
 * Health licence forms address the applicant directly (`your-first-name`, …
 * e.g. the food-business and restaurant licence forms). Matching by normalized
 * field id lets one component resolve the name across all of them.
 */
const NAME_PART_IDS = {
  first: new Set([
    "firstname",
    "applicantfirstname",
    "parentfirstname",
    "yourfirstname",
  ]),
  middle: new Set([
    "middlename",
    "applicantmiddlename",
    "othernames",
    "applicantothernames",
    "parentmiddlenames",
    "yourmiddlename",
  ]),
  last: new Set([
    "lastname",
    "applicantlastname",
    "parentlastname",
    "yourlastname",
  ]),
};

const normalize = (value: string) => value.toLowerCase().replace(/[-_]/g, "");

/**
 * The field id is everything after the first `_` — the `${stepId}_` separator.
 * Step ids are hyphenated slugs so they never contain `_`, which keeps this
 * unambiguous (repeatable suffixes like `qualifications~1` stay on the stepId
 * side).
 */
const fieldIdOf = (key: string) => key.slice(key.indexOf("_") + 1);

/** First non-empty string value whose field id matches one of `ids`. */
function findNamePart(
  values: FormValues,
  ids: Set<string>,
): string | undefined {
  for (const [key, value] of Object.entries(values)) {
    if (typeof value !== "string" || value.trim() === "") continue;
    if (ids.has(normalize(fieldIdOf(key)))) return value;
  }
  return undefined;
}

type NameParts = { first?: string; middle?: string; last?: string };

const filled = (value: unknown) =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

/** The name parts of the first source on a visible step with a first or last
 * name. Only visible answers count, so a route the user switched away from
 * can't put its name on the declaration. */
function findDeclarantName(
  values: FormValues,
  steps: ClientFormStep[],
  sources: DeclarantNameSource[],
): NameParts {
  const visible = getVisibleValues(steps, values);
  for (const source of sources) {
    const answers = visible[source.stepId];
    if (!answers || Array.isArray(answers)) continue;
    const first = filled(answers[source.first]);
    const last = filled(answers[source.last]);
    if (!first && !last) continue;
    const middle = source.middle ? filled(answers[source.middle]) : undefined;
    return { first, middle, last };
  }
  return {};
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function ordinal(day: number): string {
  if (day >= 11 && day <= 13) return `${day}th`;
  const endings: Record<number, string> = { 1: "st", 2: "nd", 3: "rd" };
  return `${day}${endings[day % 10] ?? "th"}`;
}

/** The current local date in the content style guide's written format, e.g.
 * "December 11th, 2026". A numeric date like 11/12/2026 reads as 12 November
 * to anyone used to US dates. */
export function formatToday(date = new Date()): string {
  return `${MONTHS[date.getMonth()]} ${ordinal(date.getDate())}, ${date.getFullYear()}`;
}

export default function ApplicantNameDisplay({
  form,
  steps,
  declarantName,
  declarantLabel = "Applicant's name:",
}: ApplicantNameDisplayProps) {
  const formValues = useStore(
    form.store,
    (state) => state.values as FormValues,
  );

  const {
    first: firstName,
    middle: middleName,
    last: lastName,
  } = declarantName
    ? findDeclarantName(formValues, steps, declarantName)
    : {
        first: findNamePart(formValues, NAME_PART_IDS.first),
        middle: findNamePart(formValues, NAME_PART_IDS.middle),
        last: findNamePart(formValues, NAME_PART_IDS.last),
      };

  if (!firstName && !lastName) {
    return null;
  }

  const fullName = [firstName, middleName, lastName].filter(Boolean).join(" ");

  return (
    <div className="form-page__applicant">
      <p>
        <strong>{declarantLabel} </strong> {fullName}
      </p>
      <p>
        <strong>Date: </strong> {formatToday()}
      </p>
    </div>
  );
}
