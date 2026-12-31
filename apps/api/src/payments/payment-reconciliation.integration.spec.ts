/**
 * Payment reconciliation against a REAL Postgres (#4413).
 *
 * Whether a paid submission is found, finished once and left alone when it
 * should be is decided by SQL, row locks and rollbacks, so a mocked repository
 * can't show it. Everything is real here (module, recipes, migrations, events)
 * except EzPay, which is a local HTTP server answering `check_api` as the live
 * one does: it knows a transaction number, but never a reference alone (#3775).
 *
 * DB-gated: it skips unless DB_HOST is set, so the normal test run skips it; CI
 * runs it in a dedicated step (see .github/workflows/ci.yml). Locally:
 *   DB_HOST=localhost DB_PORT=5432 DB_USERNAME=postgres DB_PASSWORD=postgres \
 *   DB_NAME=postgres pnpm --filter @govtech-bb/api exec vitest run \
 *   src/payments/payment-reconciliation.integration.spec.ts \
 *   --coverage.enabled=false
 *
 * It works in its own database, which it creates and drops.
 */
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { EventEmitter2, EventEmitterModule } from "@nestjs/event-emitter";
import { Test } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { entities, migrations } from "@govtech-bb/database";
import { configs } from "@/config";
import {
  FormSubmissionEntity,
  FormSubmissionStatus,
} from "@/database/entities/form-submission.entity";
import {
  PaymentEntity,
  PaymentProvider,
  PaymentStatus,
} from "@/database/entities/payment.entity";
import type { SubmissionCreatedEvent } from "@/forms/submissions/submissions.types";
import { SlackNotifierService } from "@/notifications/slack-notifier.service";
import { PaymentReconciliationService } from "./payment-reconciliation.service";
import { PaymentReturnController } from "./payment-return.controller";
import { PaymentWebhookService } from "./payment-webhook.service";
import { PaymentsModule } from "./payments.module";

const HAS_DB = !!process.env.DB_HOST;
const SERVER = {
  type: "postgres" as const,
  host: process.env.DB_HOST,
  port: parseInt(process.env.DB_PORT ?? "5432", 10),
  username: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
};
const TEST_DB = `payments_itest_${randomUUID().replaceAll("-", "").slice(0, 16)}`;

const FORM = "get-birth-certificate";
const NO_SUCH_FORM = "no-such-form";
// Transaction numbers the EzPay stand-in treats differently from a paid one.
const DECLINED = "TXN-DECLINED";
const WRONG_AMOUNT = "TXN-WRONG-AMOUNT";
const UNFINISHED = "TXN-UNFINISHED";

(HAS_DB ? describe : describe.skip)(
  "payment reconciliation (integration, real Postgres #4413)",
  () => {
    let admin: DataSource;
    let db: DataSource;
    let created = false;
    let app: INestApplication;
    let ezpay: Server;
    let reconciliation: PaymentReconciliationService;
    let confirmations: PaymentWebhookService;
    let events: SubmissionCreatedEvent[] = [];
    let declined = new Set<string>();

    beforeAll(async () => {
      ezpay = createServer(async (req, res) => {
        let body = "";
        for await (const chunk of req) body += chunk;
        const transaction = new URLSearchParams(body).get("transaction_number");
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify(
            transaction
              ? {
                  _status: declined.has(transaction)
                    ? "Failed"
                    : transaction === UNFINISHED
                      ? "Initiated"
                      : "Success",
                  _transaction_number: transaction,
                  _amount: transaction === WRONG_AMOUNT ? "10.00" : "50.00",
                  _processor: "Visa",
                }
              : { success: false, msg: "No Transaction Linked To Reference" },
          ),
        );
      });
      await new Promise<void>((resolve) =>
        ezpay.listen(0, "127.0.0.1", resolve),
      );

      admin = new DataSource({
        ...SERVER,
        database: process.env.DB_NAME ?? "postgres",
      });
      await admin.initialize();
      await admin.query(`CREATE DATABASE "${TEST_DB}"`);
      created = true;

      const { port } = ezpay.address() as AddressInfo;
      vi.stubEnv("EZPAY_BASE_URL", `http://127.0.0.1:${port}`);
      vi.stubEnv("EZPAY_DEPARTMENT_API_KEYS", '{"default":"test-key"}');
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
          PaymentsModule,
        ],
      }).compile();
      app = module.createNestApplication();
      await app.init();

      db = app.get(DataSource);
      reconciliation = app.get(PaymentReconciliationService);
      confirmations = app.get(PaymentWebhookService);
      app
        .get(EventEmitter2)
        .on("submission.created", (event: SubmissionCreatedEvent) =>
          events.push(event),
        );
    }, 60_000);

    afterAll(async () => {
      vi.unstubAllEnvs();
      await app?.close();
      ezpay?.close();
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
      events = [];
      declined = new Set([DECLINED]);
      await db.query(
        `TRUNCATE "form_submissions", "payments", "payment_transactions" CASCADE`,
      );
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      await savesWork();
    });

    /** A submission waiting for payment, and its payment. */
    async function waiting(overrides: Partial<PaymentEntity> = {}) {
      const submission = await db.getRepository(FormSubmissionEntity).save({
        idempotencyKey: randomUUID(),
        referenceCode: `TEST-${randomUUID()}`,
        formId: FORM,
        formVersion: null,
        status: FormSubmissionStatus.PENDING_PAYMENT,
        values: { applicant: { "first-name": "Test" } },
        meta: null,
        submittedAt: null,
      });
      const payment = await db.getRepository(PaymentEntity).save({
        referenceNumber: randomUUID(),
        submissionId: submission.id,
        formId: FORM,
        provider: PaymentProvider.EZPAY,
        department: "test",
        paymentCode: "CODE",
        expectedAmount: "50.00",
        description: "Test payment",
        status: PaymentStatus.INITIATED,
        ...overrides,
      });
      return { submission, payment };
    }

    const confirm = (payment: PaymentEntity, transactionNumber: string) =>
      confirmations.confirmReturn({
        reference: payment.referenceNumber,
        transactionNumber,
      });

    /** What the citizen's browser is told when they come back from EzPay. */
    const paymentShown = async (payment: PaymentEntity, tx: string) => {
      const { url } = await app
        .get(PaymentReturnController)
        .ezpayReturn(payment.referenceNumber, tx);
      return new URL(url).searchParams.get("payment");
    };

    /** Makes Postgres refuse every change to a submission. */
    const savesFail = async () => {
      await db.query(
        `CREATE FUNCTION refuse_save() RETURNS trigger LANGUAGE plpgsql AS
         $$ BEGIN RAISE EXCEPTION 'save refused'; END $$`,
      );
      await db.query(
        `CREATE TRIGGER refuse_save BEFORE UPDATE ON "form_submissions"
         FOR EACH ROW EXECUTE FUNCTION refuse_save()`,
      );
    };
    const savesWork = () =>
      db.query(`DROP FUNCTION IF EXISTS refuse_save() CASCADE`);

    const formIdIs = (payment: PaymentEntity, formId: string) =>
      db.getRepository(PaymentEntity).update(payment.id, { formId });

    const statusIs = (payment: PaymentEntity, status: PaymentStatus) =>
      db.getRepository(PaymentEntity).update(payment.id, { status });

    /** Resolves once this many sessions are waiting for a row lock. */
    const blocked = (sessions: number) =>
      vi.waitFor(
        async () => {
          const [{ count }] = await admin.query(
            `SELECT COUNT(*)::int AS "count" FROM pg_stat_activity
             WHERE "datname" = $1 AND "wait_event_type" = 'Lock'`,
            [TEST_DB],
          );
          expect(count).toBe(sessions);
        },
        { timeout: 10_000 },
      );

    const stored = async (
      submission: FormSubmissionEntity,
      payment: PaymentEntity,
    ) => {
      const s = await db
        .getRepository(FormSubmissionEntity)
        .findOneByOrFail({ id: submission.id });
      const p = await db
        .getRepository(PaymentEntity)
        .findOneByOrFail({ id: payment.id });
      return {
        submission: s.status,
        submittedAt: s.submittedAt,
        payment: p.status,
      };
    };
    const STUCK = {
      submission: "pending_payment",
      submittedAt: null,
      payment: "success",
    };
    const REFUNDED = { ...STUCK, payment: "refunded" };
    const FINISHED = {
      submission: "submitted",
      submittedAt: expect.any(Date),
      payment: "success",
    };

    /** Paid, confirmed by EzPay, and left waiting by a failed save. */
    async function stuck(transactionNumber: string) {
      const records = await waiting();
      await savesFail();
      await expect(confirm(records.payment, transactionNumber)).rejects.toThrow(
        "save refused",
      );
      await savesWork();
      expect(await stored(records.submission, records.payment)).toEqual(STUCK);
      return records;
    }

    it("finishes a paid submission whose save failed, and only once", async () => {
      const { submission, payment } = await stuck("TXN-1");

      expect(await reconciliation.runOnce()).toEqual({
        skipped: false,
        processed: 1,
      });

      expect(await stored(submission, payment)).toEqual(FINISHED);
      expect(events).toEqual([
        expect.objectContaining({
          submissionId: submission.id,
          referenceCode: submission.referenceCode,
          values: submission.values,
          payment: { amountReceived: "$50.00", transactionId: "TXN-1" },
        }),
      ]);

      await confirm(payment, "TXN-1");
      await reconciliation.runOnce();
      expect(events).toHaveLength(1);
    });

    it("finishes a paid submission whose form definition could not be read", async () => {
      const { submission, payment } = await waiting({ formId: NO_SUCH_FORM });
      await expect(confirm(payment, "TXN-1")).rejects.toThrow();
      expect(await stored(submission, payment)).toEqual(STUCK);
      expect(events).toHaveLength(0);
      await formIdIs(payment, FORM);

      await reconciliation.runOnce();

      expect(await stored(submission, payment)).toEqual(FINISHED);
      expect(events).toHaveLength(1);
    });

    it("finishes a submission paid for long ago", async () => {
      const { submission, payment } = await stuck("TXN-1");
      await db.query(
        `UPDATE "payments" SET "created_at" = NOW() - INTERVAL '200 days'`,
      );

      await reconciliation.runOnce();

      expect(await stored(submission, payment)).toEqual(FINISHED);
    });

    it("sends one event when a return arrives while the job is finishing", async () => {
      const { submission, payment } = await stuck("TXN-1");
      // Hold the submission until both are waiting for it, so they truly race.
      const holder = db.createQueryRunner();
      await holder.startTransaction();
      await holder.query(
        `SELECT 1 FROM "form_submissions" WHERE "id" = $1 FOR UPDATE`,
        [submission.id],
      );
      const both = Promise.all([
        reconciliation.runOnce(),
        confirm(payment, "TXN-1"),
      ]);
      try {
        await blocked(2);
      } finally {
        await holder.commitTransaction();
        await holder.release();
      }
      await both;

      expect(await stored(submission, payment)).toEqual(FINISHED);
      expect(events).toHaveLength(1);
    });

    it("leaves a submission waiting when its payment is refunded during the run", async () => {
      const { submission, payment } = await stuck("TXN-1");
      // The refund is not committed yet, so the job still lists the payment.
      const refund = db.createQueryRunner();
      await refund.startTransaction();
      await refund.query(
        `UPDATE "payments" SET "status" = 'refunded' WHERE "id" = $1`,
        [payment.id],
      );
      const run = reconciliation.runOnce();
      try {
        await Promise.race([blocked(1), run]);
      } finally {
        await refund.commitTransaction();
        await refund.release();
      }
      await run;

      expect(await stored(submission, payment)).toEqual(REFUNDED);
      expect(events).toHaveLength(0);
    });

    it("keeps a refund when the citizen opens their return link again", async () => {
      const { submission, payment } = await stuck("TXN-1");
      await statusIs(payment, PaymentStatus.REFUNDED);

      await confirm(payment, DECLINED);
      expect(await confirm(payment, "TXN-1")).toMatchObject({
        outcome: "failed",
      });
      await reconciliation.runOnce();

      expect(await stored(submission, payment)).toEqual(REFUNDED);
      expect(events).toHaveLength(0);
    });

    it("accepts a new charge after a refund", async () => {
      const { submission, payment } = await stuck("TXN-1");
      await statusIs(payment, PaymentStatus.REFUNDED);
      const alert = vi.spyOn(app.get(SlackNotifierService), "notify");

      await confirm(payment, "TXN-2");

      expect(await stored(submission, payment)).toEqual(FINISHED);
      expect(events.map((event) => event.payment?.transactionId)).toEqual([
        "TXN-2",
      ]);
      // Paying again after a refund is not a duplicate charge.
      expect(alert).not.toHaveBeenCalled();
    });

    /** TXN-1 was refunded, then TXN-2 paid but was left waiting too. */
    async function paidAgainAfterRefund() {
      const records = await stuck("TXN-1");
      await statusIs(records.payment, PaymentStatus.REFUNDED);
      await savesFail();
      await expect(confirm(records.payment, "TXN-2")).rejects.toThrow(
        "save refused",
      );
      await savesWork();
      return records;
    }

    it("reports the new charge, not the refunded one", async () => {
      const { submission, payment } = await paidAgainAfterRefund();

      await reconciliation.runOnce();

      expect(await stored(submission, payment)).toEqual(FINISHED);
      expect(events.map((event) => event.payment?.transactionId)).toEqual([
        "TXN-2",
      ]);
    });

    it("does not fall back to a refunded charge when the new one is withdrawn", async () => {
      const { submission, payment } = await paidAgainAfterRefund();
      declined.add("TXN-2");

      expect(await paymentShown(payment, "TXN-2")).toBe("failed");
      expect(await paymentShown(payment, "TXN-1")).toBe("failed");
      await reconciliation.runOnce();

      expect(await stored(submission, payment)).toEqual({
        ...STUCK,
        payment: "failed",
      });
      expect(events).toHaveLength(0);
    });

    it.each([DECLINED, WRONG_AMOUNT, UNFINISHED])(
      "finishes with the charge that paid when a later one is %s",
      async (laterCharge) => {
        const { submission, payment } = await stuck("TXN-1");

        expect(await paymentShown(payment, laterCharge)).toBe("success");
        await reconciliation.runOnce();

        expect(await stored(submission, payment)).toEqual(FINISHED);
        expect(events.map((event) => event.payment?.transactionId)).toEqual([
          "TXN-1",
        ]);
      },
    );

    it("does not tell the citizen they paid when a refund lands first", async () => {
      const { submission, payment } = await waiting();
      const finish = confirmations.fireDownstream.bind(confirmations);
      vi.spyOn(confirmations, "fireDownstream").mockImplementationOnce(
        async (...args) => {
          await statusIs(payment, PaymentStatus.REFUNDED);
          return finish(...args);
        },
      );

      expect(await paymentShown(payment, "TXN-1")).toBe("failed");

      expect(await stored(submission, payment)).toEqual(REFUNDED);
      expect(events).toHaveLength(0);
    });

    it("finishes with the new charge when the refund lands during the run", async () => {
      const { payment } = await stuck("TXN-1");
      const finish = confirmations.fireDownstream.bind(confirmations);
      vi.spyOn(confirmations, "fireDownstream").mockImplementationOnce(
        async (...args) => {
          await statusIs(payment, PaymentStatus.REFUNDED);
          await savesFail();
          await expect(confirm(payment, "TXN-2")).rejects.toThrow(
            "save refused",
          );
          await savesWork();
          return finish(...args);
        },
      );

      await reconciliation.runOnce();

      expect(events.map((event) => event.payment?.transactionId)).toEqual([
        "TXN-2",
      ]);
    });

    it("still tells the citizen they paid when they come back twice", async () => {
      const { payment } = await waiting();

      expect(await paymentShown(payment, "TXN-1")).toBe("success");
      expect(await paymentShown(payment, "TXN-1")).toBe("success");
      expect(await paymentShown(payment, DECLINED)).toBe("success");
      expect(events).toHaveLength(1);
    });

    it("does not count a charge for the wrong amount", async () => {
      const { submission, payment } = await waiting();

      expect(await paymentShown(payment, WRONG_AMOUNT)).toBe("failed");
      expect(await paymentShown(payment, UNFINISHED)).toBeNull();
      await reconciliation.runOnce();

      expect(await stored(submission, payment)).toEqual({
        ...STUCK,
        payment: "mismatched",
      });
      expect(events).toHaveLength(0);
    });

    it("fails a payment when EzPay withdraws its only charge", async () => {
      const { submission, payment } = await stuck("TXN-1");
      declined.add("TXN-1");

      await confirm(payment, "TXN-1");
      await reconciliation.runOnce();

      expect(await stored(submission, payment)).toEqual({
        ...STUCK,
        payment: "failed",
      });
      expect(events).toHaveLength(0);
    });

    it("reports the first of two charges on one payment", async () => {
      const { payment } = await stuck("TXN-1");
      await savesFail();
      await expect(confirm(payment, "TXN-2")).rejects.toThrow("save refused");
      await savesWork();

      await reconciliation.runOnce();

      expect(events.map((event) => event.payment?.transactionId)).toEqual([
        "TXN-1",
      ]);
    });

    it("carries on past a submission it cannot finish", async () => {
      const bad = await stuck("TXN-1");
      await formIdIs(bad.payment, NO_SUCH_FORM);
      const good = await stuck("TXN-2");

      expect(await reconciliation.runOnce()).toEqual({
        skipped: false,
        processed: 1,
      });

      expect(await stored(bad.submission, bad.payment)).toEqual(STUCK);
      expect(await stored(good.submission, good.payment)).toEqual(FINISHED);
      expect(events.map((event) => event.submissionId)).toEqual([
        good.submission.id,
      ]);
    });

    it.each(
      Object.values(PaymentStatus).filter((s) => s !== PaymentStatus.SUCCESS),
    )("leaves a submission waiting when its payment is %s", async (status) => {
      const { submission, payment } = await waiting({ status });

      await reconciliation.runOnce();

      expect(await stored(submission, payment)).toEqual({
        submission: "pending_payment",
        submittedAt: null,
        payment: status,
      });
      expect(events).toHaveLength(0);
    });
  },
);
