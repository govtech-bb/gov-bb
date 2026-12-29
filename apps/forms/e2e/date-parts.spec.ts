import { test, expect } from "./helpers/api-mock";
import { FormPage } from "./helpers/form-page";

test("date answers keep only the requested parts through reload, submission and print", async ({
  page,
  baseURL,
}) => {
  const form = new FormPage(page);
  const validations = { required: { value: true } };
  const contract = {
    formId: "date-parts",
    title: "Date parts",
    version: "1.0.0",
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-01T00:00:00Z",
    steps: [
      {
        stepId: "dates",
        title: "Dates",
        elements: [
          {
            fieldId: "full",
            label: "Full date",
            htmlType: "date",
            validations,
          },
          {
            fieldId: "start",
            label: "Start date",
            htmlType: "date",
            dateParts: ["month", "year"],
            validations,
          },
          {
            fieldId: "end",
            label: "End year",
            htmlType: "date",
            dateParts: ["year"],
            validations,
          },
        ],
      },
      { stepId: "submission-confirmation", title: "Submitted", elements: [] },
    ],
  };
  await page.route("**/form-definitions/date-parts", (route) =>
    route.fulfill({
      headers: {
        "Access-Control-Allow-Origin": new URL(baseURL!).origin,
        "Access-Control-Allow-Credentials": "true",
      },
      json: { status: "success", data: contract },
    }),
  );
  await page.goto("/forms/date-parts");
  await form.fillDate("dates_full", 15, 11, 2023);
  await expect(
    page.locator("#dates_start-day, #dates_end-day, #dates_end-month"),
  ).toHaveCount(0);
  await form.fillText("dates_start-year", "2024");
  await form.fillText("dates_end-year", "2020");
  await form.clickContinue();
  await expect(form.errorSummary.getByRole("link")).toHaveText(
    "Start date must include a month",
  );
  await expect(page.locator('input[aria-invalid="true"]')).toHaveId(
    "dates_start-month",
  );

  await form.fillText("dates_start-month", "09");
  await form.clickContinue();
  await form.waitForStep("check-your-answers");
  await page.reload();
  await form.expectStepHeading("Check your answers");
  const reviewed = page.locator(".govbb-summary-section dd");
  await expect(reviewed).toHaveText([
    "November 15th, 2023",
    "September 2024",
    "2020",
  ]);
  const answers = await reviewed.allTextContents();

  const submission = page.waitForRequest(
    (request) =>
      request.method() === "POST" && request.url().endsWith("/submissions"),
  );
  await form.clickSubmit();
  expect((await submission).postDataJSON().values.dates).toEqual({
    full: { day: "15", month: "11", year: "2023" },
    start: { month: "09", year: "2024" },
    end: { year: "2020" },
  });
  await form.waitForStep("submission-confirmation");
  const printed = page.locator(".form-page__printed-answers-section dd");
  await expect(printed).toHaveText(answers);
  await page.reload();
  await expect(printed).toHaveText(answers);
});
