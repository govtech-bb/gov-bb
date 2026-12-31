import type { JSX } from "react";
import { Fieldset, Hint, Input, Label } from "@govtech-bb/react";
import ErrorMessage from "../error-message";
import { parseDatePart } from "@forms/lib";
import {
  DATE_PARTS,
  pickDateParts,
  type DateValueInput,
} from "@govtech-bb/form-types";
import type { FieldRenderContext } from "./render-context";

const labels = { day: "Day", month: "Month", year: "Year" };

export function renderDateField(ctx: FieldRenderContext): JSX.Element {
  const {
    field,
    f,
    sharedProps,
    requiredProps,
    hintId,
    errorId,
    errorMessage,
    describedBy,
    labelClass,
    labelSuffix,
    partInvalid,
    commitChange,
  } = ctx;

  const value = f.state.value as DateValueInput | undefined;
  const parts = field.dateParts ?? DATE_PARTS;
  // The fieldset id is the ErrorSummary anchor target; the error is
  // described at the group level per the GOV.UK date input markup.
  return (
    <Fieldset id={field.id} role="group" aria-describedby={describedBy}>
      <legend className={labelClass("govbb-fieldset__legend")}>
        {field.label}
        {labelSuffix}
      </legend>
      {field.hint && <Hint id={hintId}>{field.hint}</Hint>}
      <ErrorMessage id={errorId} message={errorMessage} />
      <div className="govbb-date-input">
        {parts.map((part) => (
          <div className="govbb-date-input__part" key={part}>
            <Label htmlFor={`${field.id}-${part}`}>{labels[part]}</Label>
            <Input
              {...sharedProps}
              {...requiredProps}
              id={`${field.id}-${part}`}
              name={`${field.name}-${part}`}
              className={
                part === "year"
                  ? "govbb-date-input__field govbb-date-input__field--year"
                  : "govbb-date-input__field"
              }
              value={value?.[part] ?? ""}
              type="text"
              inputMode="numeric"
              aria-describedby={undefined}
              aria-invalid={partInvalid(part)}
              onChange={(e) =>
                commitChange({
                  ...(value && field.dateParts
                    ? pickDateParts(value, field.dateParts)
                    : value),
                  [part]: parseDatePart(e.target.value),
                })
              }
            />
          </div>
        ))}
      </div>
    </Fieldset>
  );
}
