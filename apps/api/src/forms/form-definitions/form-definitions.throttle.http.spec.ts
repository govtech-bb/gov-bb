import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import request from "supertest";
import { THROTTLERS } from "@/common/throttlers";
import { ContentService } from "@/content/content.service";
import { CHAT_LIMITS } from "@/forms/submissions/status/chat-caller-throttle";
import { FormDisabledOverridesService } from "@/forms/form-disabled-overrides/form-disabled-overrides.service";
import { FormDefinitionsController } from "./form-definitions.controller";
import { FormDefinitionsService } from "./form-definitions.service";

const TOKEN = "chat-caller-token-value";
// This controller's own `short` limit for a direct caller: 20 in 10 seconds.
const PER_IP_SHORT = 20;

/**
 * The form-definitions throttle through the real ThrottlerGuard and the API's
 * own limits. The chat lists forms by reading every form's contract at once,
 * from one address for all its users, so without its token it shares one
 * client's limit. A fresh app per test, so each starts with empty counters.
 */
describe("GET /form-definitions — throttle", () => {
  let app: INestApplication;

  beforeEach(async () => {
    process.env.CHAT_CALLER_TOKEN = TOKEN;

    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([...THROTTLERS])],
      controllers: [FormDefinitionsController],
      providers: [
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        {
          provide: FormDefinitionsService,
          useValue: {
            findAll: async () => [],
            findByFormId: async () => ({ formId: "passport-renewal" }),
          },
        },
        {
          provide: FormDisabledOverridesService,
          useValue: { find: async () => null, findAllFormIds: async () => [] },
        },
        { provide: ConfigService, useValue: { get: () => "" } },
        {
          provide: ContentService,
          useValue: { categoryForForm: async () => undefined },
        },
      ],
    }).compile();

    app = module.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    delete process.env.CHAT_CALLER_TOKEN;
    await app.close();
  });

  /** The status of each of `count` reads of `path`, made one after another. */
  async function reads(
    path: string,
    count: number,
    token?: string,
  ): Promise<number[]> {
    const statuses: number[] = [];

    for (let i = 0; i < count; i++) {
      const req = request(app.getHttpServer()).get(path);
      const res = await (token === undefined
        ? req
        : req.set("X-Chat-Caller-Token", token));
      statuses.push(res.status);
    }

    return statuses;
  }

  describe.each([
    ["a form's contract", "/form-definitions/passport-renewal"],
    ["the list", "/form-definitions"],
  ])("%s", (_label, path) => {
    it("lets the chat past one address's limit", async () => {
      const statuses = await reads(path, PER_IP_SHORT + 1, TOKEN);

      expect(statuses.every((s) => s === 200)).toBe(true);
    });

    // Higher, never unlimited: a leaked token still meets a ceiling.
    it("stops the chat at its own limit", async () => {
      const statuses = await reads(path, CHAT_LIMITS.short + 1, TOKEN);

      expect(statuses.at(-1)).toBe(429);
      expect(statuses.slice(0, CHAT_LIMITS.short).every((s) => s === 200)).toBe(
        true,
      );
    });

    it("keeps a caller without the token on this route's per-IP limit", async () => {
      const statuses = await reads(path, PER_IP_SHORT + 1);

      expect(statuses.at(-1)).toBe(429);
      expect(statuses.slice(0, PER_IP_SHORT).every((s) => s === 200)).toBe(
        true,
      );
    });

    it("keeps a caller with a wrong token on this route's per-IP limit", async () => {
      const statuses = await reads(path, PER_IP_SHORT + 1, "not-the-token");

      expect(statuses.at(-1)).toBe(429);
    });

    it("gives nobody the chat's limit when the API has no token", async () => {
      process.env.CHAT_CALLER_TOKEN = "";

      const statuses = await reads(path, PER_IP_SHORT + 1, "");

      expect(statuses.at(-1)).toBe(429);
    });
  });
});
