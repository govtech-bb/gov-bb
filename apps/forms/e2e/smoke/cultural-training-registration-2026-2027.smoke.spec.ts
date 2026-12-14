/**
 * cultural-training-registration-2026-2027.smoke.spec.ts
 *
 * Live, on-demand smoke test for the "Register for the National Community
 * Cultural Training Programme" form (formId
 * `cultural-training-registration-2026-2027`).
 *
 * Drives the real form, fills every visible/required field with valid data,
 * SUBMITS FOR REAL, and asserts the confirmation screen. The form has two
 * email processors (applicant or parent/guardian, and MDA), so run it with
 * SMOKE_SUBMISSION_TOKEN set to drop them. The recipe is a draft, so a run
 * also needs PREVIEW_TOKEN.
 *
 * Like the other smoke specs this lives under e2e/smoke and runs only via
 * playwright.smoke.config.ts. Shared helpers live in ../helpers/smoke.
 *
 * Notes (from the recipe contract):
 *  - `who-are-you-registering` picks the route. "someone-else" shows the
 *    `guardian-details` and `guardian-contact-details` steps before the young
 *    person's details. "myself" with an age under 17 shows `parent-details`
 *    and `parent-contact-details` after them. "myself" aged 17 or over shows
 *    neither.
 *  - `date-of-birth` only accepts ages 9 to 21. Within that, the age picks
 *    the route (under 17 shows the parent steps).
 *  - On the "myself" route, `applicant-email` and `applicant-telephone` show
 *    (required) at 17 or over, and optional `young-applicant-email` and
 *    `young-applicant-telephone` show under 17. The "someone-else" route
 *    shows optional `young-person-email` and `young-person-telephone` instead.
 *  - `emergency-contact` comes straight after the contact details steps
 *    (after `parent-contact-details`, which may be hidden). It is skipped when
 *    the guardian or parent says they are the emergency contact.
 *  - Address line 1 fields are address lookups. They are filled as plain text
 *    (no suggestion picked), with the geocoder mocked so nothing reaches the
 *    metered provider.
 *  - The declaration step shows one parent or guardian agreement checkbox on
 *    the two parent routes (`guardian-confirmed` or `parent-confirmed`) and
 *    none for "myself" aged 17 or over.
 *  - `experience` asks `has-<area>-experience` for each area ticked in
 *    `training-areas`. Level, years and place trained (`<area>-level`,
 *    `<area>-experience-years`, `<area>-training-place`) show only for the
 *    areas answered "yes".
 *
 * Test 1, a parent registering a 12-year-old, reveals the school name,
 * experience for 1 of its 2 areas, medical conditions "allergies" and "other",
 * a club, "Other" for how they found out, and a separate
 * emergency contact with their own address. The young person doesn't live with
 * the parent, so their own address fields show once that question is answered.
 * Test 2, a 16-year-old registering themselves, takes the parent route and
 * leaves their own email and telephone blank. The parent lives with them and
 * is their emergency contact, so that step is skipped. The experience,
 * medical and clubs questions are answered "no".
 * Test 3, a 20-year-old registering themselves, sees no parent steps and no
 * parent agreement, gives the required email (the confirmation goes there),
 * and reveals "Tell us what you are doing", the emergency contact step and
 * its "Other" relationship box.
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

const FORM_ID = "cultural-training-registration-2026-2027";

/** A date of birth that gives `age` today, safely away from the birthday. */
function birthDateForAge(age: number): [number, number, number] {
  const d = new Date();
  d.setFullYear(d.getFullYear() - age);
  d.setMonth(d.getMonth() - 2);
  return [d.getDate(), d.getMonth() + 1, d.getFullYear()];
}

/** National ID in the YYMMDD-XXXX shape the field's mask and pattern expect. */
function nationalIdFor([day, month, year]: [number, number, number]): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(year % 100)}${pad(month)}${pad(day)}-${faker.string.numeric(4)}`;
}

async function fillName(page: Page, step: string, prefix: string) {
  await fillField(page, step, `${prefix}-first-name`, faker.person.firstName());
  await fillField(page, step, `${prefix}-last-name`, faker.person.lastName());
}

async function fillAddress(page: Page, step: string, prefix: string) {
  await fillField(page, step, `${prefix}-address-line-1`, "12 Smoke Test Road");
  await selectDropdown(page, step, `${prefix}-parish`, "st-michael");
}

async function openForm(page: Page) {
  await openSmokeForm(page, FORM_ID);
  await page.waitForURL((url) => !!url.searchParams.get("step"), {
    timeout: STEP_TIMEOUT,
  });
}

async function fillApplicantDetails(page: Page, age: number) {
  const step = expectStep(page, "applicant-details", { exact: true });
  await fillName(page, step, "applicant");
  const dob = birthDateForAge(age);
  await fillDate(page, step, "date-of-birth", ...dob);
  await selectRadio(page, step, "sex", "female");
  await selectDropdown(page, step, "country-of-birth", "barbados");
  // The ID field shows only once the nationality is Barbadian.
  await selectDropdown(page, step, "nationality", "barbadian");
  await fillField(page, step, "national-id-number", nationalIdFor(dob));
  await advance(page, step);
}

test.describe("Cultural Training Registration 2026-2027 — Live Smoke", () => {
  test.beforeEach(async ({ page }) => {
    await mockGeocoder(page);
  });

  test("a parent registers a 12-year-old, revealing the experience, medical and club fields", async ({
    page,
  }) => {
    await openForm(page);

    // ─── Who are you registering? ────────────────────────────────────────────
    let step = expectStep(page, "who-are-you-registering", { exact: true });
    await selectRadio(page, step, "who-are-you-registering", "someone-else");
    await advance(page, step);

    // ─── Your details (the parent or guardian) ───────────────────────────────
    step = expectStep(page, "guardian-details", { exact: true });
    await fillName(page, step, "guardian");
    await selectRadio(page, step, "guardian-relationship", "parent");
    await advance(page, step);

    // ─── Your contact details (the parent or guardian) ───────────────────────
    step = expectStep(page, "guardian-contact-details", { exact: true });
    await fillField(page, step, "guardian-email", "smoke-test@example.com");
    await fillField(page, step, "guardian-telephone", "246-421-1234");
    await fillAddress(page, step, "guardian");
    await selectRadio(page, step, "guardian-is-emergency-contact", "no");
    await advance(page, step);

    // ─── Their details ───────────────────────────────────────────────────────
    await fillApplicantDetails(page, 12);

    // ─── Their contact details: email and telephone are optional here ────────
    step = expectStep(page, "applicant-contact-details", { exact: true });
    await expect(
      page.locator(`[id="${step}_young-person-email"]`),
    ).toBeVisible();
    await expect(
      page.locator(`[id="${step}_applicant-email"]`),
      "the self-registering email field must not show on this route",
    ).toHaveCount(0);
    await expect(
      page.locator(`[id="${step}_young-person-address-line-1"]`),
      "the address must stay hidden until the same-address question is answered",
    ).toHaveCount(0);
    await selectRadio(page, step, "applicant-same-address-as-guardian", "yes");
    await expect(
      page.locator(`[id="${step}_young-person-address-line-1"]`),
    ).toHaveCount(0);
    await selectRadio(page, step, "applicant-same-address-as-guardian", "no");
    await fillAddress(page, step, "young-person");
    await advance(page, step);

    // ─── Their emergency contact (the guardian said they are not it) ─────────
    step = expectStep(page, "emergency-contact", { exact: true });
    await fillName(page, step, "emergency");
    await selectDropdown(page, step, "emergency-relationship", "grandparent");
    await fillField(page, step, "emergency-telephone", "246-421-5678");
    await selectRadio(page, step, "emergency-same-address", "no");
    await fillAddress(page, step, "emergency");
    await advance(page, step);

    // ─── Their school or work ────────────────────────────────────────────────
    step = expectStep(page, "school-or-work", { exact: true });
    await tickCheckbox(page, step, "current-status", "at-school-full-time");
    await fillField(page, step, "school-name", "Smoke Test Secondary School");
    await advance(page, step);

    // ─── The training they want ──────────────────────────────────────────────
    step = expectStep(page, "training", { exact: true });
    await tickCheckbox(page, step, "training-areas", "dance");
    await tickCheckbox(page, step, "training-areas", "drumming");
    await advance(page, step);

    // ─── Their experience: details only for the areas answered "yes" ─────────
    step = expectStep(page, "experience", { exact: true });
    await selectRadio(page, step, "has-dance-experience", "yes");
    await selectDropdown(page, step, "dance-level", "intermediate");
    await fillField(page, step, "dance-experience-years", "0");
    await fillField(page, step, "dance-training-place", "Church dance group");
    await expect(
      page.locator(`[id="${step}_has-violin-experience"]`),
      "an area that was not ticked must not be asked about",
    ).toHaveCount(0);
    // Drumming: "yes" reveals the details, then changing to "no" hides them.
    await selectRadio(page, step, "has-drumming-experience", "yes");
    await expect(page.locator(`[id="${step}_drumming-level"]`)).toBeVisible();
    await selectRadio(page, step, "has-drumming-experience", "no");
    await expect(
      page.locator(`[id="${step}_drumming-level"]`),
      "an area answered no must not ask for details",
    ).toHaveCount(0);
    await advance(page, step);

    // ─── Their health ────────────────────────────────────────────────────────
    step = expectStep(page, "health", { exact: true });
    await selectRadio(page, step, "has-medical-conditions", "yes");
    await tickCheckbox(page, step, "medical-conditions", "allergies");
    await fillField(
      page,
      step,
      "allergies-details",
      "Peanuts, severe. Carries an EpiPen.",
    );
    await tickCheckbox(page, step, "medical-conditions", "other");
    await fillField(page, step, "medical-condition-other", "Mild eczema");
    await advance(page, step);

    // ─── Clubs and groups ────────────────────────────────────────────────────
    step = expectStep(page, "clubs-and-groups", { exact: true });
    await selectRadio(page, step, "belongs-to-clubs", "yes");
    await fillField(page, step, "club-name", "Smoke Test Youth Club");
    await advance(page, step);

    step = expectStep(page, "how-did-you-find-out", { exact: true });
    await selectDropdown(page, step, "how-did-you-find-out", "other");
    await fillField(
      page,
      step,
      "how-did-you-find-out-other",
      "Youth commissioner",
    );
    await advance(page, step);

    // ─── Photos ──────────────────────────────────────────────────────────────
    step = expectStep(page, "photos", { exact: true });
    await selectRadio(page, step, "photo-permission", "yes");
    await advance(page, step);

    // ─── Check your answers → declaration ────────────────────────────────────
    step = expectStep(page, "check-your-answers", { exact: true });
    await advance(page, step);

    step = expectStep(page, "declaration", { exact: true });
    await tickCheckbox(page, step, "declaration-confirmed", "confirmed");
    await tickCheckbox(page, step, "guardian-confirmed", "confirmed");

    await submitAndConfirm(page, { heading: "Registration submitted" });
  });

  test("a 16-year-old registers themselves, with their parent as emergency contact", async ({
    page,
  }) => {
    await openForm(page);

    let step = expectStep(page, "who-are-you-registering", { exact: true });
    await selectRadio(page, step, "who-are-you-registering", "myself");
    await advance(page, step);

    // ─── Your details ────────────────────────────────────────────────────────
    await fillApplicantDetails(page, 16);

    // ─── Your contact details: email and telephone optional under 17 ─────────
    step = expectStep(page, "applicant-contact-details", { exact: true });
    for (const id of ["young-applicant-email", "young-applicant-telephone"]) {
      await expect(page.locator(`label[for="${step}_${id}"]`)).toContainText(
        "(optional)",
      );
    }
    await expect(
      page.locator(`[id="${step}_applicant-email"]`),
      "the 17-or-over email field must not show under 17",
    ).toHaveCount(0);
    await fillAddress(page, step, "applicant");
    await advance(page, step);

    // ─── Your parent or guardian (shown because under 17) ────────────────────
    step = expectStep(page, "parent-details", { exact: true });
    await fillName(page, step, "parent");
    await selectRadio(page, step, "parent-relationship", "guardian");
    await advance(page, step);

    step = expectStep(page, "parent-contact-details", { exact: true });
    await fillField(page, step, "parent-email", "smoke-test@example.com");
    await fillField(page, step, "parent-telephone", "246-421-1234");
    await selectRadio(page, step, "parent-same-address", "yes");
    await selectRadio(page, step, "parent-is-emergency-contact", "yes");
    await advance(page, step);

    // ─── Emergency contact is skipped: straight to school or work ────────────
    step = expectStep(page, "school-or-work", { exact: true });
    await tickCheckbox(page, step, "current-status", "not-working");
    await advance(page, step);

    // ─── The training you want ───────────────────────────────────────────────
    step = expectStep(page, "training", { exact: true });
    await tickCheckbox(page, step, "training-areas", "stilt-walking");
    await advance(page, step);

    step = expectStep(page, "experience", { exact: true });
    await selectRadio(page, step, "has-stilt-walking-experience", "no");
    await advance(page, step);

    step = expectStep(page, "health", { exact: true });
    await selectRadio(page, step, "has-medical-conditions", "no");
    await advance(page, step);

    step = expectStep(page, "clubs-and-groups", { exact: true });
    await selectRadio(page, step, "belongs-to-clubs", "no");
    await advance(page, step);

    step = expectStep(page, "how-did-you-find-out", { exact: true });
    await selectDropdown(
      page,
      step,
      "how-did-you-find-out",
      "community-outreach",
    );
    await advance(page, step);

    step = expectStep(page, "photos", { exact: true });
    await selectRadio(page, step, "photo-permission", "no");
    await advance(page, step);

    step = expectStep(page, "check-your-answers", { exact: true });
    await advance(page, step);

    step = expectStep(page, "declaration", { exact: true });
    await tickCheckbox(page, step, "declaration-confirmed", "confirmed");
    await tickCheckbox(page, step, "parent-confirmed", "confirmed");

    await submitAndConfirm(page, { heading: "Registration submitted" });
  });

  test("a 20-year-old registers themselves, with no parent steps", async ({
    page,
  }) => {
    await openForm(page);

    let step = expectStep(page, "who-are-you-registering", { exact: true });
    await selectRadio(page, step, "who-are-you-registering", "myself");
    await advance(page, step);

    await fillApplicantDetails(page, 20);

    // ─── Your contact details: email is required at 17 or over ───────────────
    step = expectStep(page, "applicant-contact-details", { exact: true });
    for (const id of ["applicant-email", "applicant-telephone"]) {
      await expect(
        page.locator(`label[for="${step}_${id}"]`),
      ).not.toContainText("(optional)");
    }
    await fillField(page, step, "applicant-email", "smoke-test@example.com");
    await fillField(page, step, "applicant-telephone", "246-230-1234");
    await fillAddress(page, step, "applicant");
    await advance(page, step);

    // ─── Your emergency contact: shown, as no parent step was answered ───────
    step = expectStep(page, "emergency-contact", { exact: true });
    await fillName(page, step, "emergency");
    await selectDropdown(page, step, "emergency-relationship", "other");
    await fillField(page, step, "emergency-relationship-other", "Godparent");
    await fillField(page, step, "emergency-telephone", "246-421-5678");
    await selectRadio(page, step, "emergency-same-address", "yes");
    await advance(page, step);

    // ─── School or work ──────────────────────────────────────────────────────
    step = expectStep(page, "school-or-work", { exact: true });
    await tickCheckbox(page, step, "current-status", "working-part-time");
    await tickCheckbox(page, step, "current-status", "other");
    await fillField(page, step, "current-status-other", "Volunteering");
    await advance(page, step);

    step = expectStep(page, "training", { exact: true });
    await tickCheckbox(page, step, "training-areas", "violin");
    await advance(page, step);

    step = expectStep(page, "experience", { exact: true });
    await selectRadio(page, step, "has-violin-experience", "no");
    await advance(page, step);

    step = expectStep(page, "health", { exact: true });
    await selectRadio(page, step, "has-medical-conditions", "no");
    await advance(page, step);

    step = expectStep(page, "clubs-and-groups", { exact: true });
    await selectRadio(page, step, "belongs-to-clubs", "no");
    await advance(page, step);

    step = expectStep(page, "how-did-you-find-out", { exact: true });
    await selectDropdown(
      page,
      step,
      "how-did-you-find-out",
      "friend-or-family",
    );
    await advance(page, step);

    step = expectStep(page, "photos", { exact: true });
    await selectRadio(page, step, "photo-permission", "yes");
    await advance(page, step);

    step = expectStep(page, "check-your-answers", { exact: true });
    await advance(page, step);

    step = expectStep(page, "declaration", { exact: true });
    await expect(
      page.locator(`[id="${step}_parent-confirmed"]`),
      "no parent agreement at 17 or over",
    ).toHaveCount(0);
    await tickCheckbox(page, step, "declaration-confirmed", "confirmed");

    await submitAndConfirm(page, { heading: "Registration submitted" });
  });
});
