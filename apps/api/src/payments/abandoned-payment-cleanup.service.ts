import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { DataSource, In, LessThan } from "typeorm";
import {
  PaymentEntity,
  PaymentStatus,
} from "../database/entities/payment.entity";
import type { PaymentLapsedEvent } from "../forms/submissions/submissions.types";

const DEFAULT_TTL_HOURS = 72;

/** Advisory-lock key for the cleanup scan — distinct from reconciliation
 *  (91337) and the reminder scan (91338) so the crons never block each other. */
const CLEANUP_LOCK_KEY = 91339;

@Injectable()
export class AbandonedPaymentCleanupService {
  private readonly logger = new Logger(AbandonedPaymentCleanupService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly events: EventEmitter2,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_2AM)
  async scheduled(): Promise<void> {
    try {
      await this.runOnce({ ttlHours: DEFAULT_TTL_HOURS });
    } catch (err) {
      this.logger.error("Abandoned payment cleanup failed", err);
    }
  }

  async runOnce({
    ttlHours,
  }: {
    ttlHours: number;
  }): Promise<{ skipped: boolean; cancelled: number }> {
    // Advisory lock so only one API task runs the scan. Without it, two tasks
    // both find the same stale payments and both emit `payment.lapsed`, sending
    // the lapse email twice (#3776 "sent once"). Cancellation flips the status
    // synchronously below, so once one task has run, a second task's scan finds
    // nothing. The lock is session-scoped, so pin one QueryRunner for the run,
    // as PaymentReconciliationService does.
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    try {
      const [{ pg_try_advisory_lock: locked }] = await runner.query(
        `SELECT pg_try_advisory_lock($1)`,
        [CLEANUP_LOCK_KEY],
      );
      if (!locked) return { skipped: true, cancelled: 0 };
      try {
        const cutoff = new Date(Date.now() - ttlHours * 60 * 60 * 1000);
        const repo = this.dataSource.getRepository(PaymentEntity);

        const stale = await repo.find({
          where: {
            status: In([PaymentStatus.PENDING, PaymentStatus.INITIATED]),
            createdAt: LessThan(cutoff),
          },
        });
        if (stale.length === 0) return { skipped: false, cancelled: 0 };

        for (const p of stale) p.status = PaymentStatus.CANCELLED;
        await repo.save(stale);

        // Tell each citizen their application lapsed (#3776). Emitted only after
        // the cancellation is persisted, so the email never claims a lapse that
        // didn't stick. One event per cancelled payment, and the scan runs under
        // the advisory lock above, so the lapse email is sent once. Delivery is
        // handled asynchronously by PaymentLapsedListener — a slow or failed
        // send must not disrupt the cleanup, and emit() does not throw.
        for (const p of stale) {
          const event: PaymentLapsedEvent = {
            submissionId: p.submissionId,
            formId: p.formId,
          };
          this.events.emit("payment.lapsed", event);
        }

        this.logger.log(
          `Cancelled ${stale.length} abandoned payment(s) older than ${ttlHours}h`,
        );
        return { skipped: false, cancelled: stale.length };
      } finally {
        await runner.query(`SELECT pg_advisory_unlock($1)`, [CLEANUP_LOCK_KEY]);
      }
    } finally {
      await runner.release();
    }
  }
}
