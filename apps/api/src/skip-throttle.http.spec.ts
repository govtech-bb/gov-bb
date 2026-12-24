import { Controller, Get, type INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import request from "supertest";
import { DataSource } from "typeorm";
import { AppController } from "./app.controller";
import { THROTTLERS } from "./common/throttlers";
import { JourneyController } from "./journey/journey.controller";
import { JourneyService } from "./journey/journey.service";
import { PaymentReturnController } from "./payments/payment-return.controller";
import { PaymentWebhookController } from "./payments/payment-webhook.controller";
import { PaymentWebhookService } from "./payments/payment-webhook.service";

// One more request than the tightest global bucket allows in its window.
const PAST_THE_LIMIT = THROTTLERS.find((t) => t.name === "short")!.limit + 1;

@Controller("limited")
class LimitedController {
  @Get()
  get(): string {
    return "OK";
  }
}

/**
 * The routes that once carried a bare @SkipThrottle(), through the real
 * ThrottlerGuard and the API's own limits (#3024). It skips only a bucket called
 * "default", which the API doesn't have, so they were throttled anyway.
 */
describe("health, payment and journey throttling", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([...THROTTLERS])],
      controllers: [
        AppController,
        PaymentWebhookController,
        PaymentReturnController,
        JourneyController,
        LimitedController,
      ],
      providers: [
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: DataSource, useValue: { query: async () => [] } },
        { provide: ConfigService, useValue: { get: () => undefined } },
        { provide: JourneyService, useValue: { record: () => undefined } },
        {
          provide: PaymentWebhookService,
          useValue: {
            handleEzpayCallback: async () => ({ acknowledged: true }),
            confirmReturn: async () => ({ outcome: "not_found" }),
          },
        },
      ],
    }).compile();

    app = module.createNestApplication({ logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  /** The responses to requests made one after another from one address. */
  async function send(
    method: "get" | "post",
    path: string,
    count = PAST_THE_LIMIT,
  ) {
    const responses: request.Response[] = [];
    for (let i = 0; i < count; i++) {
      const req = request(app.getHttpServer())[method](path);
      responses.push(await (method === "post" ? req.send({}) : req));
    }
    return responses;
  }

  it.each([
    ["get", "/health", 200],
    ["post", "/journey", 204],
  ] as const)("%s %s is never refused", async (method, path, status) => {
    const responses = await send(method, path);

    expect(responses.map((r) => r.status)).toEqual(
      Array(PAST_THE_LIMIT).fill(status),
    );
    // The guard reports every bucket it counts in a header, so none means the
    // longer buckets are skipped too, without sending 1,000 requests.
    expect(
      Object.keys(responses[0].headers).filter((h) =>
        h.startsWith("x-ratelimit"),
      ),
    ).toEqual([]);
  });

  // Public, and each call can reach EzPay, so they are limited, but well above
  // what a payer reloading their receipt or EzPay retrying needs.
  it.each([
    ["post", "/payments/ezpay/webhook", 200],
    ["get", "/payments/ezpay/redirect?rid=pay-ref-1", 302],
  ] as const)(
    "%s %s has its own higher limit",
    async (method, path, status) => {
      const responses = await send(method, path, 21);

      expect(responses[0].headers).toMatchObject({
        "x-ratelimit-limit-short": "20",
        "x-ratelimit-limit-medium": "120",
        "x-ratelimit-limit-long": "1000",
        // On a first request, the reset is the whole window in seconds.
        "x-ratelimit-reset-short": "10",
        "x-ratelimit-reset-medium": "60",
        "x-ratelimit-reset-long": "3600",
      });
      expect(responses.map((r) => r.status)).toEqual([
        ...Array(20).fill(status),
        429,
      ]);
    },
  );

  // Without "/limited", the cases above would pass with no throttle running at
  // all. "/health/ready" queries the database, so it keeps the limit.
  it.each(["/limited", "/health/ready"])(
    "%s is still limited",
    async (path) => {
      const responses = await send("get", path);

      expect(responses.map((r) => r.status)).toEqual([
        ...Array(PAST_THE_LIMIT - 1).fill(200),
        429,
      ]);
    },
  );
});
