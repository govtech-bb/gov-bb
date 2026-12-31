/**
 * The satisfaction survey's two routes against a REAL Postgres (#4022).
 *
 * That a response stays one row, is completed once, and is retried safely is
 * decided by the database, so a mocked repository can't show it. Everything is
 * real here (routes, survey recipe, validation, email processor, migrations)
 * except Amazon SES, which records the emails it is asked to send. The rate
 * limits are in survey-responses.throttle.http.spec.ts.
 *
 * DB-gated: it skips unless DB_HOST is set, so the normal test run skips it; CI
 * runs it in a dedicated step (see .github/workflows/ci.yml). Locally:
 *   DB_HOST=localhost DB_PORT=5432 DB_USERNAME=postgres DB_PASSWORD=postgres \
 *   DB_NAME=postgres pnpm --filter @govtech-bb/api exec vitest run \
 *   src/forms/survey-responses/survey-responses.integration.spec.ts \
 *   --coverage.enabled=false
 *
 * It works in its own database, which it creates and drops.
 */
import { randomUUID } from "node:crypto";
import { ValidationPipe, type INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { Test } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import request from "supertest";
import { DataSource } from "typeorm";
import { entities, migrations } from "@govtech-bb/database";
import { ResponseInterceptor } from "@/common/response.interceptor";
import { configs } from "@/config";
import { FormSubmissionEntity } from "@/database/entities/form-submission.entity";
import { SesMailer } from "@/email/ses-mailer";
import { Mission6Service } from "@/monitoring/mission6.service";
import { SUBMISSION_ID_TAG } from "../submissions/sqs/ses-event.types";
import { SurveyResponsesModule } from "./survey-responses.module";

const HAS_DB = !!process.env.DB_HOST;
const SERVER = {
  type: "postgres" as const,
  host: process.env.DB_HOST,
  port: parseInt(process.env.DB_PORT ?? "5432", 10),
  username: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
};
const TEST_DB = `survey_itest_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const SMOKE_TOKEN = "smoke-token-for-this-spec";

const FORM = "get-birth-certificate";
const REST = {
  "able-to-complete": { "able-to-complete": "yes" },
  "alternative-channel": { "alternative-channel": "phone" },
  "technical-problems": { "technical-problems": "no" },
};

(HAS_DB ? describe : describe.skip)(
  "survey responses (integration, real Postgres #4022)",
  () => {
    let admin: DataSource;
    let db: DataSource;
    let created = false;
    let app: INestApplication;
    const sendEmail = vi.fn();

    beforeAll(async () => {
      admin = new DataSource({
        ...SERVER,
        database: process.env.DB_NAME ?? "postgres",
      });
      await admin.initialize();
      await admin.query(`CREATE DATABASE "${TEST_DB}"`);
      created = true;

      vi.stubEnv("SMOKE_SUBMISSION_TOKEN", SMOKE_TOKEN);
      // The payments module won't start without these. Never called.
      vi.stubEnv("EZPAY_BASE_URL", "http://127.0.0.1:9");
      vi.stubEnv("EZPAY_DEPARTMENT_API_KEYS", "{}");
      const module = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            isGlobal: true,
            ignoreEnvFile: true,
            load: configs,
          }),
          EventEmitterModule.forRoot(),
          TypeOrmModule.forRoot({
            ...SERVER,
            database: TEST_DB,
            entities,
            migrations,
            migrationsRun: true,
          }),
          SurveyResponsesModule,
        ],
      }).compile();
      app = module.createNestApplication();
      // As main.ts registers them.
      app.useGlobalInterceptors(new ResponseInterceptor());
      app.useGlobalPipes(
        new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }),
      );
      await app.init();

      db = app.get(DataSource);
      vi.spyOn(
        app.get(SesMailer, { strict: false }).client,
        "send",
      ).mockImplementation(sendEmail);
    }, 60_000);

    afterAll(async () => {
      vi.unstubAllEnvs();
      await app?.close();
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
      sendEmail.mockReset().mockResolvedValue({ MessageId: "ses-id" });
      await db.query(`TRUNCATE "form_submissions" CASCADE`);
      // The seed has the survey switched off.
      await surveyIs("enabled");
    });

    const surveyIs = (status: string) =>
      db.query(
        `UPDATE "service_status" SET "status" = $1 WHERE "slug" = 'exit-survey'`,
        [status],
      );

    const rows = () => db.getRepository(FormSubmissionEntity).find();

    function start(
      body: object,
      {
        key = randomUUID() as string | null,
        smoke = undefined as string | undefined,
      } = {},
    ) {
      const req = request(app.getHttpServer()).post("/survey-responses");
      if (key !== null) req.set("Idempotency-Key", key);
      if (smoke) req.set("X-Smoke-Submission", smoke);
      return req.send(body);
    }

    async function started(body: object = {}) {
      const res = await start({ service: FORM, answer: "satisfied", ...body });
      expect(res.status).toBe(201);
      return res.body.data as { id: string; completionToken: string };
    }

    function complete(
      id: string,
      completionToken: string,
      values: object = REST,
      smoke?: string,
    ) {
      const req = request(app.getHttpServer()).post(
        `/survey-responses/${id}/complete`,
      );
      if (smoke) req.set("X-Smoke-Submission", smoke);
      return req.send({ completionToken, values });
    }

    const emailsAbout = (id: string) =>
      sendEmail.mock.calls
        .map(([command]) => command.input)
        .filter((email) =>
          email.EmailTags.some(
            (tag: { Name: string; Value: string }) =>
              tag.Name === SUBMISSION_ID_TAG && tag.Value === id,
          ),
        );

    /**
     * Emails go out after the reply. So that one too many is seen, this sends
     * another response behind it and waits for that one's email first.
     */
    async function expectEmailsAbout(id: string, count: number) {
      await vi.waitFor(() => expect(emailsAbout(id)).toHaveLength(count));
      const next = await started();
      await complete(next.id, next.completionToken);
      await vi.waitFor(() => expect(emailsAbout(next.id)).toHaveLength(1));
      expect(emailsAbout(id)).toHaveLength(count);
    }

    describe("the first answer", () => {
      it.each([
        ["a form", FORM],
        ["a tool", "tool:severance-calculator"],
        // Closed or on preview since the page was opened.
        ["a form that isn't public", "driver-licence-renewal"],
      ])("is saved as one started response about %s", async (_, service) => {
        const res = await start({ service, answer: "very-dissatisfied" });

        expect(res.status).toBe(201);
        const saved = await rows();
        expect(saved).toHaveLength(1);
        expect(saved[0]).toMatchObject({
          id: res.body.data.id,
          formId: "exit-survey",
          status: "draft",
          submittedAt: null,
        });
        expect(saved[0].values).toEqual({
          "difficulty-rating": {
            "referring-service": service,
            "satisfaction-rating": "very-dissatisfied",
          },
        });
        await expectEmailsAbout(res.body.data.id, 0);
      });

      it("returns only the id and a token, and stores neither the token nor the key", async () => {
        const key = randomUUID();
        const res = await start(
          { service: FORM, answer: "satisfied" },
          { key },
        );
        const { data } = res.body;

        expect(Object.keys(data).sort()).toEqual(["completionToken", "id"]);
        // 32 random bytes.
        expect(Buffer.from(data.completionToken, "base64url")).toHaveLength(32);
        const stored = JSON.stringify(await rows());
        expect(stored).not.toContain(data.completionToken);
        expect(stored).not.toContain(key);
      });

      it("can't be read back through /submissions with its stored key", async () => {
        await started();
        const [row] = await rows();

        const res = await request(app.getHttpServer())
          .post("/submissions")
          .set("Idempotency-Key", row.idempotencyKey)
          .send({ formId: "exit-survey", values: {} });

        expect(res.status).toBe(400);
        expect(res.body).not.toHaveProperty("data");
        expect(await rows()).toEqual([row]);
      });

      it.each([
        ["an unknown service", { service: "not-a-form" }],
        ["an unknown tool", { service: "tool:not-a-tool" }],
        ["a tool without its prefix", { service: "severance-calculator" }],
        ["an answer the survey doesn't offer", { answer: "very-easy" }],
        ["no answer", { answer: undefined }],
        ["a field it doesn't take", { email: "a.person@example.com" }],
      ])("refuses %s and saves nothing", async (_, over) => {
        const res = await start({
          service: FORM,
          answer: "satisfied",
          ...over,
        });

        expect(res.status).toBe(400);
        expect(await rows()).toEqual([]);
      });

      it.each([
        ["no", null],
        ["a guessable", "1"],
        ["a time-based", "c232ab00-9414-11ec-b3c8-9f6bdeced846"],
      ])("refuses %s Idempotency-Key", async (_, key) => {
        const res = await start(
          { service: FORM, answer: "satisfied" },
          { key },
        );

        expect(res.status).toBe(400);
        expect(await rows()).toEqual([]);
      });

      it("is refused while the survey is switched off", async () => {
        await surveyIs("disabled");

        const res = await start({ service: FORM, answer: "satisfied" });

        expect(res.status).toBe(404);
        expect(await rows()).toEqual([]);
      });

      it("is counted straight away, and still once when the rest is sent (#4023)", async () => {
        const counts = async () =>
          (
            await new Mission6Service(db, {
              findAll: async () => [],
            } as never).surveyCounts("exit-survey", new Set([FORM]))
          ).rows;
        const { id, completionToken } = await started();

        expect(await counts()).toEqual([
          expect.objectContaining({ responses: 1, completed: 0 }),
        ]);

        await complete(id, completionToken);

        expect(await counts()).toEqual([
          expect.objectContaining({ responses: 1, completed: 1 }),
        ]);
      });
    });

    describe("a reference code that is already taken", () => {
      afterEach(() =>
        db.query(`DROP FUNCTION IF EXISTS "take_reference" CASCADE`),
      );

      // Each breaks a different unique index.
      it.each([
        ["the same code", `NEW."reference_code"`],
        // A code always has a 0 or a 1: its month does.
        ["a look-alike", `translate(NEW."reference_code", '01', 'OI')`],
      ])("is replaced with a new one, for %s", async (_, takenCode) => {
        // Another row takes the first code tried, just before ours is saved.
        await db.query(`
          CREATE FUNCTION "take_reference"() RETURNS trigger AS $$
          DECLARE other "form_submissions" := NEW;
          BEGIN
            IF NOT EXISTS (SELECT FROM "form_submissions") THEN
              other."id" := gen_random_uuid();
              other."idempotency_key" := 'another-submission';
              other."reference_code" := ${takenCode};
              INSERT INTO "form_submissions" VALUES (other.*);
            END IF;
            RETURN NEW;
          END $$ LANGUAGE plpgsql;
          CREATE TRIGGER "take_reference" BEFORE INSERT ON "form_submissions"
            FOR EACH ROW WHEN (pg_trigger_depth() = 0)
            EXECUTE FUNCTION "take_reference"();
        `);

        const { id } = await started();

        const saved = await rows();
        expect(saved).toHaveLength(2);
        expect(
          saved.find((row) => row.idempotencyKey !== "another-submission"),
        ).toMatchObject({ id, status: "draft" });
      });
    });

    describe("a retried first answer", () => {
      it("keeps one response and gives a token that works", async () => {
        const key = randomUUID();
        const body = { service: FORM, answer: "satisfied" };
        const first = await start(body, { key });
        const retry = await start({ ...body, answer: "neither" }, { key });

        expect(retry.status).toBe(200);
        expect(retry.body.data.id).toBe(first.body.data.id);
        const saved = await rows();
        expect(saved).toHaveLength(1);
        expect(saved[0].values).toMatchObject({
          "difficulty-rating": { "satisfaction-rating": "satisfied" },
        });

        const { id, completionToken } = retry.body.data;
        expect(
          (await complete(id, first.body.data.completionToken)).status,
        ).toBe(404);
        expect((await complete(id, completionToken)).status).toBe(200);
      });

      it("keeps one response when both arrive at once", async () => {
        const key = randomUUID();
        const body = { service: FORM, answer: "satisfied" };

        const both = await Promise.all([
          start(body, { key }),
          start(body, { key }),
        ]);

        expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
        expect(await rows()).toHaveLength(1);
        // The browser can't tell which of the two tokens was stored last, so
        // asking once more has to give one that works.
        const { id, completionToken } = (await start(body, { key })).body.data;
        expect((await complete(id, completionToken)).status).toBe(200);
      });

      it("is refused once the response is complete", async () => {
        const key = randomUUID();
        const body = { service: FORM, answer: "satisfied" };
        const { id, completionToken } = (await start(body, { key })).body.data;
        await complete(id, completionToken);

        expect((await start(body, { key })).status).toBe(409);
        expect(await rows()).toHaveLength(1);
      });
    });

    describe("the rest of the answers", () => {
      it.each([
        ["a form", FORM],
        ["a tool", "tool:severance-calculator"],
      ])(
        "complete the response about %s and send one email",
        async (_, service) => {
          const { id, completionToken } = await started({ service });
          const [before] = await rows();

          const res = await complete(id, completionToken);

          expect(res.status).toBe(200);
          expect(res.body.data).toEqual({ id });
          const saved = await rows();
          expect(saved).toHaveLength(1);
          expect(saved[0]).toMatchObject({
            id,
            status: "submitted",
            submittedAt: expect.any(Date),
            // The month it counts in is the first answer's.
            createdAt: before.createdAt,
            referenceCode: before.referenceCode,
          });
          expect(saved[0].values).toEqual({
            "difficulty-rating": {
              "referring-service": service,
              "satisfaction-rating": "satisfied",
            },
            ...REST,
          });
          // With the audit trail every submission has.
          expect(saved[0].meta).toMatchObject({ schemaVersion: 2 });
          await expectEmailsAbout(id, 1);
          expect(emailsAbout(id)[0].Destination.ToAddresses).toEqual([
            "feedback@govtech.bb",
          ]);
        },
      );

      it("can't change the first answer or the service", async () => {
        const { id, completionToken } = await started();

        const res = await complete(id, completionToken, {
          ...REST,
          "difficulty-rating": {
            "referring-service": "tool:bank-holidays",
            "satisfaction-rating": "very-satisfied",
          },
        });

        expect(res.status).toBe(200);
        expect((await rows())[0].values).toMatchObject({
          "difficulty-rating": {
            "referring-service": FORM,
            "satisfaction-rating": "satisfied",
          },
        });
      });

      it("are refused if one is missing, and can be sent again", async () => {
        const { id, completionToken } = await started();
        const { "able-to-complete": _, ...missingOne } = REST;

        const res = await complete(id, completionToken, missingOne);

        expect(res.status).toBe(422);
        expect((await rows())[0].status).toBe("draft");
        expect((await complete(id, completionToken)).status).toBe(200);
        await expectEmailsAbout(id, 1);
      });

      it.each([
        ["a wrong token", async () => (await started()).id],
        ["an unknown id", async () => randomUUID() as string],
        ["an id that isn't one", async () => "not-an-id"],
        [
          "a survey sent whole through /submissions",
          async () =>
            (
              await db.getRepository(FormSubmissionEntity).save({
                idempotencyKey: randomUUID(),
                referenceCode: "ES-2612-37ZP3BQ",
                formId: "exit-survey",
                status: "submitted" as never,
                values: {},
                meta: { schemaVersion: 2 },
              })
            ).id,
        ],
      ])("are refused the same way for %s", async (_, idOf) => {
        const id = await idOf();
        const before = await rows();

        const res = await complete(id, "not-the-token");

        expect(res.status).toBe(404);
        expect(res.body.message).toBe("Survey response not found");
        expect(await rows()).toEqual(before);
        await expectEmailsAbout(id, 0);
      });

      it("are refused the second time", async () => {
        const { id, completionToken } = await started();
        await complete(id, completionToken);
        const before = await rows();

        const res = await complete(id, completionToken, {
          ...REST,
          "alternative-channel": { "alternative-channel": "paper-form" },
        });

        expect(res.status).toBe(409);
        expect(await rows()).toEqual(before);
      });

      it("are taken once when sent several times at once", async () => {
        const { id, completionToken } = await started();

        const all = await Promise.all(
          Array.from({ length: 4 }, () => complete(id, completionToken)),
        );

        expect(all.map((r) => r.status).sort()).toEqual([200, 409, 409, 409]);
        await expectEmailsAbout(id, 1);
      });

      it("are refused while the survey is switched off", async () => {
        const { id, completionToken } = await started();
        await surveyIs("disabled");

        expect((await complete(id, completionToken)).status).toBe(400);
        expect((await rows())[0].status).toBe("draft");
      });
    });

    describe("the business log", () => {
      let written: string[];
      const logged = (event: string) =>
        written.filter((line) => line.includes(`"${event}"`));

      beforeEach(() => {
        written = [];
        const write = vi
          .spyOn(process.stdout, "write")
          .mockImplementation((line) => {
            written.push(String(line));
            return true;
          });
        return () => write.mockRestore();
      });

      it("counts each response once when started and once when completed", async () => {
        const key = randomUUID();
        const body = { service: FORM, answer: "very-dissatisfied" };
        const first = await start(body, { key });
        const retry = await start(body, { key });
        const { id, completionToken } = retry.body.data;
        const comment = "The page was too long";
        const rest = {
          ...REST,
          "areas-for-improvement": { "areas-for-improvement": comment },
        };

        const all = await Promise.all(
          Array.from({ length: 4 }, () => complete(id, completionToken, rest)),
        );

        expect(all.map((r) => r.status).sort()).toEqual([200, 409, 409, 409]);
        const lines = [
          ...logged("survey_response_started"),
          ...logged("submission_accepted"),
        ];
        expect(lines.map((line) => JSON.parse(line))).toEqual([
          expect.objectContaining({
            event: "survey_response_started",
            form_id: "exit-survey",
            submission_id: id,
            test: false,
          }),
          expect.objectContaining({
            event: "submission_accepted",
            form_id: "exit-survey",
            submission_id: id,
            smoke: false,
            test: false,
          }),
        ]);
        const [row] = await rows();
        for (const secret of [
          body.answer,
          comment,
          key,
          first.body.data.completionToken,
          completionToken,
          row.referenceCode,
        ]) {
          expect(lines.join()).not.toContain(secret);
        }
      });

      it("says when a response is a test", async () => {
        const { id, completionToken } = await started({ test: true });
        await complete(id, completionToken);

        const lines = [
          ...logged("survey_response_started"),
          ...logged("submission_accepted"),
        ];
        expect(lines.map((line) => JSON.parse(line).test)).toEqual([
          true,
          true,
        ]);
      });
    });

    describe("a test answer", () => {
      it("is stored as a test, and stays one when completed", async () => {
        const { id, completionToken } = await started({ test: true });
        expect((await rows())[0].meta).toMatchObject({ test: true });

        await complete(id, completionToken);

        expect((await rows())[0].meta).toMatchObject({ test: true });
        // The check on the live site has to show that the email arrives.
        await expectEmailsAbout(id, 1);
      });

      it("isn't what an ordinary answer, or a wrong smoke token, makes", async () => {
        await start({ service: FORM, answer: "satisfied" }, { smoke: "wrong" });

        expect((await rows())[0].meta).not.toHaveProperty("test");
      });

      it("stays one when the first answer is retried", async () => {
        const key = randomUUID();
        const body = { service: FORM, answer: "satisfied" };
        await start({ ...body, test: true }, { key });

        await start(body, { key });

        expect((await rows())[0].meta).toMatchObject({ test: true });
      });

      it.each([
        ["both parts", SMOKE_TOKEN],
        ["only the rest", undefined],
      ])(
        "is what the smoke token makes on %s, with no email (ADR 0087)",
        async (_, smoke) => {
          const first = await start(
            { service: FORM, answer: "satisfied" },
            { smoke },
          );
          const { id, completionToken } = first.body.data;

          const res = await complete(id, completionToken, REST, SMOKE_TOKEN);

          expect(res.status).toBe(200);
          expect((await rows())[0].meta).toMatchObject({ test: true });
          await expectEmailsAbout(id, 0);
        },
      );
    });
  },
);
