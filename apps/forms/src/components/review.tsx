import React from "react";
import { useNavigate } from "@tanstack/react-router";
import type { EvaluatedFormView } from "@forms/lib";
import { Heading, Link } from "@govtech-bb/react";
import { buildApplicantAnswers } from "../lib/applicant-answers";
import AnswerRows from "./answer-rows";
import { trackEvent } from "../lib/analytics";
import { formCategory } from "../lib/form-category";

export default function Review({
  formId,
  view,
  previewToken,
  draftToken,
}: {
  formId: string;
  view: EvaluatedFormView;
  previewToken?: string;
  draftToken?: string;
}) {
  const navigate = useNavigate({ from: "/forms/$formId/" });

  // The href a new tab, middle-click or copied link uses. The click handler
  // keeps the whole current search; this has to carry the version tokens
  // itself, or the step opens the published form instead.
  const changeHref = (stepId: string) => {
    const params = new URLSearchParams({
      step: stepId,
      returnTo: "check-your-answers",
    });
    if (previewToken) params.set("preview", previewToken);
    if (draftToken) params.set("draft", draftToken);
    return `/forms/${formId}?${params}`;
  };

  const handleChangeClick =
    (stepId: string) => (event: React.MouseEvent<HTMLAnchorElement>) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      event.preventDefault();
      trackEvent("form-step-edit", {
        form: formId,
        category: formCategory(formId),
        step: stepId,
      });
      // returnTo brings Continue back here rather than through every later
      // step (#2812).
      void navigate({
        search: (prev: Record<string, unknown>) => ({
          ...prev,
          step: stepId,
          returnTo: "check-your-answers",
        }),
      });
    };

  return (
    <div>
      {buildApplicantAnswers(view)
        .filter(({ stepId }) => stepId !== "declaration")
        .map((section) => (
          <section key={section.stepId} className="govbb-summary-section">
            <div className="govbb-summary-section__header">
              <Heading as="h2" className="govbb-summary-section__title">
                {section.title}
              </Heading>
              <Link
                href={changeHref(section.stepId)}
                onClick={handleChangeClick(section.stepId)}
              >
                Change{" "}
                <span className="govbb-visually-hidden">{section.title}</span>
              </Link>
            </div>
            <AnswerRows section={section} />
          </section>
        ))}
    </div>
  );
}
