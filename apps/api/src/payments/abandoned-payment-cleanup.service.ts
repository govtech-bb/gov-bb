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
  }): Promise<{ cancelled: number }> {
    const cutoff = new Date(Date.now() - ttlHours * 60 * 60 * 1000);
    const repo = this.dataSource.getRepository(PaymentEntity);

    const stale = await repo.find({
      where: {
        status: In([PaymentStatus.PENDING, PaymentStatus.INITIATED]),
        createdAt: LessThan(cutoff),
      },
    });
    if (stale.length === 0) return { cancelled: 0 };

    for (const p of stale) p.status = PaymentStatus.CANCELLED;
    await repo.save(stale);

    // Tell each citizen their application lapsed (#3776). Emitted only after the
    // cancellation is persisted, so the email never claims a lapse that didn't
    // stick. One event per cancelled payment, and a payment is cancelled exactly
    // once (the query above excludes CANCELLED), so the lapse email is sent once.
    // Delivery is handled asynchronously by PaymentLapsedListener — a slow or
    // failed send must not disrupt the cleanup, and emit() does not throw.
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
    return { cancelled: stale.length };
  }
}
