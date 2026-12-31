import { Injectable, Logger } from "@nestjs/common";
import { isUUID } from "class-validator";
import { DataSource, Not, Repository } from "typeorm";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { PaymentRepository } from "./payment.repository";
import { SlackNotifierService } from "@/notifications/slack-notifier.service";
import { EzpayClient } from "../forms/submissions/processors/payment/ezpay/ezpay.client";
import { DepartmentKeyResolver } from "../forms/submissions/processors/payment/ezpay/department-keys";
import {
  PaymentTransactionEntity,
  PaymentTransactionStatus,
} from "../database/entities/payment-transaction.entity";
import {
  PaymentEntity,
  PaymentStatus,
} from "../database/entities/payment.entity";
import {
  FormSubmissionEntity,
  FormSubmissionStatus,
} from "../database/entities/form-submission.entity";
import { FormDefinitionsService } from "../forms/form-definitions/form-definitions.service";
import type { SubmissionCreatedEvent } from "../forms/submissions/submissions.types";
import type { VerifyPaymentResult } from "../forms/submissions/processors/payment/ezpay/ezpay.types";

export interface EzpayCallbackBody {
  _reference: string;
  _status: "Success" | "Failed" | "Initiated";
  _transaction_number: string;
  _amount: string;
  _processor?: string;
  _datesettled?: string;
  _ezpay_account?: string;
  _pcode?: string;
}

/**
 * Result of verifying a payment, shared by the server-to-server webhook and the
 * browser return redirect.
 * - `success`   — verified Success with a matching amount; submission finalised.
 * - `failed`    — verified Failed, or a Success whose amount didn't match.
 * - `pending`   — not yet terminal (e.g. Initiated, or no transaction found).
 * - `not_found` — no local payment matched the reference.
 */
export type PaymentConfirmationOutcome =
  | "success"
  | "failed"
  | "pending"
  | "not_found";

export interface PaymentReturnResult {
  outcome: PaymentConfirmationOutcome;
  /** The form the payment belongs to, for building the confirmation redirect. */
  formId?: string;
}

@Injectable()
export class PaymentWebhookService {
  private readonly logger = new Logger(PaymentWebhookService.name);

  constructor(
    private readonly ezpay: EzpayClient,
    private readonly paymentRepo: PaymentRepository,
    private readonly deptKeys: DepartmentKeyResolver,
    private readonly dataSource: DataSource,
    private readonly events: EventEmitter2,
    private readonly formDefs: FormDefinitionsService,
    private readonly slack: SlackNotifierService,
  ) {}

  /**
   * Server-to-server EzPay webhook (push). Always returns `{ acknowledged }`
   * regardless of outcome so EzPay doesn't enter a retry storm.
   */
  async handleEzpayCallback(
    body: EzpayCallbackBody,
  ): Promise<{ acknowledged: boolean }> {
    await this.confirmPayment(body._reference, body._transaction_number);
    return { acknowledged: true };
  }

  /**
   * Confirm a payment from EzPay's post-payment **return redirect** (the
   * citizen's browser, carrying `rid`/`tx`). Shares the same verify-and-finalise
   * core as the webhook, so a return redirect alone is enough to confirm a
   * payment, fire downstream processors and send emails — even when the webhook
   * URL isn't configured on the merchant. Idempotent: if the webhook already
   * finalised the submission, `fireDownstream` is a no-op. Returns the outcome
   * and the `formId` so the caller can build the confirmation redirect.
   */
  async confirmReturn(args: {
    reference: string;
    transactionNumber?: string;
  }): Promise<PaymentReturnResult> {
    const { payment, outcome } = await this.confirmPayment(
      args.reference,
      args.transactionNumber,
    );
    return { outcome, formId: payment?.formId };
  }

  /**
   * Verify a payment with EzPay and apply the resulting status transition +
   * downstream emit. The single source of truth for "did this payment succeed",
   * reused by both the webhook and the return redirect. Authoritative data comes
   * from `verifyPayment` (EzPay `check_api`), not the caller-supplied status, so
   * the two entry points can't disagree.
   */
  private async confirmPayment(
    reference: string,
    transactionNumber: string | undefined,
  ): Promise<{
    payment: PaymentEntity | null;
    outcome: PaymentConfirmationOutcome;
  }> {
    // The reference comes straight from the request, whatever its type says, and
    // every payment reference is a UUID. Refuse anything else before the lookup.
    if (!isUUID(reference)) {
      this.logger.warn("Payment confirmation without a valid reference");
      return { payment: null, outcome: "not_found" };
    }

    const payment = await this.paymentRepo.findByReference(reference);
    if (!payment) {
      this.logger.warn(`Payment not found for reference ${reference}`);
      return { payment: null, outcome: "not_found" };
    }

    if (await this.isSettled(payment, transactionNumber)) {
      return { payment, outcome: "success" };
    }

    const apiKey = this.deptKeys.get(payment.department);
    const verified = await this.ezpay.verifyPayment(
      { transactionNumber, reference },
      apiKey,
    );

    // Webhook and browser return can both pass isSettled before either writes.
    // Serialize on the payment, since a new transaction has no row to lock yet.
    const { current, outcome, duplicate } = await this.dataSource.transaction(
      async (manager) => {
        const payments = manager.getRepository(PaymentEntity);
        const current = await payments.findOneOrFail({
          where: { id: payment.id },
          lock: { mode: "pessimistic_write" },
        });
        const transactions = manager.getRepository(PaymentTransactionEntity);
        const before = current.status;
        const outcome = this.applyStatus(current, verified);
        const keep = await this.keepsStatus(
          transactions,
          current,
          before,
          verified,
          outcome,
        );
        const duplicate = await this.upsertTransaction(
          transactions,
          current,
          verified,
          outcome,
        );
        if (keep) {
          current.status = before;
          return { current, outcome: "failed" as const, duplicate };
        }
        if (outcome !== "pending") await payments.save(current);
        return { current, outcome, duplicate };
      },
    );

    if (duplicate) await this.alertDuplicateCharge(current.id);
    if (outcome === "success") {
      await this.fireDownstream(current.id, verified.transactionNumber);
    }
    return { payment: current, outcome };
  }

  private async alertDuplicateCharge(paymentId: string): Promise<void> {
    const message = `Duplicate EZ Pay charge for payment ${paymentId}`;
    this.logger.warn(message);
    try {
      await this.slack.notify(message);
    } catch {
      this.logger.warn(`Slack alert failed for payment ${paymentId}`);
    }
  }

  private applyStatus(
    payment: PaymentEntity,
    verified: VerifyPaymentResult,
  ): PaymentConfirmationOutcome {
    if (verified.status === "Failed") {
      payment.status = PaymentStatus.FAILED;
      return "failed";
    }
    if (verified.status !== "Success") return "pending";

    if (!this.amountsMatch(verified.amount, payment.expectedAmount)) {
      this.logger.error(
        `Amount mismatch on payment ${payment.id}: expected=${payment.expectedAmount} got=${verified.amount}`,
      );
      payment.status = PaymentStatus.MISMATCHED;
      return "failed";
    }

    payment.status = PaymentStatus.SUCCESS;
    return "success";
  }

  /**
   * Whether the payment keeps the status it had before this result. A payment
   * can have several charges, so one result does not always decide it:
   * - REFUNDED changes only for a new charge, not for the one refunded.
   * - SUCCESS survives a failed charge while another one still pays for it.
   * Call it before the result is recorded.
   */
  private async keepsStatus(
    repo: Repository<PaymentTransactionEntity>,
    payment: PaymentEntity,
    before: PaymentStatus,
    verified: VerifyPaymentResult,
    outcome: PaymentConfirmationOutcome,
  ): Promise<boolean> {
    if (outcome === "pending") return false;
    const paid = {
      paymentId: payment.id,
      status: PaymentTransactionStatus.SUCCESS,
      amount: payment.expectedAmount,
    };
    const { transactionNumber } = verified;
    if (before === PaymentStatus.REFUNDED) {
      return (
        outcome === "failed" ||
        (await repo.existsBy({ ...paid, transactionNumber }))
      );
    }
    return (
      before === PaymentStatus.SUCCESS &&
      outcome === "failed" &&
      (await repo.existsBy({
        ...paid,
        transactionNumber: Not(transactionNumber ?? ""),
      }))
    );
  }

  /**
   * Whether a repeat confirmation has nothing left to do, so EzPay need not be
   * asked again. A SUCCESS payment is not enough on its own: its submission may
   * still be waiting, if an earlier confirmation stopped half way and
   * reconciliation has not reached it yet, and a transaction we haven't
   * recorded, or have only seen as initiated, may be a second charge.
   */
  private async isSettled(
    payment: PaymentEntity,
    transactionNumber: string | undefined,
  ): Promise<boolean> {
    if (payment.status !== PaymentStatus.SUCCESS) return false;

    const submission = await this.dataSource
      .getRepository(FormSubmissionEntity)
      .findOne({ where: { id: payment.submissionId } });
    if (submission?.status === FormSubmissionStatus.PENDING_PAYMENT) {
      return false;
    }

    if (!transactionNumber) return true;
    const recorded = await this.dataSource
      .getRepository(PaymentTransactionEntity)
      .findOne({ where: { paymentId: payment.id, transactionNumber } });
    return (
      recorded !== null &&
      recorded.status !== PaymentTransactionStatus.INITIATED
    );
  }

  // expectedAmount is decimal(10,2) stored as string ("50.00"); verifiedAmount
  // is parsed as a number. The 0.005 epsilon (half a cent) avoids spurious
  // mismatches from float imprecision on cent-precision currency.
  private amountsMatch(
    verifiedAmount: number,
    expectedAmount: string,
  ): boolean {
    return Math.abs(verifiedAmount - Number(expectedAmount)) < 0.005;
  }

  /** Returns true only for a newly confirmed additional charge. */
  private async upsertTransaction(
    repo: Repository<PaymentTransactionEntity>,
    payment: PaymentEntity,
    v: VerifyPaymentResult,
    outcome: PaymentConfirmationOutcome,
  ): Promise<boolean> {
    const paymentId = payment.id;
    // No transaction number means EzPay has no transaction linked to this
    // reference yet — typically a still-unpaid payment surfaced by the
    // reconciliation cron, which replays every PENDING payment by reference.
    // There is nothing to record, and persisting it would be actively harmful:
    // findOne({ where: { transactionNumber: undefined } }) drops the condition
    // and matches an arbitrary row (which we'd then overwrite), while an empty
    // string collides on the transaction_number unique index across every
    // unpaid payment. Skip — the payment stays non-terminal and gets re-checked
    // next cycle.
    if (!v.transactionNumber) {
      this.logger.debug(
        `[payment] No transaction number on verified result for payment ${paymentId} (status=${v.status ?? "unknown"}) — skipping transaction upsert`,
      );
      return false;
    }
    const existing = await repo.findOne({
      where: { transactionNumber: v.transactionNumber },
    });
    // A late Initiated response must not make a recorded success look new again.
    const recorded = existing?.status === PaymentTransactionStatus.SUCCESS;
    if (recorded && outcome === "pending") return false;

    // Check before saving: the current number is either absent or not yet a
    // success. EzPay also reports Success for mismatches, so match the amount.
    const duplicate =
      outcome === "success" &&
      !recorded &&
      (await repo.existsBy({
        paymentId,
        status: PaymentTransactionStatus.SUCCESS,
        amount: payment.expectedAmount,
      }));
    const fields = {
      paymentId,
      transactionNumber: v.transactionNumber,
      processor: v.processor,
      status: this.mapTxStatus(v.status),
      amount: String(v.amount),
      dateSettled: v.dateSettled ? new Date(v.dateSettled) : null,
      rawResponse: { ...v },
    };
    if (existing) {
      Object.assign(existing, fields);
      await repo.save(existing);
    } else {
      await repo.save(repo.create(fields));
    }
    return duplicate;
  }

  private mapTxStatus(
    s: VerifyPaymentResult["status"],
  ): PaymentTransactionStatus {
    if (s === "Success") return PaymentTransactionStatus.SUCCESS;
    if (s === "Failed") return PaymentTransactionStatus.FAILED;
    return PaymentTransactionStatus.INITIATED;
  }

  /**
   * Finish the submission a confirmed payment paid for: mark it submitted and
   * emit `submission.created`. Does nothing if it is already finished, so a
   * confirmation and reconciliation can both call it, or if the payment is no
   * longer SUCCESS. It reads the payment again under a lock, because a refund
   * can land after the caller read it.
   */
  async fireDownstream(
    paymentId: string,
    transactionNumber: string | null,
  ): Promise<void> {
    // Emit AFTER the transaction commits, never inside it. EventEmitter2
    // fires listeners synchronously and the SubmissionProcessorListener enqueues
    // to SQS; a different API instance could dequeue and read the submission row
    // before this transaction committed, seeing PENDING_PAYMENT instead of
    // SUBMITTED. The transaction builds and returns the event (or null on an
    // early-exit), and we emit only once it has resolved (i.e. committed) —
    // mirroring the normal submission flow (submissions.service.ts).
    const event = await this.dataSource.transaction(
      async (manager): Promise<SubmissionCreatedEvent | null> => {
        const payment = await manager
          .getRepository(PaymentEntity)
          .findOneOrFail({
            where: { id: paymentId },
            lock: { mode: "pessimistic_write" },
          });
        if (payment.status !== PaymentStatus.SUCCESS) {
          this.logger.warn(
            `Payment ${payment.id} is now ${payment.status} — not finishing its submission`,
          );
          return null;
        }

        const submissionRepo = manager.getRepository(FormSubmissionEntity);
        const submission = await submissionRepo.findOne({
          where: { id: payment.submissionId },
          lock: { mode: "pessimistic_write" },
        });
        if (!submission) {
          this.logger.warn(`Submission not found for payment ${payment.id}`);
          return null;
        }
        if (submission.status !== FormSubmissionStatus.PENDING_PAYMENT) {
          this.logger.log(
            `Submission ${submission.id} already transitioned (${submission.status}) — skipping emit`,
          );
          return null;
        }

        // Bypass visibility (#2125): an inbound payment webhook finalizes an
        // existing submission, so the published contract (with processors)
        // must resolve regardless of the form's current visibility.
        const contract = await this.formDefs.findByFormId({
          formId: payment.formId,
          includeProcessors: true,
          bypassVisibility: true,
        });
        const downstreamProcessors = (contract.processors ?? []).filter(
          (p) => p.type !== "payment",
        );

        submission.status = FormSubmissionStatus.SUBMITTED;
        submission.submittedAt = new Date();
        await submissionRepo.save(submission);

        return {
          submissionId: submission.id,
          referenceCode: submission.referenceCode,
          formId: submission.formId,
          formVersion: submission.formVersion ?? undefined,
          idempotencyKey: submission.idempotencyKey,
          processors: downstreamProcessors,
          values: submission.values as SubmissionCreatedEvent["values"],
          meta: submission.meta as unknown as SubmissionCreatedEvent["meta"],
          // Confirmed-payment details for the MDA/reviewer email. expectedAmount
          // is the authoritative charged amount (amountsMatch confirmed it equals
          // what EzPay reported). A transaction number is always present on a
          // verified Success; guard defensively so a missing one omits the block
          // rather than rendering "undefined".
          ...(transactionNumber && {
            payment: {
              amountReceived: `$${Number(payment.expectedAmount).toFixed(2)}`,
              transactionId: transactionNumber,
            },
          }),
        };
      },
    );

    if (event) this.events.emit("submission.created", event);
  }
}
