import { randomUUID } from "node:crypto";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import request from "supertest";
import { THROTTLERS } from "@/common/throttlers";
import { SurveyResponsesController } from "./survey-responses.controller";
import { SurveyResponsesService } from "./survey-responses.service";

/**
 * The survey routes' own rate limits (#4022), through the real ThrottlerGuard
 * and the API's own buckets. A fresh app per test, so counters start empty.
 */
describe("survey responses: rate limits", () => {
  let app: INestApplication;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([...THROTTLERS])],
      controllers: [SurveyResponsesController],
      providers: [
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: ConfigService, useValue: new ConfigService() },
        {
          provide: SurveyResponsesService,
          useValue: {
            start: async () => ({ created: true }),
            complete: async () => undefined,
          },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterEach(() => app.close());

  const START = "/survey-responses";
  const COMPLETE = `/survey-responses/${randomUUID()}/complete`;
  const post = (path: string) =>
    request(app.getHttpServer())
      .post(path)
      .set("Idempotency-Key", randomUUID())
      .send({});

  it.each([
    ["first answer", START, { short: 5, medium: 20, long: 200 }],
    ["rest", COMPLETE, { short: 3, medium: 10, long: 50 }],
  ])("limits the %s per address", async (_, path, limits) => {
    const first = await post(path);

    expect(first.headers).toMatchObject({
      "x-ratelimit-limit-short": String(limits.short),
      "x-ratelimit-limit-medium": String(limits.medium),
      "x-ratelimit-limit-long": String(limits.long),
    });
    for (let i = 1; i < limits.short; i++) {
      expect((await post(path)).status).toBeLessThan(300);
    }
    expect((await post(path)).status).toBe(429);
  });

  it("counts the two routes apart", async () => {
    for (let i = 0; i < 6; i++) await post(START);
    expect((await post(START)).status).toBe(429);

    expect((await post(COMPLETE)).status).toBeLessThan(300);
  });
});
