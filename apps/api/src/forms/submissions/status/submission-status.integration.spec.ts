/**
 * GET /submissions/:reference/status against a REAL Postgres (#3601).
 *
 * Whether a look-alike reference finds its application is decided by a SQL
 * expression and the index on it, so a mocked repository can't show it. Real
 * here: the route, the service, the repository, the tracker client and every
 * migration. Stand-ins: the recipe source, and the tracker, which matches a
 * reference exactly as the deployed one does (a DynamoDB key).
 *
 * DB-gated: it skips unless DB_HOST is set, so the normal test run skips it; CI
 * runs it in a dedicated step (see .github/workflows/ci.yml). Locally:
 *   DB_HOST=localhost DB_PORT=5432 DB_USERNAME=postgres DB_PASSWORD=postgres \
 *   DB_NAME=postgres pnpm --filter @govtech-bb/api exec vitest run \
 *   src/forms/submissions/status/submission-status.integration.spec.ts \
 *   --coverage.enabled=false
 *
 * It works in its own database, which it creates and drops.
 */
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ConfigService } from "@nestjs/config";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { DataSource } from "typeorm";
import { entities, migrations } from "@govtech-bb/database";
import { ResponseInterceptor } from "@/common/response.interceptor";
import {
  FormSubmissionEntity,
  FormSubmissionStatus,
} from "@/database/entities/form-submission.entity";
import { FormDefinitionsService } from "@/forms/form-definitions/form-definitions.service";
import { FormSubmissionRepository } from "../form-submission.repository";
import { SubmissionStatusController } from "./submission-status.controller";
import { SubmissionStatusService } from "./submission-status.service";
import { TrackerLookupClient } from "./tracker-lookup.client";

const HAS_DB = !!process.env.DB_HOST;
const SERVER = {
  type: "postgres" as const,
  host: process.env.DB_HOST,
  port: parseInt(process.env.DB_PORT ?? "5432", 10),
  username: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
};
const TEST_DB = `status_itest_${randomUUID().replaceAll("-", "").slice(0, 16)}`;

const EMAIL_FORM = "request-an-environmental-health-officer";
const CAMS_FORM = "trade-licence";
const RECIPES: Record<string, unknown> = {
  [EMAIL_FORM]: { processors: [{ type: "email", config: {} }] },
  [CAMS_FORM]: {
    processors: [
      { type: "webhook", config: { mapping: { programmeCode: "TRL" } } },
    ],
  },
};

const SUBMITTED_AT = new Date("2026-08-12T14:04:00Z");

(HAS_DB ? describe : describe.skip)(
  "GET /submissions/:reference/status (integration, real Postgres #3601)",
  () => {
    let admin: DataSource;
    let db: DataSource;
    let created = false;
    let app: INestApplication;
    let tracker: Server;
    const trackerRecords = new Map<string, string>();

    beforeAll(async () => {
      admin = new DataSource({
        ...SERVER,
        database: process.env.DB_NAME ?? "postgres",
      });
      await admin.initialize();
      await admin.query(`CREATE DATABASE "${TEST_DB}"`);
      created = true;

      db = new DataSource({
        ...SERVER,
        database: TEST_DB,
        entities,
        migrations,
      });
      await db.initialize();
      await db.runMigrations();

      tracker = createServer((req, res) => {
        const reference = decodeURIComponent(req.url!.split("/").at(-1)!);
        const status = trackerRecords.get(reference);
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify(
            status
              ? { found: true, status, occurredAt: "2026-10-21T18:28:00Z" }
              : { found: false },
          ),
        );
      });
      await new Promise<void>((done) => tracker.listen(0, "127.0.0.1", done));
      const { port } = tracker.address() as AddressInfo;

      const module = await Test.createTestingModule({
        controllers: [SubmissionStatusController],
        providers: [
          SubmissionStatusService,
          FormSubmissionRepository,
          TrackerLookupClient,
          { provide: DataSource, useValue: db },
          {
            provide: ConfigService,
            useValue: new ConfigService({
              TRACKER_LOOKUP_API_URL: `http://127.0.0.1:${port}`,
            }),
          },
          {
            provide: FormDefinitionsService,
            useValue: {
              findByFormId: async ({ formId }: { formId: string }) =>
                RECIPES[formId],
            },
          },
        ],
      }).compile();
      app = module.createNestApplication();
      app.useGlobalInterceptors(new ResponseInterceptor());
      await app.init();
    }, 60_000);

    afterAll(async () => {
      await app?.close();
      if (tracker) await new Promise((done) => tracker.close(done));
      if (db?.isInitialized) await db.destroy();
      if (admin?.isInitialized) {
        if (created) {
          await admin.query(
            `DROP DATABASE IF EXISTS "${TEST_DB}" WITH (FORCE)`,
          );
        }
        await admin.destroy();
      }
    });

    beforeEach(async () => {
      trackerRecords.clear();
      await db.query(`TRUNCATE "form_submissions" CASCADE`);
    });

    async function submitted(
      referenceCode: string,
      over: Partial<FormSubmissionEntity> = {},
    ) {
      await db.getRepository(FormSubmissionEntity).save({
        idempotencyKey: randomUUID(),
        referenceCode,
        formId: EMAIL_FORM,
        status: FormSubmissionStatus.SUBMITTED,
        values: {},
        submittedAt: SUBMITTED_AT,
        ...over,
      });
    }

    async function lookup(typed: string) {
      const res = await request(app.getHttpServer()).get(
        `/submissions/${encodeURIComponent(typed)}/status`,
      );
      expect(res.status).toBe(200);
      return res.body.data;
    }

    it.each([
      ["as issued", "RAEHO-2608-37ZP3BQ", "RAEHO-2608-37ZP3BQ"],
      ["zero for O", "RAEHO-2608-37ZP3BQ", "RAEH0-2608-37ZP3BQ"],
      ["one for I", "AFI-2608-37ZP3BQ", "AF1-2608-37ZP3BQ"],
      ["one for L", "MOH-TRL-2608-37ZP3BQ", "MOH-TR1-2608-37ZP3BQ"],
      ["O for zero", "RAEHO-2608-370P3BQ", "RAEHO-26O8-37OP3BQ"],
      ["lowercase and padded", "RAEHO-2608-37ZP3BQ", " raeh0-2608-37zp3bq "],
      ["lowercase l for one", "RAEHO-2608-371P3BQ", "raeho-2608-37lp3bq"],
      // The first references could have an L in their random part.
      [
        "old format",
        "AFT-20260515-104530-AL7K9Z",
        "AFT-20260515-104530-A17K9Z",
      ],
    ])(
      "finds a reference typed %s, and answers with the stored one",
      async (_case, stored, typed) => {
        await submitted(stored);

        await expect(lookup(typed)).resolves.toEqual({
          kind: "untracked",
          reference: stored,
          receivedAt: SUBMITTED_AT.toISOString(),
          formId: EMAIL_FORM,
        });
      },
    );

    it("gets the tracker's status for a CaMS reference typed with a look-alike", async () => {
      await submitted("MOH-TRL-2608-37ZP3BQ", { formId: CAMS_FORM });
      trackerRecords.set("MOH-TRL-2608-37ZP3BQ", "in_progress");

      await expect(lookup("M0H-TR1-2608-37ZP3BQ")).resolves.toEqual({
        kind: "found",
        reference: "MOH-TRL-2608-37ZP3BQ",
        status: "in_progress",
        updatedAt: "2026-10-21T18:28:00Z",
        formId: CAMS_FORM,
      });
    });

    it("answers sending with the stored reference", async () => {
      await submitted("MOH-TRL-2608-37ZP3BQ", { formId: CAMS_FORM });

      await expect(lookup("M0H-TRL-2608-37ZP3BQ")).resolves.toEqual({
        kind: "sending",
        reference: "MOH-TRL-2608-37ZP3BQ",
        receivedAt: SUBMITTED_AT.toISOString(),
        formId: CAMS_FORM,
      });
    });

    // The typed reference comes back, never the stored one: for an unpaid
    // application that would say it exists.
    it.each([
      ["unknown", "RAEH0-2608-ZZZZZZZ"],
      ["malformed", "N0T A REFERENCE'; --"],
      ["far too long", "0".repeat(500)],
      ["unpaid", "RAEH0-2608-37ZP3BQ"],
    ])(
      "answers not_found as typed for an %s reference",
      async (_case, typed) => {
        await submitted("RAEHO-2608-37ZP3BQ", {
          status: FormSubmissionStatus.PENDING_PAYMENT,
          submittedAt: null,
        });

        await expect(lookup(typed)).resolves.toEqual({
          kind: "not_found",
          reference: typed,
        });
      },
    );

    // Otherwise a lookup could answer with someone else's application. The
    // constraint's name is what makes minting retry with a new reference.
    it("refuses a second submission whose reference only looks the same", async () => {
      await submitted("RAEHO-2608-37ZP3BQ");

      await expect(submitted("RAEH0-2608-37ZP3BQ")).rejects.toMatchObject({
        driverError: {
          code: "23505",
          constraint: expect.stringContaining("reference_code"),
        },
      });
    });

    it("looks up by index, with the query the repository really sends", async () => {
      await submitted("RAEHO-2608-37ZP3BQ");
      const runner = db.createQueryRunner();
      const repo = new FormSubmissionRepository(db);
      const sent: { query: string; parameters?: unknown[] }[] = [];
      const logger = vi
        .spyOn(db.logger, "logQuery")
        .mockImplementation((query, parameters) => {
          sent.push({ query, parameters });
        });
      try {
        await repo.findByReference("RAEH0-2608-37ZP3BQ");
        const select = sent.find(({ query }) => query.startsWith("SELECT"))!;
        // One small table: without this the planner prefers a full scan.
        await runner.query("SET enable_seqscan = off");
        const plan = JSON.stringify(
          await runner.query(`EXPLAIN ${select.query}`, select.parameters),
        );
        expect(plan).toContain("UQ_form_submissions_reference_code_canonical");
        expect(plan).toContain("Index Cond");
      } finally {
        logger.mockRestore();
        await runner.query("RESET enable_seqscan");
        await runner.release();
      }
    });
  },
);
