import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { OnEvent } from "@nestjs/event-emitter";
import type { ServiceContract } from "@govtech-bb/form-types";
import { FormDefinitionsService } from "../forms/form-definitions/form-definitions.service";
import { FormSubmissionRepository } from "../forms/submissions/form-submission.repository";
import { NotificationLogRepository } from "../forms/submissions/notification-log.repository";
import { readPath } from "../forms/submissions/processors/webhook-mapping";
import { resolveLandingUrl } from "@govtech-bb/form-conditions";
import { sanitizeForLog } from "@/common/log-sanitize";
import { NotificationOutcome } from "@/database/entities/notification-log.entity";
import { EmailTemplateService } from "./email-template.service";
import { SesMailer } from "./ses-mailer";
import type {
  PaymentLapsedEvent,
  SubmissionValues,
} from "../forms/submissions/submissions.types";
import { SUBMISSION_ID_TAG } from "../forms/submissions/sqs/ses-event.types";

const PAYMENT_LAPSED_TEMPLATE = "payment-lapsed";

/** notification_log.recipient_kind for this email: the citizen's
 *  application-lapsed notice, distinct from `payment` (the pay-link email). */
export const PAYMENT_LAPSED_RECIPIENT_KIND = "payment-lapsed";

/**
 * Sends the "your application was not submitted" email when
 * `AbandonedPaymentCleanupService` cancels an unpaid payment after the 72h TTL
 * (the `payment.lapsed` event). The citizen had been told payment was required
 * and then heard nothing; this closes the loop (#3776).
 *
 * The cron event carries only `submissionId` + `formId`, so this listener
 * re-reads the submission (for its `referenceCode` and `values`) and the
 * published contract (for the title and the payment processor's
 * `customerEmailPath`), resolving the recipient from exactly the same source the
 * original payment-required email used.
 *
 * Smoke submissions never reach here: `smokeAllowedProcessors` keeps only
 * test-programme webhooks, so the payment processor never runs for a smoke
 * submission, no payment row is created, and the cleanup job cancels nothing —
 * so the "not for smoke" criterion holds by construction, with no guard needed.
 *
 * Delivery is best-effort, like the payment-required email: a failed send is
 * recorded and logged, never rethrown, so it can't disrupt the cleanup cron.
 * Each attempt is recorded to notification_log (kind `payment-lapsed`) carrying
 * the `submissionId` EmailTag, so the SesEventConsumer reconciles delivery and
 * bounces onto it like any submission email.
 */
@Injectable()
export class PaymentLapsedListener {
  private readonly logger = new Logger(PaymentLapsedListener.name);

  constructor(
    private readonly formDefs: FormDefinitionsService,
    private readonly submissions: FormSubmissionRepository,
    private readonly templateService: EmailTemplateService,
    private readonly mailer: SesMailer,
    private readonly notificationLog: NotificationLogRepository,
    private readonly config: ConfigService,
  ) {}

  @OnEvent("payment.lapsed", { async: true })
  async handlePaymentLapsed(event: PaymentLapsedEvent): Promise<void> {
    try {
      const submission = await this.submissions.findOne({
        where: { id: event.submissionId },
      });
      if (!submission) {
        this.logger.warn(
          `[payment-lapsed] Submission ${sanitizeForLog(event.submissionId)} not found — email not sent`,
        );
        return;
      }
      const referenceCode = submission.referenceCode;

      // Bypass visibility (#2125): the submission already exists, so resolve the
      // published contract regardless of the form's current visibility.
      const contract = await this.formDefs.findByFormId({
        formId: event.formId,
        // Without this the contract comes back with `processors` stripped, so
        // `paymentEmailPath` is always undefined and every lapse records
        // no_recipient — the email would never send.
        includeProcessors: true,
        bypassVisibility: true,
      });
      const formTitle = contract.title;

      const emailPath = paymentEmailPath(contract);
      const customerEmail = emailPath
        ? readPath(submission.values as SubmissionValues, emailPath)
        : null;
      if (!customerEmail) {
        // No email to send to (path missing, or a form with no payment config):
        // record the gap for observability, but there is nothing to deliver.
        await this.record(
          event,
          referenceCode,
          null,
          NotificationOutcome.NO_RECIPIENT,
          {},
        );
        this.logger.warn(
          `[payment-lapsed] No recipient resolved for submission ${sanitizeForLog(event.submissionId)} — email not sent`,
        );
        return;
      }

      const html = this.templateService.render(PAYMENT_LAPSED_TEMPLATE, {
        formTitle,
        referenceCode,
        // Public landing origin so "start a new application" is an absolute
        // link, normalised and degrading to the prod origin when unset (shared
        // with recipe {landingUrl} resolution) so the link is never missing.
        landingUrl: resolveLandingUrl(
          this.config.get<string>("app.landingUrl"),
        ),
        coatOfArmsUrl: this.mailer.coatOfArmsUrl,
        year: String(new Date().getFullYear()),
      });
      if (html === null) {
        this.logger.warn(
          `[payment-lapsed] Template render returned null for submission ${sanitizeForLog(event.submissionId)} — email not sent`,
        );
        return;
      }

      let messageId: string | undefined;
      try {
        messageId = await this.mailer.sendSimple({
          to: customerEmail,
          subject: `Your ${formTitle} application was not submitted`,
          html,
          tags: [{ Name: SUBMISSION_ID_TAG, Value: event.submissionId }],
        });
      } catch (err) {
        await this.record(
          event,
          referenceCode,
          customerEmail,
          NotificationOutcome.FAILED,
          { error: err instanceof Error ? err.message : String(err) },
        );
        throw err;
      }

      await this.record(
        event,
        referenceCode,
        customerEmail,
        NotificationOutcome.SENT,
        { providerMessageId: messageId ?? null },
      );

      this.logger.log(
        `[payment-lapsed] Sent for submission ${sanitizeForLog(event.submissionId)}`,
      );
    } catch (err) {
      // Best-effort: never let a failed notice disrupt the cleanup cron.
      this.logger.error(
        `[payment-lapsed] Failed to send for submission ${sanitizeForLog(event.submissionId)}`,
        err,
      );
    }
  }

  /** Best-effort: NotificationLogRepository.record never throws. */
  private record(
    event: PaymentLapsedEvent,
    referenceCode: string | null,
    recipient: string | null,
    outcome: NotificationOutcome,
    fields: { error?: string; providerMessageId?: string | null },
  ): Promise<void> {
    return this.notificationLog.record({
      submissionId: event.submissionId,
      formId: event.formId,
      referenceCode,
      recipientKind: PAYMENT_LAPSED_RECIPIENT_KIND,
      recipient,
      outcome,
      error: fields.error ?? null,
      providerMessageId: fields.providerMessageId ?? null,
    });
  }
}

/** The payment processor's `customerEmailPath` from the contract, if any —
 *  the "stepId.fieldId" path the citizen's email was read from at pay time. */
function paymentEmailPath(contract: ServiceContract): string | undefined {
  const payment = contract.processors?.find((p) => p.type === "payment");
  const path = (payment?.config as { customerEmailPath?: string } | undefined)
    ?.customerEmailPath;
  return typeof path === "string" ? path : undefined;
}
