import {
  formatDateValue,
  isCompleteDateValue,
} from "@govtech-bb/form-validation";
import { resolveOptionDisplay } from "@govtech-bb/submission-summary";
import type { ClientPrimitive } from "@forms/types";
import type { EvaluatedFormView } from "./form-builder/helpers/behavior-helper";
import { getInstanceMarker } from "./form-builder/helpers/repeatable-helper";
import { formatWrittenDate } from "./written-date";

/** Only display text is kept on the receipt, never raw uploads or storage keys. */
export interface ApplicantAnswerSection {
  stepId: string;
  title: string;
  titleIsQuestion?: boolean;
  fields: { fieldId: string; label: string; value: string }[];
}

function answerText(field: ClientPrimitive, value: unknown): string {
  const { options, dateParts } = field;
  switch (field.htmlType) {
    case "date": {
      if (dateParts && dateParts.length < 3)
        return formatDateValue(value, dateParts);
      if (!isCompleteDateValue(value)) return "";
      const { day, month, year } = value;
      return formatWrittenDate(
        new Date(Number(year), Number(month) - 1, Number(day)),
      );
    }
    case "radio":
    case "select": {
      if (!options) return String(value ?? "");
      const label =
        options.find((option) => option.value === value)?.label ?? "";
      return field.htmlType === "select"
        ? label.replace("Saint ", "St ")
        : label;
    }
    case "checkbox": {
      if (!options) return String(value ?? "");
      // Follow the order on the question, not the order of clicks.
      const selected = Array.isArray(value) ? value : [value];
      return options
        .filter((option) => selected.includes(option.value))
        .map((option) => option.label)
        .join(", ");
    }
    case "checkbox-accordion":
      return Array.isArray(value)
        ? (resolveOptionDisplay(field, value) as string[]).join(", ")
        : "";
    case "file": {
      const names = Array.isArray(value)
        ? value
            .map((file) => file?.name)
            .filter((name) => typeof name === "string" && name.trim())
        : [];
      return names.join(", ") || "No file selected";
    }
    default:
      return Array.isArray(value)
        ? value
            .filter((item) => item != null && item !== "")
            .map(String)
            .join(", ")
        : String(value ?? "");
  }
}

/** Use the same visible questions and entry order on review and on the printed receipt. */
export function buildApplicantAnswers(
  view: EvaluatedFormView,
): ApplicantAnswerSection[] {
  return view.visibleSteps
    .filter(
      ({ stepId }) =>
        !["intro", "check-your-answers", "submission-confirmation"].includes(
          stepId,
        ),
    )
    .map((step) => {
      const questions = view.visibleFields(step).filter(
        (field) =>
          field.htmlType !== "show-hide" &&
          field.htmlType !== "content" &&
          // Only controls navigation and is never submitted (#2983).
          field.fieldId !== "addAnother" &&
          !field.ui?.hidden,
      );
      const fields = questions
        .map((field) => ({
          fieldId: field.fieldId,
          label: view.displayField(field).label,
          value: answerText(field, view.values[field.id]),
        }))
        .filter(({ value }) => value !== "");
      const marker = getInstanceMarker(step);
      const title = view.title(step);
      return {
        stepId: step.stepId,
        title: marker ? `${title} — ${marker.text}` : title,
        // Count questions, not answered rows. A blank follow-up still counts (#4368).
        titleIsQuestion:
          questions.length === 1 &&
          questions[0].ui?.hideLabel &&
          // The upload renderer shows its label even with hideLabel.
          questions[0].htmlType !== "file" &&
          title.trim() !== "",
        fields,
      };
    });
}
