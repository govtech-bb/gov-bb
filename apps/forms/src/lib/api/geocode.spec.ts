import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";

const API = "http://localhost:3001";
const SUGGESTION = {
  label: "Broad Street, Bridgetown",
  placeId: "place-1",
  line1: "Broad Street",
  line2: "Bridgetown",
  parish: "",
};
const PLACE = { lat: "13.0969", lon: "-59.6145", parish: "st-michael" };
const AT_PIN = { ...PLACE, label: "", line1: "", line2: "" };

const server = setupServer();
// A request no handler expected fails the test.
const unexpected: string[] = [];

beforeAll(() =>
  server.listen({
    onUnhandledRequest: (req) => unexpected.push(`${req.method} ${req.url}`),
  }),
);
afterEach(() => {
  vi.useRealTimers();
  server.resetHandlers();
  expect(unexpected.splice(0)).toEqual([]);
});
afterAll(() => server.close());

/**
 * A fresh copy of the client for each test: the token lives in the module for
 * the page visit, and each test is a new visit.
 */
async function loadClient() {
  vi.resetModules();
  return import("./geocode");
}

/** The token endpoint, handing out `tok-1`, `tok-2`, … (or null), counted. */
function tokens(issue: "signed" | "none" = "signed") {
  const issued = { count: 0 };
  const handler = http.post(`${API}/geocode/token`, () => {
    issued.count++;
    return HttpResponse.json(
      { token: issue === "signed" ? `tok-${issued.count}` : null },
      { status: 201 },
    );
  });
  return { issued, handler };
}

/** The billed routes, answering only `valid` tokens; the tokens each request carried. */
function geocoder(valid: (token: string | null) => boolean) {
  const seen: (string | null)[] = [];
  const answer =
    (body: object) =>
    ({ request }: { request: Request }) => {
      const token = request.headers.get("X-Geocode-Token");
      seen.push(token);
      return valid(token)
        ? HttpResponse.json(body)
        : HttpResponse.json({ message: "token" }, { status: 401 });
    };
  return {
    seen,
    handlers: [
      http.get(`${API}/geocode`, answer([SUGGESTION])),
      http.get(`${API}/geocode/place/:placeId`, answer(PLACE)),
      http.get(`${API}/geocode/reverse`, answer(AT_PIN)),
    ],
  };
}

describe("geocode client token", () => {
  it("gets a token on the first lookup and sends it on every billed lookup", async () => {
    const { issued, handler } = tokens();
    const { seen, handlers } = geocoder((t) => t === "tok-1");
    server.use(handler, ...handlers);
    const client = await loadClient();

    expect(await client.searchAddresses("broad street")).toEqual([SUGGESTION]);
    expect(await client.resolvePlace("place-1")).toEqual(PLACE);
    expect(await client.reverseGeocode(13.0969, -59.6145)).toEqual(AT_PIN);

    expect(issued.count).toBe(1);
    expect(seen).toEqual(["tok-1", "tok-1", "tok-1"]);
  });

  it("shares one token between lookups made at the same time", async () => {
    const { issued, handler } = tokens();
    server.use(handler, ...geocoder((t) => t === "tok-1").handlers);
    const client = await loadClient();

    await Promise.all([
      client.searchAddresses("broad street"),
      client.searchAddresses("bay street"),
    ]);

    expect(issued.count).toBe(1);
  });

  it("gets a new token and tries once more when the token is refused", async () => {
    const { issued, handler } = tokens();
    // tok-1 has expired; only tok-2 works.
    const { seen, handlers } = geocoder((t) => t === "tok-2");
    server.use(handler, ...handlers);
    const client = await loadClient();

    expect(await client.searchAddresses("broad street")).toEqual([SUGGESTION]);

    expect(seen).toEqual(["tok-1", "tok-2"]);
    expect(issued.count).toBe(2);
  });

  it("fails, without a third try, when the new token is refused too", async () => {
    const { handler } = tokens();
    const { seen, handlers } = geocoder(() => false);
    server.use(handler, ...handlers);
    const client = await loadClient();

    await expect(client.searchAddresses("broad street")).rejects.toThrow(/401/);
    expect(seen).toEqual(["tok-1", "tok-2"]);
  });

  it("fails, keeping its token, once the token's calls are used up", async () => {
    const { issued, handler } = tokens();
    server.use(
      handler,
      http.get(`${API}/geocode`, () =>
        HttpResponse.json({ message: "spent" }, { status: 429 }),
      ),
    );
    const client = await loadClient();

    await expect(client.searchAddresses("broad street")).rejects.toThrow(/429/);
    await expect(client.searchAddresses("broad street")).rejects.toThrow(/429/);
    expect(issued.count).toBe(1);
  });

  it("sends no token while the API issues none", async () => {
    const { issued, handler } = tokens("none");
    const { seen, handlers } = geocoder((t) => t === null);
    server.use(handler, ...handlers);
    const client = await loadClient();

    expect(await client.searchAddresses("broad street")).toEqual([SUGGESTION]);
    expect(await client.resolvePlace("place-1")).toEqual(PLACE);

    expect(seen).toEqual([null, null]);
    expect(issued.count).toBe(1);
  });

  it("sends no token to an API from before the token route", async () => {
    const { seen, handlers } = geocoder((t) => t === null);
    server.use(
      http.post(`${API}/geocode/token`, () =>
        HttpResponse.json({ message: "Cannot POST" }, { status: 404 }),
      ),
      ...handlers,
    );
    const client = await loadClient();

    expect(await client.searchAddresses("broad street")).toEqual([SUGGESTION]);
    expect(seen).toEqual([null]);
  });

  it("waits before asking for a token again after the token request fails", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let asked = 0;
    let refuse = true;
    server.use(
      http.post(`${API}/geocode/token`, () => {
        asked++;
        return refuse
          ? HttpResponse.json({}, { status: 429 })
          : HttpResponse.json({ token: "tok-1" }, { status: 201 });
      }),
      ...geocoder((t) => t === "tok-1").handlers,
    );
    const client = await loadClient();

    await expect(client.searchAddresses("broad street")).rejects.toThrow();
    refuse = false;
    // Typing on straight away does not ask again.
    await expect(client.searchAddresses("broad street")).rejects.toThrow();
    expect(asked).toBe(1);

    vi.setSystemTime(Date.now() + 30_000);
    expect(await client.searchAddresses("broad street")).toEqual([SUGGESTION]);
    expect(asked).toBe(2);
  });

  // No token handler here: asking for one would fail the test.
  it("needs no token for the polyclinic lookup", async () => {
    server.use(
      http.get(`${API}/geocode/polyclinic`, () =>
        HttpResponse.json({ polyclinic: "Winston Scott Polyclinic" }),
      ),
    );
    const client = await loadClient();

    expect(await client.lookupPolyclinic(13.0969, -59.6145)).toBe(
      "Winston Scott Polyclinic",
    );
  });
});
