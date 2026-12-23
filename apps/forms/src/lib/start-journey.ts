import { adoptJourneyId, configureJourney } from "./analytics";

/** The feedback form that other forms' confirmation pages link to. */
export const EXIT_SURVEY_FORM_ID = "exit-survey";

/**
 * Turn on journey events for this page load. The exit survey opens in the same
 * tab as the application, and the API logs the journey ID with each
 * submission, so sharing the tab's ID would let someone match a named
 * applicant to their survey answers (#4460). Decided once per page load, which
 * is enough: the link to the survey loads a new page.
 */
export function startJourney(url: string | undefined): void {
  const path = window.location.pathname.replace(/\/$/, "");
  configureJourney({
    url,
    app: "forms",
    ownJourneyId: path === `/forms/${EXIT_SURVEY_FORM_ID}`,
  });
  adoptJourneyId();
}
