/**
 * get-hired-programme-application.smoke.spec.ts
 *
 * Live, on-demand smoke test for "Apply for the Get Hired programme"
 * (formId `get-hired-programme-application`).
 *
 * Drives the real form, fills every required field, SUBMITS FOR REAL and
 * asserts the confirmation screen. The email processor sends to
 * `contact-information.applicant-email`, so run it with SMOKE_SUBMISSION_TOKEN
 * set to drop it (ADR 0087). The recipe is a draft, so a run also needs
 * PREVIEW_TOKEN, and a local API needs the form in
 * PREVIEW_SUBMISSION_FORM_IDS. The CV upload needs S3 (or LocalStack).
 *
 * Route walked by the happy path:
 *  - demographic-information: a 28-year-old CARICOM national, so the over-25 note
 *    shows and the `right-to-work` step follows. "Yes" passes its `^yes$`
 *    stop.
 *  - contact-information: a second telephone number is added through
 *    "Add another telephone number".
 *  - tax-and-national-insurance: TAMIS and NIS left blank. The notice shows
 *    and the step still advances.
 *  - medical-history: "None of these", so no detail field.
 *  - emergency-contact: same address, so its address fields stay hidden.
 *
 * A second test checks the right-to-work stop. The Get Hired start page is
 * not built yet (#4307), so there is no `landingStartPath`: leave this spec
 * out of a SMOKE_LANDING_URL run.
 */
import { faker } from "@faker-js/faker";
import { test, expect, type Page } from "@playwright/test";
import {
  STEP_TIMEOUT,
  advance,
  expectStep,
  fillDate,
  fillField,
  openSmokeForm,
  selectDropdown,
  selectRadio,
  submitAndConfirm,
  tickCheckbox,
  uploadOne,
} from "../helpers/smoke";

const FORM_ID = "get-hired-programme-application";

const CV = {
  name: "cv.pdf",
  mimeType: "application/pdf",
  buffer: Buffer.from("%PDF-1.4\n%%EOF\n"),
};

async function fillDetails(page: Page, nationality: string): Promise<string> {
  const step = expectStep(page, "demographic-information", { exact: true });
  await fillField(page, step, "applicant-first-name", faker.person.firstName());
  await fillField(page, step, "applicant-last-name", faker.person.lastName());
  // 28 on any day of the year: over 25, so the eligibility note shows.
  await fillDate(
    page,
    step,
    "applicant-dob",
    1,
    1,
    new Date().getFullYear() - 28,
  );
  await expect(
    page.getByText("Your age may make you ineligible for Get Hired"),
  ).toBeVisible();
  await selectDropdown(page, step, "applicant-gender", "female");
  await fillField(page, step, "national-registration-number", "990101-0001");
  await selectDropdown(page, step, "country-of-birth", "jamaica");
  await selectDropdown(page, step, "applicant-nationality", nationality);
  return step;
}

test.describe("Get Hired programme application — Live Smoke", () => {
  test("submits the real form end-to-end and reaches the confirmation screen", async ({
    page,
  }) => {
    await openSmokeForm(page, FORM_ID);
    await page.waitForURL((url) => !!url.searchParams.get("step"), {
      timeout: STEP_TIMEOUT,
    });

    // ─── Your details ────────────────────────────────────────────────────────
    let step = await fillDetails(page, "caricom-national");
    await advance(page, step);

    // ─── Do you have the right to work in Barbados? ──────────────────────────
    step = expectStep(page, "right-to-work", { exact: true });
    await selectRadio(page, step, "eligible-to-work-in-barbados", "yes");
    await advance(page, step);

    // ─── Your contact details ────────────────────────────────────────────────
    step = expectStep(page, "contact-information", { exact: true });
    await fillField(
      page,
      step,
      "applicant-address",
      faker.location.streetAddress(),
    );
    await selectDropdown(page, step, "applicant-parish", "st-michael");
    await fillField(page, step, "applicant-email", "testing@govtech.bb");
    // fieldArray row 0 keeps the plain id; the added row gets a "-1" suffix.
    await fillField(page, step, "applicant-telephone", "246-418-1234");
    const secondPhone = page.locator(`[id="${step}_applicant-telephone-1"]`);
    await expect(secondPhone).toHaveCount(0);
    await page
      .getByRole("button", { name: "Add another telephone number" })
      .click();
    await expect(secondPhone).toBeVisible({ timeout: STEP_TIMEOUT });
    await secondPhone.fill("246-234-5678");
    await advance(page, step);

    // ─── Your education ──────────────────────────────────────────────────────
    step = expectStep(page, "education", { exact: true });
    await selectDropdown(
      page,
      step,
      "highest-education-level",
      "post-secondary-or-tertiary",
    );
    await selectDropdown(page, step, "highest-qualification", "cvqs");
    await advance(page, step);

    // ─── Your school or work ─────────────────────────────────────────────────
    step = expectStep(page, "current-status", { exact: true });
    await tickCheckbox(page, step, "applicant-current-status", "unemployed");
    await advance(page, step);

    // ─── Tax, National Insurance and bank account ────────────────────────────
    step = expectStep(page, "tax-and-national-insurance", { exact: true });
    await expect(
      page.getByText("You must give your TAMIS and National Insurance numbers"),
    ).toBeVisible();
    await selectRadio(page, step, "has-bank-account", "yes");
    await advance(page, step);

    // ─── Jobs you are interested in ──────────────────────────────────────────
    step = expectStep(page, "area-of-interest", { exact: true });
    await tickCheckbox(page, step, "area-of-interest", "cook");
    await advance(page, step);

    // ─── Upload your CV ──────────────────────────────────────────────────────
    step = expectStep(page, "cv", { exact: true });
    await uploadOne(page, step, "cv-upload", CV);
    await advance(page, step);

    // ─── Your health ─────────────────────────────────────────────────────────
    step = expectStep(page, "medical-history", { exact: true });
    await tickCheckbox(page, step, "medical-conditions", "none");
    await advance(page, step);

    // ─── Your emergency contact ──────────────────────────────────────────────
    step = expectStep(page, "emergency-contact", { exact: true });
    await fillField(
      page,
      step,
      "emergency-first-name",
      faker.person.firstName(),
    );
    await fillField(page, step, "emergency-last-name", faker.person.lastName());
    await fillField(page, step, "emergency-relationship", "Mother");
    await fillField(page, step, "emergency-telephone", "246-418-5678");
    await selectRadio(page, step, "emergency-same-address", "yes");
    await advance(page, step);

    // ─── Photos, videos and stories ──────────────────────────────────────────
    step = expectStep(page, "publicity-consent", { exact: true });
    await selectRadio(page, step, "publicity-consent", "yes");
    await advance(page, step);

    // ─── Check your answers → declaration ────────────────────────────────────
    step = expectStep(page, "check-your-answers", { exact: true });
    await advance(page, step);

    step = expectStep(page, "declaration", { exact: true });
    await tickCheckbox(page, step, "declaration-confirmed", "confirmed");

    await submitAndConfirm(page, { heading: "Application submitted" });
  });

  test("stops an applicant without the right to work in Barbados", async ({
    page,
  }) => {
    await openSmokeForm(page, FORM_ID);
    await page.waitForURL((url) => !!url.searchParams.get("step"), {
      timeout: STEP_TIMEOUT,
    });
    await advance(page, await fillDetails(page, "caricom-national"));

    const step = expectStep(page, "right-to-work", { exact: true });
    await selectRadio(page, step, "eligible-to-work-in-barbados", "no");
    await expect(page.locator(".govbb-warning-text")).toContainText(
      "You must have the right to work in Barbados to apply for Get Hired",
    );

    await page.getByRole("button", { name: /^Continue$/ }).click();
    await expect(page.locator(".govbb-error-summary")).toContainText(
      "You must have the right to work in Barbados to apply for this programme",
      { timeout: STEP_TIMEOUT },
    );
    expectStep(page, step, { exact: true });
  });
});
