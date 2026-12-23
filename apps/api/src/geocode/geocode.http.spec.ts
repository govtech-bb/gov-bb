import type { INestApplication } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import request from "supertest";
import { THROTTLERS } from "@/common/throttlers";
import type { GeocodeProvider } from "./geocode-result";
import { GEOCODE_TOKEN_BUDGET, GEOCODE_TOKEN_TTL_MS } from "./geocode-token";
import { GeocodeModule } from "./geocode.module";
import { GEOCODE_PROVIDERS } from "./geocode.service";

const SECRET = "test-geocode-token-secret-of-32-bytes";

// Stands in for Google, the paid edge. Every call it takes is one we pay for.
const google: GeocodeProvider = {
  name: "google",
  search: async () => [
    {
      label: "Broad Street, Bridgetown",
      placeId: "place-1",
      mainText: "Broad Street",
      line1: "Broad Street",
      line2: "Bridgetown",
      parish: "",
    },
  ],
  resolve: async () => ({
    lat: "13.0969",
    lon: "-59.6145",
    parish: "st-michael",
  }),
  reverse: async () => ({
    label: "Broad Street, Bridgetown",
    lat: "13.0969",
    lon: "-59.6145",
    line1: "Broad Street",
    line2: "Bridgetown",
    parish: "st-michael",
  }),
};

const BILLED = [
  "/geocode?q=broad%20street",
  "/geocode/place/place-1",
  "/geocode/reverse?lat=13.0969&lon=-59.6145",
];
const POLYCLINIC = "/geocode/polyclinic?lat=13.0969&lon=-59.6145";

/**
 * The geocode routes through the real controller, token guard and catchment
 * routing (#3091). A fresh app per test, so each starts with no tokens spent.
 * The per-IP throttle is left out unless a test asks for it, so it can't stop
 * a test before the token budget does.
 */
describe("geocode routes", () => {
  let app: INestApplication;

  async function start(
    secret: string | undefined,
    { throttle = false } = {},
  ): Promise<void> {
    if (secret === undefined) delete process.env.GEOCODE_TOKEN_SECRET;
    else process.env.GEOCODE_TOKEN_SECRET = secret;

    const module = await Test.createTestingModule({
      imports: [
        GeocodeModule,
        ...(throttle ? [ThrottlerModule.forRoot([...THROTTLERS])] : []),
      ],
      providers: throttle
        ? [{ provide: APP_GUARD, useClass: ThrottlerGuard }]
        : [],
    })
      .overrideProvider(GEOCODE_PROVIDERS)
      .useValue([google])
      .compile();
    app = module.createNestApplication();
    // One port on 127.0.0.1 for the whole test. Left to itself, supertest
    // listens anew for each request, on every interface, and dials 127.0.0.1:
    // over a hundred requests, one can reach another local server that holds
    // the same port number there.
    await app.listen(0, "127.0.0.1");
  }

  async function newToken(): Promise<string | null> {
    const res = await request(app.getHttpServer()).post("/geocode/token");
    expect(res.status).toBe(201);
    return res.body.token;
  }

  afterEach(async () => {
    vi.useRealTimers();
    delete process.env.GEOCODE_TOKEN_SECRET;
    await app.close();
  });

  describe("with GEOCODE_TOKEN_SECRET set", () => {
    beforeEach(() => start(SECRET));

    it.each(BILLED)("refuses %s without a token", async (path) => {
      await request(app.getHttpServer()).get(path).expect(401);
    });

    it.each(BILLED)("answers %s with a valid token", async (path) => {
      const token = (await newToken())!;

      await request(app.getHttpServer())
        .get(path)
        .set("X-Geocode-Token", token)
        .expect(200);
    });

    it("refuses a token whose signature is wrong", async () => {
      const [body] = (await newToken())!.split(".");
      const forged = `${body}.${Buffer.alloc(32).toString("base64url")}`;

      await request(app.getHttpServer())
        .get(BILLED[0])
        .set("X-Geocode-Token", forged)
        .expect(401);
    });

    it("refuses a token signed with another secret", async () => {
      await app.close();
      await start("another-environments-secret-value");
      const foreign = (await newToken())!;
      await app.close();
      await start(SECRET);

      await request(app.getHttpServer())
        .get(BILLED[0])
        .set("X-Geocode-Token", foreign)
        .expect(401);
    });

    it("refuses a token that is not a token", async () => {
      await request(app.getHttpServer())
        .get(BILLED[0])
        .set("X-Geocode-Token", "not-a-token")
        .expect(401);
    });

    it("refuses a token once it has expired", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const token = (await newToken())!;

      vi.setSystemTime(Date.now() + GEOCODE_TOKEN_TTL_MS - 1_000);
      await request(app.getHttpServer())
        .get(BILLED[0])
        .set("X-Geocode-Token", token)
        .expect(200);

      vi.setSystemTime(Date.now() + 1_000);
      await request(app.getHttpServer())
        .get(BILLED[0])
        .set("X-Geocode-Token", token)
        .expect(401);
    });

    it("stops a token once its budget is spent, across all the billed routes", async () => {
      const token = (await newToken())!;
      const statuses: number[] = [];

      for (let i = 0; i <= GEOCODE_TOKEN_BUDGET; i++) {
        const res = await request(app.getHttpServer())
          .get(BILLED[i % BILLED.length])
          .set("X-Geocode-Token", token);
        statuses.push(res.status);
      }

      expect(
        statuses.slice(0, GEOCODE_TOKEN_BUDGET).every((s) => s === 200),
      ).toBe(true);
      expect(statuses.at(-1)).toBe(429);
      // A new token starts a new budget.
      await request(app.getHttpServer())
        .get(BILLED[0])
        .set("X-Geocode-Token", (await newToken())!)
        .expect(200);
    });

    it("is 404 for a point no polyclinic serves", async () => {
      await request(app.getHttpServer())
        .get("/geocode/polyclinic?lat=13.1&lon=-59.8")
        .expect(404);
    });

    it("answers the polyclinic lookup without a token: it calls no paid provider", async () => {
      const res = await request(app.getHttpServer())
        .get(POLYCLINIC)
        .expect(200);

      expect(res.body.polyclinic).toEqual(expect.any(String));
    });
  });

  describe("with GEOCODE_TOKEN_SECRET unset", () => {
    it.each([undefined, "", "   "])(
      "issues no token and answers without one (secret %j)",
      async (secret) => {
        await start(secret);

        expect(await newToken()).toBeNull();
        for (const path of BILLED) {
          await request(app.getHttpServer()).get(path).expect(200);
        }
      },
    );
  });

  it("stops token requests from one address after 5 in 10 seconds", async () => {
    await start(SECRET, { throttle: true });
    const statuses: number[] = [];

    for (let i = 0; i < 6; i++) {
      const res = await request(app.getHttpServer()).post("/geocode/token");
      statuses.push(res.status);
    }

    expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
  });
});
