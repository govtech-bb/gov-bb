import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { OnEvent } from "@nestjs/event-emitter";
import { DataSource } from "typeorm";
import {
  PaymentEntity,
  PaymentStatus,
} from "../database/entities/payment.entity";
import { FormDefinitionsService } from "../forms/form-definitions/form-definitions.service";
import { FormSubmissionRepository } from "../forms/submissions/form-submission.repository";
import { NotificationLogRepository } from "../forms/submissions/notification-log.repository";
import { NotificationOutcome } from "@/database/entities/notification-log.entity";
import { resolvePaymentCitizenEmail } from "./payment-citizen-email";
import { resolveLandingUrl } from "@govtech-bb/form-conditions";
import { sanitizeForLog } from "@/common/log-sanitize";
import { EmailTemplateService } from "./email-template.service";
import { SesMailer } from "./ses-mailer";
import type {
  PaymentReminderEvent,
  SubmissionValues,
} from "../forms/submissions/submissions.types";
import { SUBMISSION_ID_TAG } from "../forms/submissions/sqs/ses-event.types";

const PAYMENT_REMINDER_TEMPLATE = "payment-reminder";

/** notification_log.recipient_kind for this email: the ~24h reminder to pay,
 *  distinct from `payment` (the first pay-link email) and `payment-lapsed`. */
export const PAYMENT_REMINDER_RECIPIENT_KIND = "payment-reminder";

/**
 * Sends the "you still need to pay" reminder ~24h after the first payment-required
 * email, while the payment is still unpaid (#3776, Slice B). Driven by the
 * `payment.reminder` event from `AbandonedPaymentReminderService`.
 *
 * The scan emits for every still-due payment each hour, so this listener owns
 * once-only delivery: it re-reads the payment (skipping if the citizen has since
 * paid or it was cancelled — satisfying "only while pending/initiated"), dedupes
 * against notification_log (so a still-unpaid payment isn't reminded twice on the
 * next scan), then resolves the recipient and reference the same way the pay-link
 * email did and sends the still-valid pay link.
 *
 * Smoke submissions never reach here (they create no payment), so the "not for
 * smoke" criterion holds by construction. Delivery is best-effort: a failed send
 * is recorded and logged, never rethrown.
 */
@Injectable()
export class PaymentReminderListener {
  private readonly logger = new Logger(PaymentReminderListener.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly formDefs: FormDefinitionsService,
    private readonly submissions: FormSubmissionRepository,
    private readonly templateService: EmailTemplateService,
    private readonly mailer: SesMailer,
    private readonly notificationLog: NotificationLogRepository,
    private readonly config: ConfigService,
  ) {}

  // promisify: true so the scan's `emitAsync` awaits this handler and holds its
  // advisory lock until the reminder is recorded (once-only across API tasks).
  @OnEvent("payment.reminder", { async: true, promisify: true })
  async handlePaymentReminder(event: PaymentReminderEvent): Promise<void> {
    try {
      const payment = await this.dataSource
        .getRepository(PaymentEntity)
        .findOne({ where: { submissionId: event.submissionId } });
      if (!payment) {
        this.logger.warn(
          `[payment-reminder] No payment for submission ${sanitizeForLog(event.submissionId)} — skipping`,
        );
        return;
      }

      // Only while still unpaid: the citizen may have paid (or it was cancelled)
      // between the scan and now.
      if (
        payment.status !== PaymentStatus.PENDING &&
        payment.status !== PaymentStatus.INITIATED
      ) {
        return;
      }

      // Sent once: skip if a reminder is already recorded for this submission.
      if (
        await this.notificationLog.hasSentOfKind(
          event.submissionId,
          PAYMENT_REMINDER_RECIPIENT_KIND,
        )
      ) {
        return;
      }

      // No pay link to point them at — can't send a useful reminder.
      if (!payment.providerUrl) {
        this.logger.warn(
          `[payment-reminder] Payment for submission ${sanitizeForLog(event.submissionId)} has no pay URL — skipping`,
        );
        return;
      }

      const submission = await this.submissions.findOne({
        where: { id: event.submissionId },
      });
      if (!submission) {
        this.logger.warn(
          `[payment-reminder] Submission ${sanitizeForLog(event.submissionId)} not found — skipping`,
        );
        return;
      }
      const referenceCode = submission.referenceCode;

      // Bypass visibility (#2125): the submission already exists.
      const contract = await this.formDefs.findByFormId({
        formId: event.formId,
        // Without this `processors` is stripped, so resolvePaymentCitizenEmail
        // always returns null and every reminder records no_recipient (never
        // sends). Same trap the lapse listener hit.
        includeProcessors: true,
        bypassVisibility: true,
      });
      const formTitle = contract.title;

      const customerEmail = resolvePaymentCitizenEmail(
        contract,
        submission.values as SubmissionValues,
      );
      if (!customerEmail) {
        await this.record(
          event,
          referenceCode,
          null,
          NotificationOutcome.NO_RECIPIENT,
          {},
        );
        this.logger.warn(
          `[payment-reminder] No recipient resolved for submission ${sanitizeForLog(event.submissionId)} — email not sent`,
        );
        return;
      }

      const html = this.templateService.render(PAYMENT_REMINDER_TEMPLATE, {
        formTitle,
        referenceCode,
        amountDue: `$${Number(payment.expectedAmount).toFixed(2)}`,
        description: payment.description,
        paymentUrl: payment.providerUrl,
        // Public landing origin, normalised and degrading to the prod origin
        // when unset (shared with recipe {landingUrl} resolution) so the link is
        // never missing.
        landingUrl: resolveLandingUrl(
          this.config.get<string>("app.landingUrl"),
        ),
        coatOfArmsUrl: this.mailer.coatOfArmsUrl,
        year: String(new Date().getFullYear()),
      });
      if (html === null) {
        this.logger.warn(
          `[payment-reminder] Template render returned null for submission ${sanitizeForLog(event.submissionId)} — email not sent`,
        );
        return;
      }

      // Reserve the row BEFORE sending, with a throwing insert, so a lost write
      // can't make this reminder repeat on every hourly scan. If the reserve
      // fails, don't send — the citizen misses one reminder rather than getting
      // many (#3776 review). The scan's advisory lock already serialises this.
      let rowId: string;
      try {
        rowId = await this.notificationLog.reserveSend({
          submissionId: event.submissionId,
          formId: event.formId,
          referenceCode,
          recipientKind: PAYMENT_REMINDER_RECIPIENT_KIND,
          recipient: customerEmail,
          outcome: NotificationOutcome.SENT,
        });
      } catch (err) {
        this.logger.error(
          `[payment-reminder] Could not reserve the send row for submission ${sanitizeForLog(event.submissionId)} — not sending`,
          err,
        );
        return;
      }

      let messageId: string | undefined;
      try {
        messageId = await this.mailer.sendSimple({
          to: customerEmail,
          subject: `Reminder: complete your payment for ${formTitle}`,
          html,
          tags: [{ Name: SUBMISSION_ID_TAG, Value: event.submissionId }],
        });
      } catch (err) {
        // Log the SES cause FIRST, so it survives even if markSendFailed below
        // also throws and would otherwise replace it in the outer catch.
        this.logger.error(
          `[payment-reminder] Send failed for submission ${sanitizeForLog(event.submissionId)}`,
          err,
        );
        // Flip the reserved row to FAILED so the next scan retries it.
        await this.notificationLog.markSendFailed(
          rowId,
          err instanceof Error ? err.message : String(err),
        );
        return;
      }

      // The email has gone out. Attaching the SES id is best-effort: a failure
      // here must NOT read as "failed to send" (it didn't) nor flip the row to
      // FAILED (that would wrongly re-send on the next scan).
      try {
        await this.notificationLog.setProviderMessageId(
          rowId,
          messageId ?? null,
        );
      } catch (err) {
        this.logger.warn(
          `[payment-reminder] Sent for submission ${sanitizeForLog(event.submissionId)} but could not attach the SES message id`,
          err,
        );
      }

      this.logger.log(
        `[payment-reminder] Sent for submission ${sanitizeForLog(event.submissionId)}`,
      );
    } catch (err) {
      // Best-effort: never let a failed reminder disrupt the scan.
      this.logger.error(
        `[payment-reminder] Failed to send for submission ${sanitizeForLog(event.submissionId)}`,
        err,
      );
    }
  }

  /** Best-effort: NotificationLogRepository.record never throws. */
  private record(
    event: PaymentReminderEvent,
    referenceCode: string | null,
    recipient: string | null,
    outcome: NotificationOutcome,
    fields: { error?: string; providerMessageId?: string | null },
  ): Promise<void> {
    return this.notificationLog.record({
      submissionId: event.submissionId,
      formId: event.formId,
      referenceCode,
      recipientKind: PAYMENT_REMINDER_RECIPIENT_KIND,
      recipient,
      outcome,
      error: fields.error ?? null,
      providerMessageId: fields.providerMessageId ?? null,
    });
  }
}
