/**
 * landing-start.spec.ts
 *
 * Tests the smoke suite's landing hop (`startFromLanding` / `openSmokeForm` in
 * helpers/smoke.ts, #3008) against a fake landing start page. The live smokes
 * enter a form through landing's "Start now" link, so a Start link pointing at
 * the wrong host or form must fail the run — and fail BEFORE the click, or the
 * smoke would submit a real application into whichever environment the link
 * named.
 *
 * It also checks that `openSmokeForm` mocks the geocoder on both ways in
 * (#2572): a smoke that lost the mock would still pass against the live
 * provider, so only a test here notices.
 *
 * Routes registered in a test take precedence over the api-mock fixture's.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./helpers/api-mock";
import { openSmokeForm, startFromLanding } from "./helpers/smoke";

const LANDING = "https://landing.test";
const START_PATH = "/work-employment/master/start";
const START_URL = `${LANDING}${START_PATH}`;

/** Serve a landing start page whose only button is `link` (or none). */
async function serveStartPage(
  page: Page,
  link: string | null,
  label = "Start now",
): Promise<void> {
  const button = link
    ? `<a class="govbb-button" href="${link}">${label}</a>`
    : "";
  await page.route(`${LANDING}/**`, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><title>Start</title><main>${button}</main>`,
    }),
  );
}

test.describe("smoke landing hop", () => {
  test("follows Start now onto the form on the forms host", async ({
    page,
    baseURL,
  }) => {
    const formsOrigin = new URL(baseURL!).origin;
    await serveStartPage(page, `${formsOrigin}/forms/master`);

    await startFromLanding(page, START_URL, formsOrigin, "master");

    expect(new URL(page.url()).pathname).toBe("/forms/master");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });

  // The certificate start pages label the button "Start" (#3398).
  test("also follows a button labelled just Start", async ({
    page,
    baseURL,
  }) => {
    const formsOrigin = new URL(baseURL!).origin;
    await serveStartPage(page, `${formsOrigin}/forms/master`, "Start");

    await startFromLanding(page, START_URL, formsOrigin, "master");

    expect(new URL(page.url()).pathname).toBe("/forms/master");
  });

  test("fails on a Start link to another host, without following it", async ({
    page,
    baseURL,
  }) => {
    const formsOrigin = new URL(baseURL!).origin;
    await serveStartPage(page, "https://forms.other.test/forms/master");

    await expect(
      startFromLanding(page, START_URL, formsOrigin, "master"),
    ).rejects.toThrow(/forms\.other\.test/);
    // Still on landing: a mismatched link must never be followed, or the
    // smoke would submit into the environment it points at.
    expect(page.url()).toBe(START_URL);
  });

  test("fails on a Start link to a different form", async ({
    page,
    baseURL,
  }) => {
    const formsOrigin = new URL(baseURL!).origin;
    await serveStartPage(page, `${formsOrigin}/forms/some-other-form`);

    await expect(
      startFromLanding(page, START_URL, formsOrigin, "master"),
    ).rejects.toThrow(/some-other-form/);
    expect(page.url()).toBe(START_URL);
  });

  test("fails on a relative Start link, which stays on landing's host", async ({
    page,
    baseURL,
  }) => {
    const formsOrigin = new URL(baseURL!).origin;
    await serveStartPage(page, "/forms/master");

    await expect(
      startFromLanding(page, START_URL, formsOrigin, "master"),
    ).rejects.toThrow(/landing\.test\/forms\/master/);
    expect(page.url()).toBe(START_URL);
  });

  test("reports the status when the start page itself is missing", async ({
    page,
    baseURL,
  }) => {
    await page.route(`${LANDING}/**`, (route) =>
      route.fulfill({ status: 404, body: "Not found" }),
    );

    await expect(
      startFromLanding(page, START_URL, new URL(baseURL!).origin, "master"),
    ).rejects.toThrow(/HTTP 404/);
  });

  test("names the suppressed button when landing renders no Start now", async ({
    page,
    baseURL,
  }) => {
    await serveStartPage(page, null);

    await expect(
      startFromLanding(page, START_URL, new URL(baseURL!).origin, "master"),
    ).rejects.toThrow(/unavailable/);
  });

  test("refuses a landing run for a spec with no start path", async ({
    page,
  }) => {
    const before = process.env.SMOKE_LANDING_URL;
    process.env.SMOKE_LANDING_URL = LANDING;
    try {
      await expect(openSmokeForm(page, "master")).rejects.toThrow(
        /landingStartPath/,
      );
    } finally {
      if (before === undefined) delete process.env.SMOKE_LANDING_URL;
      else process.env.SMOKE_LANDING_URL = before;
    }
  });
});

/**
 * Abort every `/geocode` request the smoke mock doesn't answer. Registered
 * before `openSmokeForm`, so the mock it installs takes precedence; without
 * the mock the lookups below fail here instead of reaching a provider.
 */
async function blockGeocoder(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname.includes("/geocode"),
    (route) => route.abort(),
  );
}

/** The three provider-backed endpoints answer from the smoke mock. */
async function expectGeocoderMocked(page: Page): Promise<void> {
  const answers = await page.evaluate(async () => {
    const get = async (path: string) => {
      const res = await fetch(path);
      return { status: res.status, body: await res.json() };
    };
    return {
      lookup: await get("/geocode?q=gun%20hill"),
      reverse: await get("/geocode/reverse?lat=13.139&lon=-59.556"),
      place: await get("/geocode/place/any-id"),
    };
  });
  expect(answers.lookup.body[0]?.parish).toBe("st-george");
  expect(answers.reverse.body.parish).toBe("st-george");
  expect(answers.place.status).toBe(404);
}

test.describe("smoke geocoder mock (#2572)", () => {
  test("openSmokeForm mocks the geocoder when it opens the form directly", async ({
    page,
  }) => {
    await blockGeocoder(page);

    await openSmokeForm(page, "master");

    await expectGeocoderMocked(page);
  });

  test("openSmokeForm mocks the geocoder when it enters through landing", async ({
    page,
    baseURL,
  }) => {
    await blockGeocoder(page);
    await serveStartPage(page, `${new URL(baseURL!).origin}/forms/master`);
    const before = process.env.SMOKE_LANDING_URL;
    process.env.SMOKE_LANDING_URL = LANDING;
    try {
      await openSmokeForm(page, "master", { landingStartPath: START_PATH });
    } finally {
      if (before === undefined) delete process.env.SMOKE_LANDING_URL;
      else process.env.SMOKE_LANDING_URL = before;
    }

    await expectGeocoderMocked(page);
  });
});
