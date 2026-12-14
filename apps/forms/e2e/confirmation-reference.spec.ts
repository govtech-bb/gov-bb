import { test } from "./helpers/api-mock";
import { FormPage } from "./helpers/form-page";
import { expectSubmissionReference } from "./helpers/smoke";
import { TEST_PNG, TEST_PNG_2, TEST_PNG_3 } from "./helpers/test-data";

// The confirmation page shows the Submission ID twice: once on screen, and once
// in the printed copy of the answers (#2805, #3041), which is hidden on screen.
// The live smoke and journey specs read the reference with a page-wide text
// match, which finds both and fails Playwright's strict mode — Journey 4 has
// failed this way on every staging run (#3861). This pins the shared check to
// the reference on screen, against the real confirmation page.
test("reads the Submission ID on screen, not the printed copy's", async ({
  page,
}) => {
  const form = new FormPage(page);
  await form.goto();

  await form.fillStep1();
  await form.clickContinue();
  await form.waitForStep("step-2-contact-information");
  await form.fillStep2();
  await form.clickContinue();
  await form.waitForStep("random-step");
  await form.clickContinue();
  await form.waitForStep("step-3-address-employment");
  await form.fillStep3();
  await form.clickContinue();
  await form.waitForStep("step-4-documents-uploads");
  await form.fillStep4(TEST_PNG, [TEST_PNG_2, TEST_PNG_3]);
  await form.clickContinue();
  await form.waitForStep("step-5-financial-information");
  await form.fillStep5Source();
  await form.clickContinue();
  await form.waitForStep("step-5-financial-information~1");
  await form.fillStep5Repeat("step-5-financial-information~1", {
    addAnotherAnswer: "No",
  });
  await form.clickContinue();
  await form.waitForStep("check-your-answers");
  await form.clickContinue();
  await form.waitForStep("declaration");
  await form.clickSubmit();
  await form.waitForStep("submission-confirmation");

  await expectSubmissionReference(page, "Submission ID", "TEST-REF-001");
});
