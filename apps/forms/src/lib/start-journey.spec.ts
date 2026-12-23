import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { FormMeta } from "@forms/types";

const JOURNEY_URL = "http://localhost:3001/journey";
const LANDING_ID = "6f1c2a4e-8b3d-4c5e-9f60-1a2b3c4d5e6f";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const submissionJourneyIds: (string | null)[] = [];
const server = setupServer(
  http.post("http://localhost:3001/submissions", ({ request }) => {
    submissionJourneyIds.push(request.headers.get("X-Journey-Id"));
    const now = "2026-12-23T12:00:00.000Z";
    return HttpResponse.json({
      status: "success",
      data: {
        id: "submission-1",
        createdAt: now,
        updatedAt: now,
        submittedAt: now,
        idempotencyKey: "key",
        formId: "form",
        status: "submitted",
        values: {},
        meta: null,
      },
    });
  }),
);

const beacon = vi.fn<(url: string, body: string) => boolean>(() => true);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

beforeEach(() => {
  Object.defineProperty(navigator, "sendBeacon", {
    value: beacon,
    configurable: true,
  });
});

afterEach(() => {
  beacon.mockClear();
  submissionJourneyIds.length = 0;
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

/**
 * One page load in this tab: fresh modules, as the browser gives each document,
 * with the tab's sessionStorage kept. Opens the form, sends it, and returns the
 * journey ID on its event and on its submission.
 */
async function openAndSubmit(url: string) {
  vi.resetModules();
  window.history.replaceState(null, "", url);
  const { startJourney } = await import("./start-journey");
  const { trackEvent, flushJourney } = await import("./analytics");
  const { postFormSubmission } = await import("./api/forms");

  startJourney(JOURNEY_URL);
  trackEvent("form-closed-view", { form: "form" });
  flushJourney();
  await postFormSubmission(
    { formId: "form", idempotencyKey: "key" } as FormMeta,
    {},
  );

  const [event] = JSON.parse(beacon.mock.lastCall![1]);
  return {
    event: event.journey_id as string,
    header: submissionJourneyIds.at(-1),
  };
}

describe("startJourney", () => {
  it.each([
    "/forms/exit-survey?step=difficulty-rating&source=passport",
    "/forms/exit-survey/?source=passport",
    `/forms/exit-survey?source=passport&jid=${LANDING_ID}`,
    // Other spellings the router opens as the survey.
    "/Forms/exit-survey?source=passport",
    "/forms/exit%2Dsurvey?source=passport",
    "/forms//exit-survey//?source=passport",
  ])("never links the exit survey to the application: %s", async (survey) => {
    const application = await openAndSubmit(
      `/forms/passport?jid=${LANDING_ID}`,
    );
    const response = await openAndSubmit(survey);

    expect(application).toEqual({ event: LANDING_ID, header: LANDING_ID });
    expect(response.event).toMatch(UUID);
    expect(response.event).not.toBe(LANDING_ID);
    expect(response.header).toBe(response.event);
    expect(window.location.search).not.toContain("jid");
  });

  it("gives each exit survey in a tab its own ID", async () => {
    const first = await openAndSubmit("/forms/exit-survey?source=passport");
    const second = await openAndSubmit("/forms/exit-survey?source=nis");
    expect(second.event).not.toBe(first.event);
  });

  it("still starts on an address that can't be decoded", async () => {
    const response = await openAndSubmit("/forms/%E0%A4%A");
    expect(response.event).toMatch(UUID);
  });

  it("keeps one ID for other forms, from landing through the EzPay return", async () => {
    const start = await openAndSubmit(`/forms/passport?jid=${LANDING_ID}`);
    const ezPayReturn = await openAndSubmit(
      "/forms/passport?step=submission-confirmation&payment=success",
    );
    expect(start).toEqual({ event: LANDING_ID, header: LANDING_ID });
    expect(ezPayReturn).toEqual(start);
  });
});
