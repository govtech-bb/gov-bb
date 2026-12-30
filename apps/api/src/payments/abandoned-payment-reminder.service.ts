import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Between, DataSource, In } from "typeorm";
import {
  PaymentEntity,
  PaymentStatus,
} from "../database/entities/payment.entity";
import type { PaymentReminderEvent } from "../forms/submissions/submissions.types";

const DEFAULT_REMINDER_AFTER_HOURS = 24;
const DEFAULT_CANCEL_AFTER_HOURS = 72;

/** Advisory-lock key for the reminder scan — distinct from the reconciliation
 *  lock (91337) so the two cron jobs never block each other. */
export const REMINDER_LOCK_KEY = 91338;

/**
 * Reminds a citizen whose payment is still unpaid ~24h after the first
 * "payment required" email, before the 72h cleanup cancels it (#3776, Slice B).
 *
 * Finds payments still PENDING/INITIATED whose createdAt is in the
 * [now-72h, now-24h] window and emits `payment.reminder` for each; the
 * PaymentReminderListener re-checks status, dedupes via notification_log, and
 * sends. The scan takes a Postgres advisory lock (like the reconciliation job)
 * and holds it until every reminder has been recorded (emitAsync + the
 * listener's `promisify: true`), so a second instance can't acquire the lock and
 * re-send before the first has written its notification_log rows — the reminder
 * is sent once.
 */
@Injectable()
export class AbandonedPaymentReminderService {
  private readonly logger = new Logger(AbandonedPaymentReminderService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly events: EventEmitter2,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async scheduled(): Promise<void> {
    try {
      await this.runOnce({});
    } catch (err) {
      this.logger.error("Abandoned payment reminder failed", err);
    }
  }

  async runOnce({
    reminderAfterHours = DEFAULT_REMINDER_AFTER_HOURS,
    cancelAfterHours = DEFAULT_CANCEL_AFTER_HOURS,
  }: {
    reminderAfterHours?: number;
    cancelAfterHours?: number;
  }): Promise<{ skipped: boolean; reminded: number }> {
    // Advisory locks are session-scoped; dataSource.query() borrows a pooled
    // connection per call, so pin one QueryRunner for the whole run (same as
    // PaymentReconciliationService).
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    try {
      const [{ pg_try_advisory_lock: locked }] = await runner.query(
        `SELECT pg_try_advisory_lock($1)`,
        [REMINDER_LOCK_KEY],
      );
      if (!locked) {
        return { skipped: true, reminded: 0 };
      }
      try {
        const now = Date.now();
        // createdAt between "older than 24h" and "younger than 72h": due for a
        // reminder but not yet cancelled by the cleanup job.
        const newest = new Date(now - reminderAfterHours * 60 * 60 * 1000);
        const oldest = new Date(now - cancelAfterHours * 60 * 60 * 1000);

        const due = await this.dataSource.getRepository(PaymentEntity).find({
          where: {
            status: In([PaymentStatus.PENDING, PaymentStatus.INITIATED]),
            createdAt: Between(oldest, newest),
          },
        });

        // Send serially and AWAIT each handler (emitAsync, paired with the
        // listener's `promisify: true`) so the advisory lock below is held until
        // every reminder has been recorded. Fire-and-forget `emit` would release
        // the lock first, letting a second task acquire it and re-send before the
        // first task's listener wrote its notification_log row — breaking "sent
        // once". Serial dispatch also caps how many sends run at once.
        for (const p of due) {
          const event: PaymentReminderEvent = {
            submissionId: p.submissionId,
            formId: p.formId,
          };
          await this.events.emitAsync("payment.reminder", event);
        }

        if (due.length > 0) {
          this.logger.log(
            `Emitted ${due.length} payment reminder(s) for unpaid payments past ${reminderAfterHours}h`,
          );
        }
        return { skipped: false, reminded: due.length };
      } finally {
        await runner.query(`SELECT pg_advisory_unlock($1)`, [
          REMINDER_LOCK_KEY,
        ]);
      }
    } finally {
      await runner.release();
    }
  }
}
