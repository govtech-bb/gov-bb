import { Test } from "@nestjs/testing";
import { INestApplication, ServiceUnavailableException } from "@nestjs/common";
import request from "supertest";
import { GlobalExceptionFilter } from "@/common/exception.filter";
import { ResponseInterceptor } from "@/common/response.interceptor";
import { MetricsService } from "@/telemetry/metrics.service";
import { SubmissionStatusController } from "./submission-status.controller";
import { SubmissionStatusService } from "./submission-status.service";

/**
 * Wire-level guard for GET /submissions/:reference/status (#3419): the chat
 * reads `data` from the envelope on a 200 and treats any non-2xx as "We cannot
 * check your application right now". Minimal module, as in
 * submissions.controller.http.spec.ts, so it runs without a database.
 */
describe("GET /submissions/:reference/status — wire", () => {
  let app: INestApplication;
  const lookup = vi.fn();
  const errorLines: string[] = [];

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [SubmissionStatusController],
      providers: [
        { provide: SubmissionStatusService, useValue: { lookup } },
        MetricsService,
      ],
    }).compile();

    app = module.createNestApplication();
    app.useGlobalInterceptors(new ResponseInterceptor());
    app.useGlobalFilters(new GlobalExceptionFilter(app.get(MetricsService)));
    app.useLogger({
      log: () => {},
      warn: () => {},
      error: (line: string) => errorLines.push(line),
    });
    await app.init();
  });

  // Braces matter: Vitest runs a function returned from beforeEach as a
  // teardown, and mockReset() returns the mock itself.
  beforeEach(() => {
    lookup.mockReset();
    errorLines.length = 0;
  });

  afterAll(async () => {
    await app.close();
  });

  it("answers 200 with the lookup's answer as `data`", async () => {
    const answer = { kind: "not_found", reference: "MOH-TRL-2610-47E4AE6" };
    lookup.mockResolvedValue(answer);

    const res = await request(app.getHttpServer()).get(
      "/submissions/MOH-TRL-2610-47E4AE6/status",
    );

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(answer);
    expect(lookup).toHaveBeenCalledWith("MOH-TRL-2610-47E4AE6");
  });

  // The chat sends the reference URL-encoded; the handler gets it decoded.
  it("passes the decoded reference to the lookup", async () => {
    lookup.mockResolvedValue({ kind: "not_found", reference: "A B/C" });

    await request(app.getHttpServer()).get("/submissions/A%20B%2FC/status");

    expect(lookup).toHaveBeenCalledWith("A B/C");
  });

  it("answers 503 when the status can't be worked out", async () => {
    lookup.mockRejectedValue(
      new ServiceUnavailableException("Application status is unavailable"),
    );

    const res = await request(app.getHttpServer()).get(
      "/submissions/MOH-TRL-2610-47E4AD6/status",
    );

    expect(res.status).toBe(503);
  });

  // Knowing the reference is the access, so it must not reach the logs (#3594).
  it("logs a failed lookup without its reference", async () => {
    lookup.mockRejectedValue(
      new ServiceUnavailableException("Application status is unavailable"),
    );

    await request(app.getHttpServer()).get(
      "/submissions/MOH-TRL-2610-47E4AD6/status",
    );

    expect(errorLines).toEqual([
      "GET /submissions/:reference/status 503 — Application status is unavailable",
    ]);
  });

  // No route matches, and Nest's own message repeats the path.
  it("logs a near-miss address without its reference", async () => {
    const res = await request(app.getHttpServer()).get(
      "/submissions/MOH-TRL-2610-47E4AD6",
    );

    expect(res.status).toBe(404);
    expect(errorLines).toEqual([
      "GET /submissions/:reference 404 — Cannot GET /submissions/:reference",
    ]);
  });

  // Express quotes a parameter it can't decode in its own message.
  it("logs a reference with a stray % without the reference", async () => {
    const res = await request(app.getHttpServer()).get(
      "/submissions/MOH-TRL-2610-47E4AD6%/status",
    );

    expect(res.status).toBe(400);
    expect(errorLines).toEqual([
      "GET /submissions/:reference/status 400 — Failed to decode param ':reference'",
    ]);
  });

  it("still logs any other address in full", async () => {
    await request(app.getHttpServer()).get("/form-definitions/a-form?draft=1");

    expect(errorLines).toEqual([
      "GET /form-definitions/a-form?draft=1 404 — Cannot GET /form-definitions/a-form?draft=1",
    ]);
  });
});
