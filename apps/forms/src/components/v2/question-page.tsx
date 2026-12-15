import React from "react";
import { useStore, type AnyFormApi } from "@tanstack/react-form";
import { shallow } from "@tanstack/react-store";
import { Button, ButtonGroup, ServiceHeading } from "@govtech-bb/react";
import { isDateValidationError } from "@govtech-bb/form-validation";
import type { v2 } from "@govtech-bb/form-types";
import type {
  FieldValidationErrors,
  FieldValidationProperties,
} from "@forms/types";
import type { LogicResult } from "@govtech-bb/form-runtime";
import type { FormMetaV2, QuestionModel } from "@forms/lib";
import ErrorSummary from "../error-summary";
import { FieldView } from "../field-renderer/field-view";
import { buildValidationErrorPayload } from "../validation-error-event";
import { trackEvent } from "../../lib/analytics";
import { formCategory } from "../../lib/form-category";
import { ContentBlocks } from "./content-blocks";
import { RichText } from "./rich-text";
import {
  errorCodesV2,
  fieldViewModelFromV2,
  isShownV2,
  questionErrorsV2,
  richTextContextV2,
  validatorsFromV2,
} from "./question-view";

// Responsible for one v2 questions page (#4237), in v1's step markup
// (ActiveStep in form-renderer.tsx): the heading, the error summary, the
// page's elements in order, then Continue and Previous through the step
// guard. Placement under options (#4239) and repeats (#4240, #4241) are not
// read here: every question logic shows, shows in page order.
//
// Logic (#4238) is computed above and handed down; this page applies it:
// - Its title, and what shows: questions, their parts and options, content.
// - Continue judges only the questions logic shows, with its `required`.
//   Logic's `error` messages fail it: a question's on that question, after
//   its own, as v1 places a cross-field check's message; the page's in the
//   error summary only, linked to the page, from Continue on. Both reach
//   form-validation-error under the code "logic", the page's as `_step`.
// - Continue on a page whose completion logic turns off does nothing: v1 has
//   no such page, so it stays enabled. The step guard above follows goTo, as
//   the pages it skips are hidden.
// - Previous leads to the shown page before this one.

type Run =
  | v2.ContentBlock[]
  | { model: QuestionModel; validators: FieldValidationProperties };

export function QuestionPageV2({
  form,
  formMeta,
  logic,
  getLogic,
  today,
  pageIndex,
  navigateToStep,
  completeAndContinue,
  previewToken,
}: {
  form: AnyFormApi;
  formMeta: FormMetaV2;
  /** The logic result (#4238), from one useLogicV2 call above this page. */
  logic: LogicResult;
  /** The result for the answers as they are now, for validators. */
  getLogic: () => LogicResult;
  /** The `today` logic is judged on, for every answer context. */
  today: string;
  /** A `role: "questions"` page's place in `formMeta.pages`. */
  pageIndex: number;
  navigateToStep: (pageId: string) => void;
  completeAndContinue: (pageId: string) => void;
  /** `?preview=`, for file uploads on a form that isn't public. */
  previewToken?: string;
}) {
  const page = formMeta.pages[pageIndex];
  // Labels, hints and messages may name answers, so they follow them.
  const context = React.useMemo(
    () => richTextContextV2(formMeta, logic, today),
    [formMeta, logic, today],
  );

  // Consecutive content blocks share one ContentBlocks, so its grouping
  // holds (#4235). A validator reads the logic result as it is when it runs,
  // not as last rendered.
  const runs = React.useMemo(() => {
    const read = () => {
      const now = getLogic();
      return { logic: now, context: richTextContextV2(formMeta, now, today) };
    };
    const byId = new Map(page.questions.map((m) => [m.question.id, m]));
    const out: Run[] = [];
    for (const element of page.elements) {
      const last = out.at(-1);
      if (element.type === "question") {
        const model = byId.get(element.id) as QuestionModel;
        out.push({ model, validators: validatorsFromV2(model, read) });
      } else if (Array.isArray(last)) {
        last.push(element);
      } else {
        out.push([element]);
      }
    }
    return out;
  }, [formMeta, page, getLogic, today]);

  // A `hidden` question has no UI, and one logic hides isn't shown, so
  // neither is judged nor summarised.
  const shownIn = (result: LogicResult) =>
    page.questions.filter(
      (model) => model.drawn && isShownV2(model.question, result),
    );
  const shown = shownIn(logic);
  // The page's own messages show once Continue is pressed on it, then follow
  // the answers, as a field's do.
  const [checked, setChecked] = React.useState<string>();
  const pageErrors = checked === page.id ? (logic.errors[page.id] ?? []) : [];

  const fieldErrors = useStore(
    form.store,
    (state) => {
      const found: FieldValidationErrors = {};
      for (const { name } of shown) {
        const fieldErrors = state.fieldMeta[name]?.errors ?? [];
        if (fieldErrors.length === 0) continue;
        // A date's errors carry the parts to highlight; the summary needs
        // only the message.
        found[name] = fieldErrors.map((e: unknown) =>
          isDateValidationError(e) ? e.message : String(e),
        );
      }
      return found;
    },
    shallow,
  );
  const errors =
    pageErrors.length > 0
      ? { ...fieldErrors, [page.id]: pageErrors }
      : fieldErrors;

  const handleContinue = async () => {
    const now = getLogic();
    const judged = shownIn(now);
    const results = await Promise.all(
      judged.map((model) => form.validateField(model.name, "submit")),
    );
    setChecked(page.id);
    const failed = judged.filter((_, index) => results[index].length > 0);
    const onPage = now.errors[page.id] ?? [];
    if (failed.length > 0 || onPage.length > 0) {
      // Named by key, with each failed rule's type (ruling 2 of #4237).
      const values = form.state.values;
      const context = richTextContextV2(formMeta, now, today);
      trackEvent(
        "form-validation-error",
        buildValidationErrorPayload(
          formMeta.formId,
          formCategory(formMeta.formId),
          page.id,
          [
            ...failed.map((model) => ({
              fieldId: model.key,
              codes: errorCodesV2(
                model.question,
                questionErrorsV2(model, values[model.name], context, now),
              ),
            })),
            { fieldId: "_step", codes: onPage.map(() => "logic") },
          ],
        ),
      );
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    if (now.completion[page.id] === false) return;
    completeAndContinue(page.id);
  };

  const previous = formMeta.pages
    .slice(0, pageIndex)
    .filter(({ id }) => logic.visible[id])
    .at(-1);
  const handlePrevious = () => {
    if (!previous) return;
    trackEvent("form-step-back", {
      form: formMeta.formId,
      category: formCategory(formMeta.formId),
      step: page.id,
    });
    navigateToStep(previous.id);
  };

  const { navigation } = page;
  const description = page.description?.length ? (
    <RichText value={page.description} context={context} />
  ) : undefined;

  return (
    <div className="govbb-width-container govbb-main-wrapper govbb-grid-row">
      <div className="form-page govbb-grid-column-two-thirds-from-desktop">
        {page.questions.length === 0 ? (
          // A page of content only (an intro): its content carries its own
          // heading, so the page draws no h1 of its own, as v1's content step.
          <div className="govbb-service-heading mb-8">
            <p className="govbb-service-heading__service">
              {formMeta.formTitle}
            </p>
            {description && (
              <p className="govbb-service-heading__description">
                {description}
              </p>
            )}
          </div>
        ) : (
          <ServiceHeading
            service={formMeta.formTitle}
            description={description}
            className="mb-8"
          >
            <RichText value={logic.titles[page.id]} context={context} />
          </ServiceHeading>
        )}
        <ErrorSummary errors={errors} />

        {/* The error summary links the page's own messages here. */}
        <div className="form-page__step" id={page.id}>
          {runs.map((run) =>
            Array.isArray(run) ? (
              <ContentBlocks
                key={run[0].id}
                blocks={run}
                context={context}
                logic={logic}
              />
            ) : (
              isShownV2(run.model.question, logic) && (
                <FieldView
                  key={run.model.name}
                  form={form}
                  field={fieldViewModelFromV2(
                    run.model,
                    page.id,
                    context,
                    logic,
                  )}
                  validationProperties={run.validators}
                  formId={formMeta.formId}
                  previewToken={previewToken}
                />
              )
            ),
          )}

          <ButtonGroup>
            {previous && (
              <Button variant="secondary" onClick={handlePrevious}>
                {navigation?.backLabel ?? "Previous"}
              </Button>
            )}
            <Button onClick={handleContinue}>
              {navigation?.nextLabel ?? "Continue"}
            </Button>
          </ButtonGroup>
        </div>
      </div>
    </div>
  );
}
