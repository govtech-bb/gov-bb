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
  questionErrorsV2,
  richTextContextV2,
  validatorsFromV2,
} from "./question-view";

// Responsible for one v2 questions page (#4237), in v1's step markup
// (ActiveStep in form-renderer.tsx): the heading, the error summary, the
// page's elements in order, then Continue and Previous through the step
// guard. Logic (#4238) is computed above and handed down, but not applied to
// rendering yet. Placement under options (#4239) and repeats (#4240,
// #4241) are not read here: every question shows, in page order.

type Run =
  | v2.ContentBlock[]
  | { model: QuestionModel; validators: FieldValidationProperties };

export function QuestionPageV2({
  form,
  formMeta,
  logic,
  pageIndex,
  navigateToStep,
  completeAndContinue,
  previewToken,
}: {
  form: AnyFormApi;
  formMeta: FormMetaV2;
  /** The logic result (#4238), from one useLogicV2 call above this page. */
  logic: LogicResult;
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
    () => richTextContextV2(formMeta, logic),
    [formMeta, logic],
  );
  // A validator or Continue reads the result as of the last render.
  const logicRef = React.useRef(logic);
  logicRef.current = logic;

  // Consecutive content blocks share one ContentBlocks, so its grouping
  // holds (#4235). A validator reads the logic result as it is when it runs.
  const runs = React.useMemo(() => {
    const getContext = () => richTextContextV2(formMeta, logicRef.current);
    const byId = new Map(page.questions.map((m) => [m.question.id, m]));
    const out: Run[] = [];
    for (const element of page.elements) {
      const last = out.at(-1);
      if (element.type === "question") {
        const model = byId.get(element.id) as QuestionModel;
        out.push({ model, validators: validatorsFromV2(model, getContext) });
      } else if (Array.isArray(last)) {
        last.push(element);
      } else {
        out.push([element]);
      }
    }
    return out;
  }, [formMeta, page]);

  // A hidden question has no UI, so it is neither judged nor summarised. A
  // safeguard: validateQuestion returns [] for one today.
  const drawn = page.questions.filter((model) => model.drawn);

  const errors = useStore(
    form.store,
    (state) => {
      const found: FieldValidationErrors = {};
      for (const { name } of drawn) {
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

  const handleContinue = async () => {
    const results = await Promise.all(
      drawn.map((model) => form.validateField(model.name, "submit")),
    );
    const failed = drawn.filter((_, index) => results[index].length > 0);
    if (failed.length > 0) {
      // Named by key, with each failed rule's type (ruling 2 of #4237).
      const now = form.state.values;
      const context = richTextContextV2(formMeta, logicRef.current);
      trackEvent(
        "form-validation-error",
        buildValidationErrorPayload(
          formMeta.formId,
          formCategory(formMeta.formId),
          page.id,
          failed.map((model) => ({
            fieldId: model.key,
            codes: errorCodesV2(
              model.question,
              questionErrorsV2(model, now[model.name], context),
            ),
          })),
        ),
      );
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    completeAndContinue(page.id);
  };

  const handlePrevious = () => {
    trackEvent("form-step-back", {
      form: formMeta.formId,
      category: formCategory(formMeta.formId),
      step: page.id,
    });
    navigateToStep(formMeta.pages[pageIndex - 1].id);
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
            <RichText value={page.title} context={context} />
          </ServiceHeading>
        )}
        <ErrorSummary errors={errors} />

        <div className="form-page__step">
          {runs.map((run) =>
            Array.isArray(run) ? (
              <ContentBlocks key={run[0].id} blocks={run} context={context} />
            ) : (
              <FieldView
                key={run.model.name}
                form={form}
                field={fieldViewModelFromV2(run.model, page.id, context)}
                validationProperties={run.validators}
                formId={formMeta.formId}
                previewToken={previewToken}
              />
            ),
          )}

          <ButtonGroup>
            {pageIndex > 0 && (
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
