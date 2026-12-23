/**
 * notification-log.integration.spec.ts (#4433)
 *
 * Runs `hasSuccessfulSend`, the query that decides whether a redelivered email
 * is sent again, against a REAL Postgres. The email processor's unit spec stubs
 * it, so only this can show the query keys on (submission_id, processor_index)
 * and counts only SENT / DEFAULTED as sent.
 *
 * DB-gated: it skips unless DB_HOST is set, so the normal `nx affected -t test`
 * run (no DB_HOST) skips it; CI runs it in a dedicated step against the Postgres
 * service (see .github/workflows/ci.yml). Locally:
 *   DB_HOST=localhost DB_PORT=5432 DB_USERNAME=postgres DB_PASSWORD=postgres \
 *   DB_NAME=postgres pnpm --filter @govtech-bb/api exec vitest run \
 *   src/forms/submissions/notification-log.integration.spec.ts --coverage.enabled=false
 *
 * It works in an isolated test database it creates and drops, so a developer's
 * own `notification_log` is never touched.
 */
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import {
  AddProcessorIndexToNotificationLog1796659200000,
  CreateNotificationLog1783458705143,
} from "@govtech-bb/database";
import {
  NotificationLogEntity,
  NotificationOutcome,
} from "@/database/entities/notification-log.entity";
import { NotificationLogRepository } from "./notification-log.repository";

const HAS_DB = !!process.env.DB_HOST;

const SERVER = {
  type: "postgres" as const,
  host: process.env.DB_HOST,
  port: parseInt(process.env.DB_PORT ?? "5432", 10),
  username: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
};
// Unique per run, so this suite never drops a database another run created.
const TEST_DB = `notification_log_itest_${randomUUID().replaceAll("-", "").slice(0, 16)}`;

const SUBMISSION = "sub-itest-001";

(HAS_DB ? describe : describe.skip)(
  "NotificationLogRepository.hasSuccessfulSend (integration, real Postgres #4433)",
  () => {
    let admin: DataSource;
    let db: DataSource;
    let repo: NotificationLogRepository;
    // Set only once CREATE DATABASE succeeds, so teardown drops nothing it
    // didn't create.
    let created = false;

    beforeAll(async () => {
      admin = new DataSource({
        ...SERVER,
        database: process.env.DB_NAME ?? "postgres",
        entities: [],
        synchronize: false,
      });
      await admin.initialize();
      await admin.query(`CREATE DATABASE "${TEST_DB}"`);
      created = true;

      db = new DataSource({
        ...SERVER,
        database: TEST_DB,
        entities: [NotificationLogEntity],
        synchronize: false,
      });
      await db.initialize();
      // The REAL migrations, so the test runs on the shipped table and column.
      await db.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
      const qr = db.createQueryRunner();
      try {
        await new CreateNotificationLog1783458705143().up(qr);
        await new AddProcessorIndexToNotificationLog1796659200000().up(qr);
      } finally {
        await qr.release();
      }
      repo = new NotificationLogRepository(db);
    }, 60_000);

    afterAll(async () => {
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
      await db.query(`TRUNCATE "notification_log"`);
    });

    const attempt = (
      processorIndex: number | null,
      outcome: NotificationOutcome,
      submissionId = SUBMISSION,
    ) =>
      repo.record({
        submissionId,
        formId: "test-form",
        recipientKind: "literal",
        recipient: "applicant@example.com",
        outcome,
        processorIndex,
      });

    it("is true only for the entry that recorded SENT or DEFAULTED", async () => {
      // One submission, one entry per outcome: the applicant confirmation at 0
      // sent, the MDA notification at 1 failed, and so on.
      await attempt(0, NotificationOutcome.SENT);
      await attempt(1, NotificationOutcome.FAILED);
      await attempt(2, NotificationOutcome.NO_RECIPIENT);
      await attempt(3, NotificationOutcome.DEFAULTED);

      expect(await repo.hasSuccessfulSend(SUBMISSION, 0)).toBe(true);
      expect(await repo.hasSuccessfulSend(SUBMISSION, 3)).toBe(true);
      // A failed or unaddressed send must still retry.
      expect(await repo.hasSuccessfulSend(SUBMISSION, 1)).toBe(false);
      expect(await repo.hasSuccessfulSend(SUBMISSION, 2)).toBe(false);
      // An entry with no attempt yet.
      expect(await repo.hasSuccessfulSend(SUBMISSION, 4)).toBe(false);
    });

    it("does not let one submission's send stand for another's", async () => {
      await attempt(0, NotificationOutcome.SENT, "sub-itest-other");

      expect(await repo.hasSuccessfulSend(SUBMISSION, 0)).toBe(false);
    });

    it("finds a send once it is recorded, after an earlier failure of the same entry", async () => {
      // The retry of a FAILED send succeeds; the redelivery after it must not
      // send a third time.
      await attempt(1, NotificationOutcome.FAILED);
      expect(await repo.hasSuccessfulSend(SUBMISSION, 1)).toBe(false);

      await attempt(1, NotificationOutcome.SENT);
      expect(await repo.hasSuccessfulSend(SUBMISSION, 1)).toBe(true);
    });

    // Rows written before the column existed have no index. They match no
    // entry: a message in flight across the deploy may send once more, which
    // is accepted (#4463 review).
    it("does not match a row written before the column existed", async () => {
      await attempt(null, NotificationOutcome.SENT);

      expect(await repo.hasSuccessfulSend(SUBMISSION, 0)).toBe(false);
    });
  },
);
