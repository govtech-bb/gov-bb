/**
 * project-dawn-application.smoke.spec.ts
 *
 * Live, on-demand smoke test for the "Apply for Project Dawn" form (formId
 * `project-dawn-application`).
 *
 * Drives the real form, fills every visible/required field with valid data,
 * SUBMITS FOR REAL, and asserts the confirmation screen. The form has two
 * email processors (applicant and MDA), so run it with SMOKE_SUBMISSION_TOKEN
 * set to drop them. The recipe is a draft, so a run also needs PREVIEW_TOKEN.
 *
 * Like the other smoke specs this lives under e2e/smoke and runs only via
 * playwright.smoke.config.ts. Shared helpers live in ../helpers/smoke.
 *
 * Notes (from the recipe contract):
 *  - `date-of-birth` has no age limit. Under 16 shows `age-under-16-notice`
 *    and over 35 shows `age-over-35-notice`; neither blocks the applicant.
 *  - Each of `first-choice`, `second-choice` and `third-choice` asks for an
 *    institution, then shows that institution's course select
 *    (`<n>-choice-<bcc|bvtb|sjpi>-course`). Only the first is required, and
 *    `third-choice` shows only once the second has an institution.
 *  - `medical-conditions` shows for "yes", and "other" reveals a text box.
 *  - The emergency contact's address shows only when it isn't the applicant's.
 *  - Address line 1 fields are address lookups, filled as plain text with the
 *    geocoder mocked so nothing reaches the metered provider.
 *
 * Test 1, aged 40, sees the age guidance, gives 3 choices (one for each
 * institution) and reveals the medical and emergency address fields.
 * Test 2, aged 20, sees no age guidance, gives only a first choice, so the
 * third choice is skipped, and takes the short medical and address routes.
 */
import { faker } from "@faker-js/faker";
import { expect, test, type Page } from "@playwright/test";
import {
  STEP_TIMEOUT,
  advance,
  expectStep,
  fillDate,
  fillField,
  mockGeocoder,
  openSmokeForm,
  selectDropdown,
  selectRadio,
  submitAndConfirm,
  tickCheckbox,
} from "../helpers/smoke";

const FORM_ID = "project-dawn-application";
const AGE_GUIDANCE = "Project Dawn is for people aged 16 to 35.";

/** A date of birth that gives `age` today, safely away from the birthday. */
function birthDateForAge(age: number): [number, number, number] {
  const d = new Date();
  d.setDate(15);
  d.setFullYear(d.getFullYear() - age);
  d.setMonth(d.getMonth() - 2);
  return [d.getDate(), d.getMonth() + 1, d.getFullYear()];
}

/** National ID in the YYMMDD-XXXX shape the field's mask and pattern expect. */
function nationalIdFor([day, month, year]: [number, number, number]): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(year % 100)}${pad(month)}${pad(day)}-${faker.string.numeric(4)}`;
}

async function fillApplicant(page: Page, age: number) {
  let step = expectStep(page, "applicant-details", { exact: true });
  await fillField(
    page,
    step,
    "applicant-first-name",
    faker.person.firstName("female"),
  );
  await fillField(page, step, "applicant-last-name", "Smoke");
  const dob = birthDateForAge(age);
  await fillDate(page, step, "date-of-birth", ...dob);
  const guidance = page.getByText(AGE_GUIDANCE);
  if (age < 16 || age > 35) await expect(guidance).toBeVisible();
  else await expect(guidance).toBeHidden();
  await selectRadio(page, step, "sex", "female");
  await selectDropdown(page, step, "country-of-birth", "barbados");
  await selectDropdown(page, step, "nationality", "barbadian");
  await fillField(page, step, "national-id-number", nationalIdFor(dob));
  await advance(page, step);

  step = expectStep(page, "contact-details", { exact: true });
  await fillField(page, step, "applicant-telephone", "246-234-5678");
  await fillField(page, step, "applicant-email", "smoke@example.com");
  await fillField(page, step, "applicant-address-line-1", "12 Smoke Test Road");
  await selectDropdown(page, step, "applicant-parish", "st-michael");
  await advance(page, step);

  step = expectStep(page, "work-and-education", { exact: true });
  await expect(page.getByText("already enrolled")).toBeVisible();
  await selectDropdown(page, step, "employment-status", "unemployed");
  await fillField(page, step, "highest-qualification", "5 CSECs");
  await advance(page, step);
}

async function choose(
  page: Page,
  n: "first" | "second" | "third",
  institution: string,
  course: string,
) {
  const step = expectStep(page, `${n}-choice`, { exact: true });
  await selectDropdown(page, step, `${n}-choice-institution`, institution);
  await selectDropdown(page, step, `${n}-choice-${institution}-course`, course);
  await advance(page, step);
}

async function fillEmergencyContact(page: Page, sameAddress: boolean) {
  const step = expectStep(page, "emergency-contact", { exact: true });
  await fillField(page, step, "emergency-first-name", "Ann");
  await fillField(page, step, "emergency-last-name", "Smoke");
  await fillField(page, step, "emergency-telephone", "246-234-5679");
  if (sameAddress) {
    await selectDropdown(page, step, "emergency-relationship", "parent");
    await selectRadio(page, step, "emergency-same-address", "yes");
  } else {
    await selectDropdown(page, step, "emergency-relationship", "other");
    await fillField(page, step, "emergency-relationship-other", "Guardian");
    await selectRadio(page, step, "emergency-same-address", "no");
    await fillField(page, step, "emergency-address-line-1", "14 Smoke Road");
    await selectDropdown(page, step, "emergency-parish", "christ-church");
  }
  await advance(page, step);
}

async function declareAndSubmit(page: Page) {
  let step = expectStep(page, "check-your-answers", { exact: true });
  await advance(page, step);
  step = expectStep(page, "declaration", { exact: true });
  await tickCheckbox(page, step, "declaration-confirmed", "confirmed");
  await submitAndConfirm(page, { heading: "Application submitted" });
}

test.describe("Project Dawn Application — Live Smoke", () => {
  test.beforeEach(async ({ page }) => {
    await mockGeocoder(page);
    await openSmokeForm(page, FORM_ID);
    await page.waitForURL((url) => !!url.searchParams.get("step"), {
      timeout: STEP_TIMEOUT,
    });
  });

  test("a 40-year-old sees the age guidance and submits 3 ranked choices", async ({
    page,
  }) => {
    await fillApplicant(page, 40);
    await choose(page, "first", "bvtb", "welding");
    await choose(page, "second", "sjpi", "plumbing");
    await choose(page, "third", "bcc", "baking-technology");

    const step = expectStep(page, "health", { exact: true });
    await selectRadio(page, step, "has-medical-conditions", "yes");
    await tickCheckbox(page, step, "medical-conditions", "asthma");
    await tickCheckbox(page, step, "medical-conditions", "other");
    await fillField(page, step, "medical-condition-other", "Smoke test");
    await fillField(page, step, "medication", "Inhaler");
    await advance(page, step);

    await fillEmergencyContact(page, false);
    await declareAndSubmit(page);
  });

  test("a 20-year-old submits with only a first choice", async ({ page }) => {
    await fillApplicant(page, 20);
    await choose(page, "first", "sjpi", "nail-care-design-1");
    await advance(page, expectStep(page, "second-choice", { exact: true }));

    const step = expectStep(page, "health", { exact: true });
    await selectRadio(page, step, "has-medical-conditions", "no");
    await advance(page, step);

    await fillEmergencyContact(page, true);
    await declareAndSubmit(page);
  });
});
