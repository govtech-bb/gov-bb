import { Logger } from "@nestjs/common";
import { EventEmitter2, EventEmitterModule } from "@nestjs/event-emitter";
import { Test } from "@nestjs/testing";
import type { ServiceContractRecipe } from "@govtech-bb/form-types";
import { catchmentProgrammeCodes } from "@/catchment/catchment-routing.service";
import { FormConfigService } from "@/forms/form-config/form-config.service";
import { RecipeFileLoaderService } from "@/forms/form-definitions/recipe-file-loader.service";
import { assertSafeUrl } from "@/forms/submissions/processors/url-safety";
import {
  type ProgrammeCodesAudit,
  ProgrammeCodesAuditService,
  programmeCodesOf,
  programmesUrl,
} from "./programme-codes-audit.service";
import type { WebhookDestination } from "./webhook-destinations.parser";
import { WebhookDestinationsService } from "./webhook-destinations.service";

vi.mock("@/forms/submissions/processors/url-safety", () => ({
  assertSafeUrl: vi.fn().mockResolvedValue(undefined),
}));

const SECRET = "youth-api-key";
const YOUTH: WebhookDestination = {
  url: "https://cms.youth.example/api/cases",
  secret: SECRET,
};

function mapped(programmeCode: string) {
  return { type: "webhook", config: { mapping: { programmeCode } } };
}

const FIXED = {
  formId: "fixed-form",
  processors: [mapped("BYAC")],
} as unknown as ServiceContractRecipe;

/** FIXED after a new set gives it a code CaMS does not have. */
const FIXED_IN_SET_B = {
  formId: "fixed-form",
  processors: [mapped("NOT_IN_CAMS")],
} as unknown as ServiceContractRecipe;

const CATCHMENT = {
  formId: "catchment-form",
  catchmentRouting: {
    coordinatesField: "address.coordinates",
    parishField: "address.parish",
  },
  processors: [mapped("FOOD_BUSINESS_LICENCE")],
} as unknown as ServiceContractRecipe;

const EMAIL_ONLY = {
  formId: "email-only",
  processors: [{ type: "email", config: {} }],
} as unknown as ServiceContractRecipe;

function programme(code: string, is_test = false, team_archived = false) {
  return { code, name: code, form_id: null, is_test, team_archived };
}

/** What Node's fetch rejects with when the host refuses: the message names it. */
function networkError(): TypeError {
  return new TypeError("fetch failed", {
    cause: Object.assign(new Error("getaddrinfo ENOTFOUND cms.youth.example"), {
      code: "ENOTFOUND",
    }),
  });
}

function respond(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeService({
  recipes = [FIXED],
  ministryKeys = { "fixed-form": "youth", "catchment-form": "youth" },
  destinations = { youth: YOUTH } as Record<string, WebhookDestination>,
}: {
  recipes?: ServiceContractRecipe[];
  ministryKeys?: Record<string, string>;
  destinations?: Record<string, WebhookDestination>;
} = {}) {
  const recipeLoader = {
    findAll: vi.fn(() => recipes.map(({ formId }) => ({ formId }))),
    findByFormId: vi.fn(
      ({ formId }: { formId: string }) =>
        recipes.find((r) => r.formId === formId) ?? null,
    ),
  };
  const formConfig = {
    listMinistryKeysByForm: vi
      .fn()
      .mockResolvedValue(new Map(Object.entries(ministryKeys))),
  };
  const webhookDestinations = {
    get: vi.fn((key: string) => destinations[key] ?? null),
  };
  const service = new ProgrammeCodesAuditService(
    recipeLoader as never,
    formConfig as never,
    webhookDestinations as never,
  );
  return { service, formConfig, recipeLoader, webhookDestinations };
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("programmeCodesOf", () => {
  it("is the mapping's code for a fixed form", () => {
    expect(programmeCodesOf(FIXED)).toEqual(["BYAC"]);
  });

  it("is one composed code per serving catchment for a catchment form", () => {
    const codes = programmeCodesOf(CATCHMENT);
    expect(codes).toEqual(catchmentProgrammeCodes("FOOD_BUSINESS_LICENCE"));
    expect(codes).toHaveLength(7);
    expect(codes).toContain("FOOD_BUSINESS_LICENCE_ST_PHILIP");
  });

  it("is empty for a form with no mapped webhook", () => {
    expect(programmeCodesOf(EMAIL_ONLY)).toEqual([]);
  });
});

describe("programmesUrl", () => {
  it("puts /api/programmes beside the /api/cases endpoint", () => {
    expect(programmesUrl("https://cms.example/api/cases")).toBe(
      "https://cms.example/api/programmes",
    );
    expect(programmesUrl("https://cms.example/cams/api/cases/")).toBe(
      "https://cms.example/cams/api/programmes",
    );
  });

  it("takes any other path as the CaMS root, without query or credentials", () => {
    expect(programmesUrl("https://u:p@cms.example/api/intake?key=x")).toBe(
      "https://cms.example/api/programmes",
    );
  });
});

describe("ProgrammeCodesAuditService", () => {
  it("passes a fixed form whose code CaMS has", async () => {
    fetchMock.mockResolvedValue(
      respond(200, { programmes: [programme("BYAC")] }),
    );
    const { service } = makeService();

    const audit = await service.audit();

    expect(audit).toEqual({
      checkedAt: expect.any(String),
      failedAt: null,
      ok: true,
      problems: [],
      unreachable: [],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://cms.youth.example/api/programmes");
    expect(init.headers["X-API-Key"]).toBe(SECRET);
    expect(init.redirect).toBe("error");
    expect(vi.mocked(assertSafeUrl)).toHaveBeenCalledWith(url);
  });

  it("checks all 7 codes of a catchment form and lists the one CaMS lacks", async () => {
    const codes = catchmentProgrammeCodes("FOOD_BUSINESS_LICENCE");
    fetchMock.mockResolvedValue(
      respond(200, {
        programmes: codes
          .filter((c) => c !== "FOOD_BUSINESS_LICENCE_ST_PHILIP")
          .map((c) => programme(c)),
      }),
    );
    const { service } = makeService({ recipes: [CATCHMENT, EMAIL_ONLY] });

    const audit = await service.audit();

    expect(audit.ok).toBe(false);
    expect(audit.problems).toEqual([
      {
        formId: "catchment-form",
        ministryKey: "youth",
        code: "FOOD_BUSINESS_LICENCE_ST_PHILIP",
        kind: "missing",
      },
    ]);
  });

  it("lists a missing code, and asks each ministry's CaMS once", async () => {
    fetchMock.mockResolvedValue(
      respond(200, { programmes: [programme("BYAC")] }),
    );
    const { service } = makeService({ recipes: [FIXED, CATCHMENT] });

    const audit = await service.audit();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(audit.problems).toHaveLength(7);
    expect(audit.problems.every((p) => p.kind === "missing")).toBe(true);
    expect(audit.problems.map((p) => p.formId)).not.toContain("fixed-form");
    expect(Logger.prototype.error).toHaveBeenCalledTimes(7);
  });

  it("lists a test code whose programme is not a test, and a real code whose programme is", async () => {
    const e2e = {
      formId: "e2e-form",
      processors: [mapped("E2E_PUBLISH_CHECK")],
    } as unknown as ServiceContractRecipe;
    fetchMock.mockResolvedValue(
      respond(200, {
        programmes: [programme("BYAC", true), programme("E2E_PUBLISH_CHECK")],
      }),
    );
    const { service } = makeService({
      recipes: [FIXED, e2e],
      ministryKeys: { "fixed-form": "youth", "e2e-form": "youth" },
    });

    expect((await service.audit()).problems).toEqual([
      {
        formId: "e2e-form",
        ministryKey: "youth",
        code: "E2E_PUBLISH_CHECK",
        kind: "test_mismatch",
      },
      {
        formId: "fixed-form",
        ministryKey: "youth",
        code: "BYAC",
        kind: "test_mismatch",
      },
    ]);
  });

  it("lists a code whose team is archived, as well as a test mismatch on it", async () => {
    fetchMock.mockResolvedValue(
      respond(200, { programmes: [programme("BYAC", true, true)] }),
    );
    const { service } = makeService();

    expect((await service.audit()).problems.map((p) => p.kind)).toEqual([
      "team_archived",
      "test_mismatch",
    ]);
  });

  it.each([
    [
      "a network error",
      () => Promise.reject(networkError()),
      "GET /api/programmes failed: ENOTFOUND",
    ],
    [
      "a timeout",
      () =>
        Promise.reject(
          new DOMException("The operation timed out.", "TimeoutError"),
        ),
      "GET /api/programmes timed out after 5 s",
    ],
    [
      "a 404 (#851 not deployed)",
      () => Promise.resolve(respond(404, { error: "not found" })),
      "GET /api/programmes not deployed",
    ],
    [
      "a 403 (bad key)",
      () => Promise.resolve(respond(403)),
      "GET /api/programmes answered 403",
    ],
    [
      "an unexpected body",
      () => Promise.resolve(respond(200, { cases: [] })),
      "GET /api/programmes answered with an unexpected body",
    ],
    [
      "a body that is not JSON",
      () => Promise.resolve(new Response("<html>", { status: 200 })),
      "GET /api/programmes answered with an unexpected body",
    ],
  ])(
    "reports %s as unreachable, not as missing codes",
    async (_label, answer, reason) => {
      fetchMock.mockImplementation(answer);
      const { service } = makeService({ recipes: [FIXED, CATCHMENT] });

      const audit = await service.audit();

      expect(audit).toMatchObject({
        ok: true,
        problems: [],
        unreachable: [{ ministryKey: "youth", reason }],
      });
      expect(Logger.prototype.error).not.toHaveBeenCalled();
    },
  );

  describe("a ministry that stalls", () => {
    const timedOut = [
      {
        ministryKey: "youth",
        reason: "GET /api/programmes timed out after 5 s",
      },
    ];

    /** The audit's result 5 s after it starts; undefined if it has not ended. */
    async function resultAfter5s(service: ProgrammeCodesAuditService) {
      let result: ProgrammeCodesAudit | undefined;
      void service.audit().then((r) => (result = r));
      await vi.advanceTimersByTimeAsync(5_000);
      return result;
    }

    it("stops waiting for a host lookup that never ends", async () => {
      vi.useFakeTimers();
      vi.mocked(assertSafeUrl).mockImplementationOnce(
        () => new Promise<void>(() => undefined),
      );
      const { service } = makeService();

      expect((await resultAfter5s(service))?.unreachable).toEqual(timedOut);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("aborts a request that has not answered", async () => {
      vi.useFakeTimers();
      fetchMock.mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) =>
            init.signal?.addEventListener("abort", () =>
              reject(init.signal?.reason),
            ),
          ),
      );
      const { service } = makeService();

      expect((await resultAfter5s(service))?.unreachable).toEqual(timedOut);
    });

    it("leaves no timer behind when CaMS answers", async () => {
      vi.useFakeTimers();
      fetchMock.mockResolvedValue(
        respond(200, { programmes: [programme("BYAC")] }),
      );
      const { service } = makeService();

      expect((await service.audit()).ok).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it("reports a destination url that fails the SSRF guard as unreachable", async () => {
    vi.mocked(assertSafeUrl).mockRejectedValueOnce(new Error("internal"));
    const { service } = makeService();

    expect((await service.audit()).unreachable).toEqual([
      {
        ministryKey: "youth",
        reason:
          "destination url is not https or resolves to an internal address",
      },
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports a host that does not resolve as unreachable, without naming it", async () => {
    vi.mocked(assertSafeUrl).mockRejectedValueOnce(
      new Error("Could not resolve host: cms.youth.example"),
    );
    const { service } = makeService();

    expect((await service.audit()).unreachable).toEqual([
      { ministryKey: "youth", reason: "destination host did not resolve" },
    ]);
  });

  it("reports a ministry with no destination, and a form with no ministry, as unreachable", async () => {
    const { service } = makeService({
      recipes: [FIXED, CATCHMENT],
      ministryKeys: { "fixed-form": "health" },
    });

    expect((await service.audit()).unreachable).toEqual([
      {
        ministryKey: "",
        reason:
          'form "catchment-form" has no ministry key (form_config → mda_contact)',
      },
      {
        ministryKey: "health",
        reason: "no destination in MDA_WEBHOOK_DESTINATIONS",
      },
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("carries no secret, URL or host in its result or its logs", async () => {
    fetchMock.mockRejectedValue(networkError());
    const { service } = makeService({ recipes: [FIXED, CATCHMENT] });

    const text = JSON.stringify([
      await service.audit(),
      vi.mocked(Logger.prototype.warn).mock.calls,
      vi.mocked(Logger.prototype.error).mock.calls,
    ]);

    expect(text).toContain("ENOTFOUND");
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("cms.youth.example");
  });

  it("logs a result once, not again on each request that finds the same", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    fetchMock.mockImplementation(async () => respond(200, { programmes: [] }));
    const { service } = makeService();

    await service.audit();
    vi.advanceTimersByTime(61_000);
    await service.audit();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(Logger.prototype.error).toHaveBeenCalledTimes(1);
  });

  it("checks api_v2's set again once it is installed", async () => {
    const recipes = [FIXED];
    let answer!: (r: Response) => void;
    fetchMock
      .mockReturnValueOnce(new Promise<Response>((r) => (answer = r)))
      .mockImplementation(async () =>
        respond(200, { programmes: [programme("BYAC")] }),
      );
    const { service } = makeService({ recipes });

    service.onApplicationBootstrap(); // reads the files
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    recipes.push(CATCHMENT); // api_v2's set is installed meanwhile
    const installed = service.auditInstalledRecipes();
    answer(respond(200, { programmes: [programme("BYAC")] }));
    await installed;

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const audit = await service.audit();
    expect(audit.problems).toHaveLength(7);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("never serves the result of a set after a new set is installed", async () => {
    // Set A has a code CaMS has; set B, installed while A is checked, does not.
    const recipes = [FIXED];
    let answerA!: (r: Response) => void;
    let answerB!: (r: Response) => void;
    fetchMock
      .mockReturnValueOnce(new Promise<Response>((r) => (answerA = r)))
      .mockReturnValueOnce(new Promise<Response>((r) => (answerB = r)));
    const { service } = makeService({ recipes });

    const readerOfA = service.audit();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    recipes[0] = FIXED_IN_SET_B;
    const installed = service.auditInstalledRecipes();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    // A ends after B is installed, while B is still being checked.
    answerA(respond(200, { programmes: [programme("BYAC")] }));
    await new Promise((r) => setTimeout(r, 20));

    let readDuringB: unknown;
    const reader = service.audit().then((r) => (readDuringB = r));
    await new Promise((r) => setTimeout(r, 20));
    expect(readDuringB).toBeUndefined(); // waits for B

    answerB(respond(200, { programmes: [programme("BYAC")] }));
    await installed;
    const missingInB = {
      ok: false,
      failedAt: null,
      problems: [
        {
          formId: "fixed-form",
          ministryKey: "youth",
          code: "NOT_IN_CAMS",
          kind: "missing",
        },
      ],
    };
    expect(await reader).toMatchObject(missingInB);
    expect(await readerOfA).toMatchObject(missingInB);
  });

  it("gives the new set's result to a run of the old set that ends after the new run", async () => {
    const recipes = [FIXED];
    let answerA!: (r: Response) => void;
    fetchMock
      .mockReturnValueOnce(new Promise<Response>((r) => (answerA = r)))
      .mockResolvedValueOnce(respond(200, { programmes: [programme("BYAC")] }))
      .mockResolvedValue(respond(503));
    const { service } = makeService({ recipes });

    const readerOfA = service.audit();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    recipes[0] = FIXED_IN_SET_B;
    await service.auditInstalledRecipes(); // B ends first
    answerA(respond(200, { programmes: [programme("BYAC")] }));

    const missingInB = {
      ok: false,
      unreachable: [],
      problems: [expect.objectContaining({ code: "NOT_IN_CAMS" })],
    };
    expect(await readerOfA).toMatchObject(missingInB);
    expect(await service.audit()).toMatchObject(missingInB);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("makes a read after an install wait for the new set, even with a result under a minute old", async () => {
    const recipes = [FIXED];
    let answerB!: (r: Response) => void;
    fetchMock
      .mockResolvedValueOnce(respond(200, { programmes: [programme("BYAC")] }))
      .mockReturnValueOnce(new Promise<Response>((r) => (answerB = r)));
    const { service } = makeService({ recipes });
    expect((await service.audit()).ok).toBe(true); // set A

    recipes[0] = FIXED_IN_SET_B;
    const installed = service.auditInstalledRecipes();
    const reader = service.audit();
    answerB(respond(200, { programmes: [programme("BYAC")] }));
    await installed;

    expect((await reader).problems).toEqual([
      expect.objectContaining({ code: "NOT_IN_CAMS", kind: "missing" }),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("drops the old set's result as soon as the install event is emitted", async () => {
    fetchMock.mockImplementation(async () =>
      respond(200, { programmes: [programme("BYAC")] }),
    );
    const recipes = [FIXED];
    const { recipeLoader, formConfig, webhookDestinations } = makeService({
      recipes,
    });
    const moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        ProgrammeCodesAuditService,
        { provide: RecipeFileLoaderService, useValue: recipeLoader },
        { provide: FormConfigService, useValue: formConfig },
        { provide: WebhookDestinationsService, useValue: webhookDestinations },
      ],
    }).compile();
    await moduleRef.init();
    const service = moduleRef.get(ProgrammeCodesAuditService);
    expect((await service.audit()).ok).toBe(true);

    recipes[0] = FIXED_IN_SET_B;
    moduleRef.get(EventEmitter2).emit("form-recipes.installed");

    expect((await service.audit()).ok).toBe(false); // read in the same tick
    await moduleRef.close();
  });

  it("dates a result from when it read the recipes, not when it ended", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-16T12:00:00.000Z"));
    fetchMock.mockImplementation(async () => {
      vi.advanceTimersByTime(3_000);
      return respond(200, { programmes: [programme("BYAC")] });
    });
    const { service } = makeService();

    expect((await service.audit()).checkedAt).toBe("2026-12-16T12:00:00.000Z");
  });

  it("shows a failed refresh as failed, with the last successful result", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-16T12:00:00.000Z"));
    fetchMock.mockImplementation(async () => respond(200, { programmes: [] }));
    const { service, formConfig } = makeService();
    const first = await service.audit();
    expect(first).toMatchObject({
      checkedAt: "2026-12-16T12:00:00.000Z",
      failedAt: null,
    });

    vi.setSystemTime(new Date("2026-12-16T12:05:00.000Z"));
    formConfig.listMinistryKeysByForm.mockRejectedValueOnce(
      new Error("db down"),
    );
    expect(await service.audit()).toEqual({
      ...first,
      failedAt: "2026-12-16T12:05:00.000Z",
    });

    // The next read tries again, and a success clears failedAt.
    expect(await service.audit()).toMatchObject({
      checkedAt: "2026-12-16T12:05:00.000Z",
      failedAt: null,
    });
  });

  it("serves a result under a minute old, and redoes it after", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    fetchMock.mockImplementation(async () =>
      respond(200, { programmes: [programme("BYAC")] }),
    );
    const { service } = makeService();

    const first = await service.audit();
    vi.advanceTimersByTime(59_000);
    expect(await service.audit()).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2_000);
    const third = await service.audit();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(third.checkedAt).not.toBe(first.checkedAt);
  });

  it("shares one run between concurrent requests", async () => {
    fetchMock.mockImplementation(async () =>
      respond(200, { programmes: [programme("BYAC")] }),
    );
    const { service } = makeService();

    const [a, b] = await Promise.all([service.audit(), service.audit()]);

    expect(a).toBe(b);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("runs at boot without holding boot up", async () => {
    let answer!: (r: Response) => void;
    fetchMock.mockReturnValue(new Promise<Response>((r) => (answer = r)));
    const { service } = makeService();

    expect(service.onApplicationBootstrap()).toBeUndefined();
    const pending = service.audit(); // joins the boot run
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    answer(respond(200, { programmes: [] }));

    expect((await pending).problems).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("warns once when the ministries cannot be read, not again on each poll", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    fetchMock.mockResolvedValue(
      respond(200, { programmes: [programme("BYAC")] }),
    );
    const { service, formConfig } = makeService();
    const ministryKeys = new Map([["fixed-form", "youth"]]);
    formConfig.listMinistryKeysByForm.mockRejectedValue(new Error("db down"));

    await service.audit();
    await service.audit();
    expect(Logger.prototype.warn).toHaveBeenCalledTimes(1);

    formConfig.listMinistryKeysByForm.mockResolvedValue(ministryKeys);
    expect((await service.audit()).failedAt).toBeNull();
    vi.advanceTimersByTime(61_000);
    formConfig.listMinistryKeysByForm.mockRejectedValue(new Error("db down"));
    await service.audit();
    expect(Logger.prototype.warn).toHaveBeenCalledTimes(2);
  });

  it("never throws at boot when the ministries cannot be read, and keeps no result", async () => {
    const { service, formConfig } = makeService();
    formConfig.listMinistryKeysByForm.mockRejectedValue(new Error("db down"));

    expect(() => service.onApplicationBootstrap()).not.toThrow();
    await expect(service.audit()).resolves.toEqual({
      checkedAt: null,
      failedAt: expect.any(String),
      ok: true,
      problems: [],
      unreachable: [],
    });
    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      expect.stringContaining("db down"),
    );
  });
});
