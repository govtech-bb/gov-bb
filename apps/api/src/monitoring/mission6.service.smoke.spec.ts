import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import { migrations } from "@govtech-bb/database";
import { Mission6Service, type Mission6SurveyRow } from "./mission6.service";

// The Mission 6 counting rules live in the SQL, which the unit spec mocks.
// This runs the real queries against Postgres: set DB_HOST etc. to a database
// you can write to (skipped otherwise, like the other smoke specs). On an
// empty database it runs the package migrations first (kept afterwards); on
// one that already has the forms tables it runs none, so a feature branch's
// unmerged migrations never land on a shared database. It inserts rows under
// a unique form-id prefix, reads only those back, and deletes them afterwards.
const HAS_DB = !!process.env.DB_HOST;

(HAS_DB ? describe : describe.skip)(
  "Mission6Service against Postgres (smoke)",
  () => {
    const prefix = `__smoke-m6-${Date.now()}-`;
    const formA = `${prefix}a`;
    const formB = `${prefix}b`;
    // The survey's own form id here, so only this run's responses are read.
    const survey = `${prefix}survey`;
    // The services the feedback is about: real form ids (the feed only passes
    // on a value shaped like one).
    const svcA = "get-birth-certificate";
    const svcB = "apply-for-food-business-licence";
    let dataSource: DataSource;
    let service: Mission6Service;

    const submission = async (
      formId: string,
      status: string,
      createdAtUtc: string,
      values: unknown,
      meta: unknown = null,
    ): Promise<string> => {
      const id = randomUUID();
      await dataSource.query(
        `INSERT INTO "form_submissions"
           ("id", "form_id", "status", "values", "created_at", "idempotency_key", "reference_code", "meta")
         VALUES ($1::uuid, $2, $3, $4, $5, $1::text, $1::text, $6)`,
        [
          id,
          formId,
          status,
          JSON.stringify(values),
          createdAtUtc,
          meta && JSON.stringify(meta),
        ],
      );
      return id;
    };

    const payment = async (
      formId: string,
      submissionId: string,
      transactions: {
        number: string;
        status: string;
        amount: string;
        settled: string | null;
      }[],
      paymentStatus = "success",
    ) => {
      const id = randomUUID();
      await dataSource.query(
        `INSERT INTO "payments"
           ("id", "reference_number", "submission_id", "form_id", "provider",
            "department", "payment_code", "expected_amount", "description", "status")
         VALUES ($1, $1, $2, $3, 'ezpay', 'smoke', 'smoke', 0, 'smoke', $4)`,
        [id, submissionId, formId, paymentStatus],
      );
      for (const t of transactions) {
        await dataSource.query(
          `INSERT INTO "payment_transactions"
             ("payment_id", "transaction_number", "status", "amount", "date_settled")
           VALUES ($1, $2, $3, $4, $5)`,
          [id, t.number, t.status, t.amount, t.settled],
        );
      }
    };

    beforeAll(async () => {
      dataSource = new DataSource({
        type: "postgres",
        host: process.env.DB_HOST,
        port: parseInt(process.env.DB_PORT ?? "5432", 10),
        username: process.env.DB_USERNAME,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
        entities: [],
        migrations,
        synchronize: false,
      });
      await dataSource.initialize();
      const [{ exists }] = await dataSource.query(
        `SELECT to_regclass('public.form_submissions') IS NOT NULL AS "exists"`,
      );
      if (!exists) {
        // The first migration uses uuid_generate_v4(); a fresh database
        // lacks it.
        await dataSource.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
        await dataSource.runMigrations();
      }
      service = new Mission6Service(dataSource, {
        findAll: async () => [],
      } as never);

      // national-id is not identity data, so it must never leave the
      // database (see the last test).
      const citizen = {
        "national-id": "123456-7890",
        you: { email: "a.person@gmail.com", "national-id": "123456-7890" },
      };
      // Applications, form A. 03:30 UTC on 1 Nov is 23:30 on 31 Oct in
      // Barbados; 04:30 UTC is midnight-thirty on 1 Nov.
      const paid = await submission(
        formA,
        "complete",
        "2026-11-01 03:30",
        citizen,
      );
      await submission(formA, "submitted", "2026-11-01 04:30", citizen);
      await submission(formA, "processing", "2026-11-01 04:30", {
        you: { email: "officer@barbados.gov.bb" },
      });
      // Team tests: a govtech address, and a name whose keys come back in
      // jsonb order (last-name before first-name).
      await submission(formA, "submitted", "2026-11-01 04:30", {
        you: { email: "dev@govtech.bb" },
      });
      await submission(formA, "submitted", "2026-11-01 04:30", {
        you: { "first-name": "John", "last-name": "Doe" },
      });
      // Not applications.
      await submission(formA, "pending_payment", "2026-11-01 04:30", citizen);
      await submission(formA, "draft", "2026-11-01 04:30", citizen);
      await submission(formA, "error", "2026-11-01 04:30", citizen);
      // Repeatable steps (arrays) and a non-object values blob don't break
      // the identity lookup.
      await submission(formB, "submitted", "2026-11-01 04:30", {
        kids: [{ "first-name": "Test" }],
      });
      await submission(formB, "submitted", "2026-11-01 04:30", []);

      // Payments, form A. date_settled is Barbados local time: not shifted.
      await payment(formA, paid, [
        {
          number: `${Date.now()}1`,
          status: "success",
          amount: "10.10",
          settled: "2026-11-01 01:00",
        },
        {
          number: `${Date.now()}2`,
          status: "success",
          amount: "20.20",
          settled: "2026-11-01 02:00",
        },
        {
          number: `${Date.now()}3`,
          status: "failed",
          amount: "99.00",
          settled: "2026-11-01 02:00",
        },
        {
          number: `${prefix}tx-1`,
          status: "success",
          amount: "99.00",
          settled: "2026-11-01 02:00",
        },
        {
          number: `${Date.now()}4`,
          status: "success",
          amount: "99.00",
          settled: null,
        },
      ]);
      // A payment whose submission isn't there is still counted.
      await payment(formA, randomUUID(), [
        {
          number: `${Date.now()}5`,
          status: "success",
          amount: "5.00",
          settled: "2026-11-02 09:00",
        },
      ]);
      // EzPay settled a different amount from the one expected: the payment is
      // 'mismatched' but the money was received, so it counts, with the
      // EzPay amount.
      await payment(
        formA,
        randomUUID(),
        [
          {
            number: `${Date.now()}7`,
            status: "success",
            amount: "2.50",
            settled: "2026-11-04 09:00",
          },
        ],
        "mismatched",
      );
      // A team test's payment is left out.
      const teamPaid = await submission(
        formA,
        "pending_payment",
        "2026-11-01 04:30",
        {
          you: { email: "dev@govtech.bb" },
        },
      );
      await payment(formA, teamPaid, [
        {
          number: `${Date.now()}6`,
          status: "success",
          amount: "7.00",
          settled: "2026-11-03 09:00",
        },
      ]);
    }, 60_000);

    // Feedback survey responses (6.6, 6.8), as the recipe stores them: each
    // answer under its step id. 03:30 UTC on 1 Nov is still October in Barbados.
    const answer = (
      service: unknown,
      ease: unknown,
      clarity: unknown,
      problem: unknown,
      extra = {},
    ) => ({
      "difficulty-rating": {
        "referring-service": service,
        "difficulty-rating": ease,
      },
      "clarity-rating": { "clarity-rating": clarity },
      "technical-problems": {
        "technical-problems": problem,
        "technical-problems-description": "free text never read",
      },
      "areas-for-improvement": {
        "areas-for-improvement": "free text never read",
      },
      ...extra,
    });
    beforeAll(async () => {
      await submission(
        survey,
        "submitted",
        "2026-11-01 05:00",
        answer(svcA, "very-easy", "clear", "no"),
      );
      await submission(
        survey,
        "complete",
        "2026-11-02 05:00",
        answer(svcA, "very-easy", "clear", "no"),
      );
      await submission(
        survey,
        "submitted",
        "2026-11-01 03:30",
        answer(svcA, "easy", "very-unclear", "yes"),
      );
      // An older flat submission: answers at the top level.
      await submission(survey, "submitted", "2026-11-03 05:00", {
        "referring-service": svcB,
        "difficulty-rating": "difficult",
        "clarity-rating": "unclear",
        "technical-problems": "no",
      });
      // No service recorded, an unknown answer, and a typed "service".
      await submission(
        survey,
        "submitted",
        "2026-11-03 05:00",
        answer(undefined, "neither", "neither", "no"),
      );
      await submission(
        survey,
        "submitted",
        "2026-11-03 05:00",
        answer("Jane Doe", "nonsense", "clear", "no"),
      );
      // A "service" shaped like a form id that isn't one of ours: a citizen
      // can edit the link, so it must not reach the console.
      await submission(
        survey,
        "submitted",
        "2026-11-03 05:00",
        answer("jane-doe-2468123456", "easy", "clear", "no"),
      );
      // The questions asked since #4459. A first answer waits as a draft
      // (ADR 0148) until the rest completes the same row.
      const first = (about: string, satisfaction: string) => ({
        "difficulty-rating": {
          "referring-service": about,
          "satisfaction-rating": satisfaction,
        },
      });
      const rest = {
        "able-to-complete": { "able-to-complete": "partly" },
        "alternative-channel": { "alternative-channel": "phone" },
        "technical-problems": { "technical-problems": "no" },
      };
      const started = { completionTokenHash: "never read" };
      const tool = "tool:severance-calculator";
      const respond = (
        status: string,
        values: unknown,
        meta: unknown = started,
        createdAtUtc = "2026-12-03 05:00",
      ) => submission(survey, status, createdAtUtc, values, meta);

      await respond("draft", first(svcA, "satisfied"));
      await respond("draft", first(svcA, "satisfied"));
      // Finished in January, but still a December response.
      const finishedLater = await respond("processing", {
        ...first(svcA, "satisfied"),
        ...rest,
      });
      await dataSource.query(
        `UPDATE "form_submissions" SET "submitted_at" = '2027-01-05' WHERE "id" = $1`,
        [finishedLater],
      );
      await respond("submitted", {
        ...first(svcA, "satisfied"),
        ...rest,
        "able-to-complete": { "able-to-complete": "no" },
        "alternative-channel": { "alternative-channel": "paper-form" },
      });
      await respond("draft", first(tool, "dissatisfied"));
      await respond("complete", { ...first(tool, "satisfied"), ...rest });
      // Answered at 23:30 on 31 December in Barbados: a December response.
      await respond("draft", first(svcB, "neither"), null, "2027-01-01 03:30");
      // A tool we don't have, and a tool's ID without its prefix.
      await respond("submitted", first("tool:jane-doe", "neither"));
      await respond("submitted", first("severance-calculator", "neither"));
      // The team's own tests, started and completed.
      const test = { ...started, test: true };
      await respond("draft", first(svcA, "satisfied"), test);
      await respond(
        "submitted",
        { ...first(tool, "satisfied"), ...rest },
        test,
      );
      // Left out: feedback about our own e2e form, and a survey that failed.
      await submission(
        survey,
        "submitted",
        "2026-11-03 05:00",
        answer("e2e-j4-case-check", "very-easy", "very-clear", "no"),
      );
      await submission(
        survey,
        "error",
        "2026-11-03 05:00",
        answer(svcA, "very-easy", "very-clear", "no"),
      );
    });

    afterAll(async () => {
      if (!dataSource?.isInitialized) return;
      await dataSource.query(
        `DELETE FROM "payment_transactions" WHERE "payment_id" IN
           (SELECT "id" FROM "payments" WHERE "form_id" LIKE $1)`,
        [`${prefix}%`],
      );
      await dataSource.query(`DELETE FROM "payments" WHERE "form_id" LIKE $1`, [
        `${prefix}%`,
      ]);
      await dataSource.query(
        `DELETE FROM "form_submissions" WHERE "form_id" LIKE $1`,
        [`${prefix}%`],
      );
      await dataSource.destroy();
    });

    const ours = <T extends { formId: string }>(rows: T[]) =>
      rows.filter((r) => r.formId.startsWith(prefix));

    it("counts applications by service and Barbados month, tests left out", async () => {
      const r = await service.report();
      // The survey's own responses are applications to the survey form; this
      // test is about forms A and B.
      expect(ours(r.applications).filter((x) => x.formId !== survey)).toEqual([
        { formId: formA, month: "2026-10", applications: 1, leftOutAsTests: 0 },
        { formId: formA, month: "2026-11", applications: 2, leftOutAsTests: 2 },
        { formId: formB, month: "2026-11", applications: 2, leftOutAsTests: 0 },
      ]);
    });

    it("counts successful numeric settled payments with the BBD total, tests left out", async () => {
      const r = await service.report();
      expect(ours(r.payments)).toEqual([
        {
          formId: formA,
          month: "2026-11",
          payments: 4,
          amountBbd: 37.8,
          leftOutAsTests: 1,
        },
      ]);
    });

    it("takes only email and name answers out of the database", async () => {
      const seen: {
        formId: string;
        identity: Record<string, unknown> | null;
      }[] = [];
      const recording = new Mission6Service(
        {
          query: async (sql: string, params?: unknown[]) => {
            const rows = await dataSource.query(sql, params);
            seen.push(...rows.filter((r: { formId?: string }) => r.formId));
            return rows;
          },
        } as never,
        { findAll: async () => [] } as never,
      );
      await recording.report();

      const keys = ours(seen).flatMap((r) => Object.keys(r.identity ?? {}));
      expect(keys).toContain("you.email");
      expect(keys.filter((k) => !/(email|name)/i.test(k))).toEqual([]);
    });

    describe("survey responses", () => {
      const counts = () => service.surveyCounts(survey, new Set([svcA, svcB]));
      const from = async (month: string) =>
        (await counts()).rows.filter((r) => r.month === month);
      const old = (o: Partial<Mission6SurveyRow>) => ({
        month: "2026-11",
        service: svcA,
        serviceType: "form",
        satisfaction: null,
        ableToComplete: null,
        alternativeChannel: null,
        ease: null,
        clarity: null,
        technicalProblem: "no",
        responses: 1,
        completed: 1,
        ...o,
      });
      const firstOnly = (o: Partial<Mission6SurveyRow>) =>
        old({
          month: "2026-12",
          technicalProblem: null,
          completed: 0,
          ...o,
        });
      const full = (o: Partial<Mission6SurveyRow>) =>
        old({
          month: "2026-12",
          satisfaction: "satisfied",
          ableToComplete: "partly",
          alternativeChannel: "phone",
          ...o,
        });

      it("still counts the earlier questions by combination of answers", async () => {
        expect(await from("2026-10")).toEqual([
          old({
            month: "2026-10",
            ease: "easy",
            clarity: "very-unclear",
            technicalProblem: "yes",
          }),
        ]);
        const noService = { service: null, serviceType: null };
        expect(await from("2026-11")).toEqual([
          old({ service: svcB, ease: "difficult", clarity: "unclear" }),
          old({
            ease: "very-easy",
            clarity: "clear",
            responses: 2,
            completed: 2,
          }),
          old({ ...noService, ease: "easy", clarity: "clear" }),
          old({ ...noService, ease: "neither", clarity: "neither" }),
          old({ ...noService, clarity: "clear" }),
        ]);
      });

      it("counts a first answer on its own, by the month it was given, and apart from full responses", async () => {
        const rows = await from("2026-12");
        expect(rows.filter((r) => r.serviceType === "form")).toEqual([
          firstOnly({ service: svcB, satisfaction: "neither" }),
          full({ ableToComplete: "no", alternativeChannel: "paper-form" }),
          full({}),
          firstOnly({ satisfaction: "satisfied", responses: 2 }),
        ]);
        expect(await from("2027-01")).toEqual([]);
      });

      it("counts a tool under its own ID, and never passes on one we don't have", async () => {
        const rows = await from("2026-12");
        const tool = {
          service: "severance-calculator",
          serviceType: "tool",
        } as const;
        expect(rows.filter((r) => r.serviceType !== "form")).toEqual([
          firstOnly({ ...tool, satisfaction: "dissatisfied" }),
          full(tool),
          firstOnly({
            service: null,
            serviceType: null,
            satisfaction: "neither",
            responses: 2,
            completed: 2,
          }),
        ]);
      });

      it("leaves out the team's tests and our e2e forms, and only counts them", async () => {
        const r = await counts();
        expect(r.leftOutAsTests).toBe(2);
        expect(r.leftOutAsE2e).toBe(1);
      });

      it("leaves a completed test out of the survey's own application count too", async () => {
        const { applications } = await service.report();
        expect(
          applications.filter(
            (r) => r.formId === survey && r.month === "2026-12",
          ),
        ).toEqual([
          {
            formId: survey,
            month: "2026-12",
            applications: 5,
            leftOutAsTests: 1,
          },
        ]);
      });

      it("takes only the counted answers out of the database, and never returns a made-up service", async () => {
        const seen: object[] = [];
        const recording = new Mission6Service(
          {
            query: async (sql: string, params?: unknown[]) => {
              const rows = await dataSource.query(sql, params);
              seen.push(...rows);
              return rows;
            },
          } as never,
          { findAll: async () => [] } as never,
        );
        const r = await recording.surveyCounts(survey, new Set([svcA]));
        expect(Object.keys(seen[0]).sort()).toEqual([
          "ableToComplete",
          "alternativeChannel",
          "clarity",
          "completed",
          "ease",
          "isTest",
          "month",
          "satisfaction",
          "service",
          "technicalProblem",
        ]);
        expect(JSON.stringify(seen)).not.toMatch(/free text|never read/);
        expect(JSON.stringify(r)).not.toMatch(/Jane|jane-doe/);
      });
    });
  },
);
