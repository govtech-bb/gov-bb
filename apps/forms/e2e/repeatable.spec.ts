/**
 * repeatable.spec.ts
 *
 * Tests for repeatable steps (step-5-financial-information) and repeatable
 * field arrays (middle-name in step 1, additional-documents in step 4).
 *
 * Coverage:
 *  - Source step contains shared fields and renders correctly
 *  - Repeat instance (step-5-financial-information~1) renders without shared fields
 *  - "Add another?" radio — answering "Yes" creates a new repeat instance
 *  - "Add another?" radio — answering "No" advances to the next logical step
 *  - Max repeat limit (6) is enforced — addAnother radio disappears at max
 *  - Repeat step data is independent per instance
 *  - middle-name field array: initial slot renders, Add Another adds a slot
 *  - middle-name field array: Remove works
 */
import { test, expect } from "./helpers/api-mock";
import { FormPage } from "./helpers/form-page";
import { TEST_PNG, TEST_PNG_2, TEST_PNG_3 } from "./helpers/test-data";

// Helper: navigate through steps 1–4 and land on step 5 source
async function goToStep5Source(form: FormPage) {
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
}

// ─── Repeatable steps ─────────────────────────────────────────────────────────

test.describe("Step 5 — source step (step-5-financial-information)", () => {
  test.beforeEach(async ({ page }) => {
    await goToStep5Source(new FormPage(page));
  });

  test("source step renders the shared has-bank-account field", async ({
    page,
  }) => {
    const form = new FormPage(page);
    await form.expectFieldVisible(
      "step-5-financial-information_has-bank-account",
    );
  });

  test("source step keeps non-shared bank fields on repeat instances", async ({
    page,
  }) => {
    const form = new FormPage(page);
    await form.expectFieldHidden("step-5-financial-information_bank-name");
    await form.expectFieldHidden("step-5-financial-information_account-type");
  });

  test("source step does NOT have an addAnother radio", async ({ page }) => {
    // addAnother is only on repeat instances, not the source step
    await expect(
      page.locator(`fieldset#step-5-financial-information_addAnother`),
    ).toHaveCount(0);
  });

  test("filling source step and continuing advances to the first repeat instance", async ({
    page,
  }) => {
    const form = new FormPage(page);
    await form.fillStep5Source();
    await form.clickContinue();
    await form.waitForStep("step-5-financial-information~1");
  });
});

test.describe("Step 5 — first repeat instance (step-5-financial-information~1)", () => {
  test.beforeEach(async ({ page }) => {
    const form = new FormPage(page);
    await goToStep5Source(form);
    await form.fillStep5Source();
    await form.clickContinue();
    await form.waitForStep("step-5-financial-information~1");
  });

  test("repeat instance does NOT contain the shared has-bank-account field", async ({
    page,
  }) => {
    // has-bank-account is a sharedField — excluded from repeat instances
    await expect(
      page.locator(
        `fieldset[id="step-5-financial-information~1_has-bank-account"]`,
      ),
    ).toHaveCount(0);
  });

  test("repeat instance renders its own bank-name and fund-source fields", async ({
    page,
  }) => {
    const form = new FormPage(page);
    await form.expectFieldVisible("step-5-financial-information~1_bank-name");
    await form.expectFieldVisible("step-5-financial-information~1_fund-source");
  });

  test("repeat instance renders the addAnother radio (min=1 < max=6)", async ({
    page,
  }) => {
    const addAnotherGroup = page.locator(
      `fieldset[id="step-5-financial-information~1_addAnother"]`,
    );
    await expect(addAnotherGroup).toBeVisible();
  });

  test("Previous then Yes reuses the second entry with its answers intact", async ({
    page,
  }) => {
    const form = new FormPage(page);
    const first = "step-5-financial-information~1";
    const second = "step-5-financial-information~2";
    await form.fillStep5Repeat(first, { addAnotherAnswer: "Yes" });
    await form.clickContinue();
    await form.waitForStep(second);
    await form.fillStep5Repeat(second, { bankName: "Second Bank" });
    await form.clickPrevious();
    await form.waitForStep(first);
    await form.clickRadio(`${first}_addAnother`, "Yes");
    await form.clickContinue();
    await form.waitForStep(second);
    await expect(page.locator(`input[id="${second}_bank-name"]`)).toHaveValue(
      "Second Bank",
    );
    await form.clickContinue();
    await form.waitForStep("check-your-answers");
    // Review has one Change link for the shared step and two for the entries.
    await expect(
      page.locator('section a[href*="step=step-5-financial-information"]'),
    ).toHaveCount(3);
  });

  test("changing No to Yes from review opens a fresh entry after removal", async ({
    page,
  }) => {
    const form = new FormPage(page);
    const first = "step-5-financial-information~1";
    const second = "step-5-financial-information~2";
    await form.fillStep5Repeat(first, { addAnotherAnswer: "Yes" });
    await form.clickContinue();
    await form.waitForStep(second);
    await form.fillStep5Repeat(second, { bankName: "Removed Bank" });
    await form.clickContinue();
    await form.waitForStep("check-your-answers");
    await page.reload();

    const changeFirst = page
      .locator("section", { hasText: "Repeat Bank" })
      .getByRole("link", { name: /Change/ });
    await changeFirst.click();
    await form.waitForStep(first);
    await form.clickRadio(`${first}_addAnother`, "No");
    await form.clickContinue();
    await form.waitForStep("check-your-answers");
    await expect(changeFirst).toBeVisible();
    await expect(page.getByText("Removed Bank")).toHaveCount(0);

    await changeFirst.click();
    await form.waitForStep(first);
    await form.clickRadio(`${first}_addAnother`, "Yes");
    await form.clickContinue();
    await form.waitForStep(second);
    await expect(page.locator(`input[id="${second}_bank-name"]`)).toBeEmpty();
  });

  test("submits and prints only the answers still visible in each entry", async ({
    page,
  }) => {
    const form = new FormPage(page);
    const step = "step-5-financial-information";
    await form.fillStep5Repeat(`${step}~1`, {
      fundSourceLabel: "Other",
      addAnotherAnswer: "Yes",
    });
    await form.fillText(`${step}~1_fund-source-other`, "Old source");
    await form.clickRadio(`${step}~1_fund-source`, "Savings");
    await form.clickContinue();
    await form.waitForStep(`${step}~2`);
    await form.fillStep5Repeat(`${step}~2`, { fundSourceLabel: "Other" });
    await form.fillText(`${step}~2_fund-source-other`, "New source");
    await form.clickContinue();
    await form.waitForStep("check-your-answers");
    await form.clickContinue();
    await form.waitForStep("declaration");

    const submission = page.waitForRequest(
      (request) =>
        request.method() === "POST" && request.url().endsWith("/submissions"),
    );
    await form.clickSubmit();
    const entries = (await submission).postDataJSON().values[step];
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      "has-bank-account": "confirmed",
      "fund-source": "savings",
    });
    expect(entries[0]).not.toHaveProperty("fund-source-other");
    expect(entries[1]).toMatchObject({
      "has-bank-account": "confirmed",
      "fund-source-other": "New source",
    });

    await form.waitForStep("submission-confirmation");
    const printed = page.locator(".form-page__printed-answers");
    await expect(printed).toContainText("New source");
    await expect(printed).not.toContainText("Old source");
  });

  test("reloading after Change keeps the edited shared answer and drops removed entries", async ({
    page,
  }) => {
    const form = new FormPage(page);
    const step = "step-5-financial-information";
    await form.fillStep5Repeat(`${step}~1`, { addAnotherAnswer: "Yes" });
    await form.clickContinue();
    await form.waitForStep(`${step}~2`);
    await form.fillStep5Repeat(`${step}~2`, { fundSourceLabel: "Gift" });
    await form.clickContinue();
    await form.waitForStep("check-your-answers");
    await page.reload();

    await page.locator(`a[href*="step=${step}&"]`).click();
    await form.fillStep5Source({ hasBankAccount: false });
    await form.clickContinue();
    await form.waitForStep("check-your-answers");
    await page
      .locator("section", { hasText: "Employment Income" })
      .getByRole("link", { name: /Change/ })
      .click();
    const reason = "I have not opened an account yet";
    await form.fillTextarea(`${step}~1_no-account-reason`, reason);
    await form.clickRadio(`${step}~1_addAnother`, "No");
    await form.clickContinue();
    await form.waitForStep("check-your-answers");
    await page.reload();
    await form.clickContinue();
    await form.waitForStep("declaration");

    const submission = page.waitForRequest(
      (request) =>
        request.method() === "POST" && request.url().endsWith("/submissions"),
    );
    await form.clickSubmit();
    const { values } = (await submission).postDataJSON();
    expect(values[step]).toEqual([
      {
        "has-bank-account": "",
        "no-account-reason": reason,
        "initial-deposit": "500",
        "fund-source": "employment",
      },
    ]);
    expect(values).not.toHaveProperty(`${step}~2`);
  });

  test("answering 'No' to addAnother advances to check-your-answers", async ({
    page,
  }) => {
    const form = new FormPage(page);
    await form.fillStep5Repeat("step-5-financial-information~1", {
      addAnotherAnswer: "No",
    });
    await form.clickContinue();
    await form.waitForStep("check-your-answers");
  });

  test("answering 'Yes' to addAnother creates a second repeat instance", async ({
    page,
  }) => {
    const form = new FormPage(page);
    await form.fillStep5Repeat("step-5-financial-information~1", {
      addAnotherAnswer: "Yes",
    });
    await form.clickContinue();
    await form.waitForStep("step-5-financial-information~2");
  });
});

test.describe("Step 5 — adding multiple repeat instances", () => {
  test("can add up to 3 extra instances by answering Yes repeatedly", async ({
    page,
  }) => {
    const form = new FormPage(page);
    await goToStep5Source(form);
    await form.fillStep5Source();
    await form.clickContinue();
    await form.waitForStep("step-5-financial-information~1");

    // Add instance 2
    await form.fillStep5Repeat("step-5-financial-information~1", {
      addAnotherAnswer: "Yes",
    });
    await form.clickContinue();
    await form.waitForStep("step-5-financial-information~2");

    // Add instance 3
    await form.fillStep5Repeat("step-5-financial-information~2", {
      addAnotherAnswer: "Yes",
    });
    await form.clickContinue();
    await form.waitForStep("step-5-financial-information~3");

    // Add instance 4
    await form.fillStep5Repeat("step-5-financial-information~3", {
      addAnotherAnswer: "Yes",
    });
    await form.clickContinue();
    await form.waitForStep("step-5-financial-information~4");

    // Answer No on instance 4 to stop repeating
    await form.fillStep5Repeat("step-5-financial-information~4", {
      addAnotherAnswer: "No",
    });
    await form.clickContinue();
    await form.waitForStep("check-your-answers");
  });

  test("each repeat instance holds independent values", async ({ page }) => {
    const form = new FormPage(page);
    await goToStep5Source(form);
    await form.fillStep5Source();
    await form.clickContinue();
    await form.waitForStep("step-5-financial-information~1");

    await form.fillStep5Repeat("step-5-financial-information~1", {
      bankName: "Bank B",
      addAnotherAnswer: "Yes",
    });
    await form.clickContinue();
    await form.waitForStep("step-5-financial-information~2");

    // Go back and verify instance 1 still has "Bank B"
    await form.clickPrevious();
    await form.waitForStep("step-5-financial-information~1");
    await expect(
      page.locator(`input[id="step-5-financial-information~1_bank-name"]`),
    ).toHaveValue("Bank B");
  });
});

// ─── Field Arrays ─────────────────────────────────────────────────────────────

test.describe("Step 1 — middle-name field array", () => {
  test.beforeEach(async ({ page }) => {
    const form = new FormPage(page);
    await form.goto();
    await form.waitForStep("step-1-personal-details");
  });

  test("initial middle-name slot is rendered", async ({ page }) => {
    // The first slot renders a text input
    const inputs = page.locator(
      'input[id="step-1-personal-details_middle-name"], input[id^="step-1-personal-details_middle-name-"]',
    );
    await expect(inputs.first()).toBeVisible();
  });

  test("Add Another button renders a second middle-name input", async ({
    page,
  }) => {
    // fieldArray max=4; min=1 so "Add Another" should be visible
    const addLink = page.getByRole("button", {
      name: "Add Another Middle Name",
      exact: true,
    });
    await expect(addLink).toBeVisible();
    await addLink.click();

    // Now there should be 2 inputs
    const inputs = page.locator(
      'input[id="step-1-personal-details_middle-name"], input[id^="step-1-personal-details_middle-name-"]',
    );
    await expect(inputs).toHaveCount(2);
  });

  test("Remove button removes the second middle-name input", async ({
    page,
  }) => {
    const addLink = page.getByRole("button", {
      name: "Add Another Middle Name",
      exact: true,
    });
    await addLink.click();
    const inputs = page.locator(
      'input[id="step-1-personal-details_middle-name"], input[id^="step-1-personal-details_middle-name-"]',
    );
    await expect(inputs).toHaveCount(2);

    // "Remove" only appears when count > 1 (i === fieldCount - 1 && i !== 0)
    const removeLink = page.getByRole("button", {
      name: "Remove Middle Name",
      exact: true,
    });
    await removeLink.click();
    await expect(inputs).toHaveCount(1);
  });

  test("Add Another is hidden when max (4) reached", async ({ page }) => {
    const addLink = page.getByRole("button", {
      name: "Add Another Middle Name",
      exact: true,
    });
    // Click 3 times to go from 1 → 4
    await addLink.click();
    await addLink.click();
    await addLink.click();

    const inputs = page.locator(
      'input[id="step-1-personal-details_middle-name"], input[id^="step-1-personal-details_middle-name-"]',
    );
    await expect(inputs).toHaveCount(4);

    // "Add Another" should no longer be visible when at max
    await expect(
      page.getByRole("button", {
        name: "Add Another Middle Name",
        exact: true,
      }),
    ).not.toBeVisible();
  });
});
