import type {
  DeclarantNameSource,
  SubmissionValues,
} from "@govtech-bb/form-types";
import type { EvaluatedFormView } from "@forms/lib";
import { formatWrittenDate } from "../lib/written-date";

interface ApplicantNameDisplayProps {
  view: EvaluatedFormView;
  declarantName?: DeclarantNameSource[];
  declarantLabel?: string;
}

/**
 * Field ids that identify the applicant's name parts, normalized to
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

type NameParts = { first?: string; middle?: string; last?: string };

const filled = (value: unknown) =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

/** Recipes without a declared name source use the first visible match. */
function findNamePart(visible: SubmissionValues, ids: Set<string>) {
  for (const answers of Object.values(visible)) {
    for (const [fieldId, value] of Object.entries(answers)) {
      const part = filled(value);
      if (part && ids.has(normalize(fieldId))) return part;
    }
  }
}

/** The name parts of the first source on a visible step with a first or last
 * name. Only visible answers count, so a route the user switched away from
 * can't put its name on the declaration. */
function findDeclarantName(
  visible: SubmissionValues,
  sources: DeclarantNameSource[],
): NameParts {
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

export default function ApplicantNameDisplay({
  view,
  declarantName,
  declarantLabel = "Applicant's name:",
}: ApplicantNameDisplayProps) {
  const { visibleValues } = view;

  const {
    first: firstName,
    middle: middleName,
    last: lastName,
  } = declarantName
    ? findDeclarantName(visibleValues, declarantName)
    : {
        first: findNamePart(visibleValues, NAME_PART_IDS.first),
        middle: findNamePart(visibleValues, NAME_PART_IDS.middle),
        last: findNamePart(visibleValues, NAME_PART_IDS.last),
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
        <strong>Date: </strong> {formatWrittenDate()}
      </p>
    </div>
  );
}
