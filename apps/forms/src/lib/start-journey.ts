import { adoptJourneyId, configureJourney } from "./analytics";

/** The feedback form that other forms' confirmation pages link to. */
export const EXIT_SURVEY_FORM_ID = "exit-survey";

// As forgiving as the router, which ignores case and repeated slashes and
// decodes the path: any address that opens the survey must count as the survey.
const EXIT_SURVEY_PATH = new RegExp(`^/+forms/+${EXIT_SURVEY_FORM_ID}/*$`, "i");

function isExitSurvey(pathname: string): boolean {
  try {
    return EXIT_SURVEY_PATH.test(decodeURIComponent(pathname));
  } catch {
    // A malformed address, such as a cut-off %E0. This runs before the app
    // renders, so throwing would leave a blank page.
    return false;
  }
}

/**
 * Turn on journey events for this page load. The exit survey opens in the same
 * tab as the application, and the API logs the journey ID with each
 * submission, so sharing the tab's ID would let someone match a named
 * applicant to their survey answers (#4460). Decided once per page load, which
 * is enough: the link to the survey loads a new page.
 */
export function startJourney(url: string | undefined): void {
  configureJourney({
    url,
    app: "forms",
    ownJourneyId: isExitSurvey(window.location.pathname),
  });
  adoptJourneyId();
}
