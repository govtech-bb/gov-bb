/**
 * exit-survey.smoke.spec.ts
 *
 * Live smoke test for the feedback survey (formId `exit-survey`), opened the way
 * a citizen opens it: from the "Give feedback" link on another form's
 * confirmation page, which names that form in `?source=`.
 *
 * It SUBMITS FOR REAL. The survey's only processor emails feedback@govtech.bb;
 * set SMOKE_SUBMISSION_TOKEN to the target API's value to stop that. The answer
 * is still saved, and the Mission 6 feed counts it, so the source is an `e2e-`
 * form: the feed leaves those out (mission6.service.ts).
 *
 * Run it on demand (see playwright.smoke.config.ts):
 *   SMOKE_BASE_URL=http://localhost:3000 pnpm --filter @govtech-bb/forms test:smoke exit-survey
 */
import { test, expect } from "@playwright/test";
import {
  advance,
  expectStep,
  selectRadio,
  submitAndConfirm,
} from "../helpers/smoke";

const SOURCE = "e2e-exit-survey-smoke";

test.describe("Exit survey — Live Smoke", () => {
  test("sends the survey with the last question left blank", async ({
    page,
  }) => {
    await page.goto(
      `/forms/exit-survey?step=difficulty-rating&source=${SOURCE}`,
    );

    // The step kept its old id when its question changed (#4459).
    let step = expectStep(page, "difficulty-rating", { exact: true });
    await expect(page.locator("h1")).toContainText("how satisfied were you");
    await selectRadio(page, step, "satisfaction-rating", "satisfied");
    await advance(page, step);

    step = expectStep(page, "able-to-complete", { exact: true });
    await selectRadio(page, step, "able-to-complete", "partly");
    await advance(page, step);

    step = expectStep(page, "alternative-channel", { exact: true });
    await selectRadio(page, step, "alternative-channel", "government-office");
    await advance(page, step);

    step = expectStep(page, "technical-problems", { exact: true });
    await selectRadio(page, step, "technical-problems", "no");
    await advance(page, step);

    step = expectStep(page, "areas-for-improvement", { exact: true });
    await advance(page, step);

    // Added by the forms app, not in the recipe.
    expectStep(page, "check-your-answers", { exact: true });
    const response = await submitAndConfirm(page, {
      heading: "Thank you for your feedback",
      subheading: "Your feedback has been submitted successfully.",
    });

    expect(response.request().postDataJSON().values).toMatchObject({
      "difficulty-rating": {
        "referring-service": SOURCE,
        "satisfaction-rating": "satisfied",
      },
    });
  });
});
