import type { FormSubmissionEntity } from "@/database/entities/form-submission.entity";
import type { CatchmentResolution } from "@/catchment/catchment-routing.service";
import type { Processor, SubmissionValues } from "@govtech-bb/form-types";

// SubmissionValues now lives in @govtech-bb/form-types (the browser↔backend wire
// shape, single-sourced — #1399). Re-exported here so the many api consumers
// that import it from this module keep working.
export type { SubmissionValues };

export type FieldErrorMap = Record<string, string[]>;

export interface RepeatableStepErrors {
  _step?: string[];
  instances: FieldErrorMap[];
}

export type StepErrorBundle = FieldErrorMap | RepeatableStepErrors;
export type ValidationErrorBundle = Record<string, StepErrorBundle>;

/**
 * Starts the stored idempotency key of a survey response (ADR 0148).
 * `/submissions` refuses such a key: a replay returns the whole row.
 */
export const SURVEY_KEY_PREFIX = "survey:";

export function isRepeatableStepErrors(
  v: StepErrorBundle,
): v is RepeatableStepErrors {
  return typeof v === "object" && v !== null && "instances" in v;
}

/** Legacy audit-trail shape — only emitted by rows persisted before v2. */
interface SubmissionAuditTrailV1 {
  schemaVersion: 1;
  pinnedFormVersion: string;
  draftId: string | null;
  activeStepIds: string[];
  hiddenStepIds: string[];
  activeFieldIds: Record<string, string[]>;
  hiddenFieldIds: Record<string, string[]>;
  visitedPages: number[];
  submittedAt: string;
}

/**
 * activeFieldIds / hiddenFieldIds are `string[][]` for repeatable steps
 * (one entry per instance), `string[]` otherwise.
 */
export interface SubmissionAuditTrailV2 {
  schemaVersion: 2;
  /** Null post-#1196 when a submission resolves the canonical recipe (no
   *  pinned version); a semver string for pre-cutover / draft-sourced rows. */
  pinnedFormVersion: string | null;
  draftId: string | null;
  activeStepIds: string[];
  hiddenStepIds: string[];
  activeFieldIds: Record<string, string[] | string[][]>;
  hiddenFieldIds: Record<string, string[] | string[][]>;
  visitedPages: number[];
  submittedAt: string;
}

export type SubmissionAuditTrail =
  | SubmissionAuditTrailV1
  | SubmissionAuditTrailV2;

export interface SubmissionCreatedEvent {
  submissionId: string;
  /** Human-readable reference code (e.g. "JPP-20260604-130732-9JZRZC").
   *  Prefer this over `submissionId` wherever a citizen-visible reference is
   *  displayed or emailed. */
  referenceCode: string;
  formId: string;
  /** Optional post-#1196 (version retired): absent → canonical recipe,
   *  present → pinned legacy version for an in-flight item. */
  formVersion?: string;
  idempotencyKey: string;
  processors: Processor[];
  values: SubmissionValues;
  meta: SubmissionAuditTrail;
  /**
   * Position of the single `processors[]` entry this event addresses. Set on
   * every dispatch path (SQS + direct) under per-entry dispatch — a handler
   * acts on exactly `processors[processorIndex]`. Optional only for the type:
   * the full snapshot stays on the payload so the index keeps
   * `${submissionId}:${index}` idempotency keys meaningful.
   */
  processorIndex?: number;
  /**
   * True when this submission came from the live smoke matrix (see
   * SubmitDto.isSmokeSubmission). Carried on the event so that any
   * `submission.created` consumer which triggers a real side-effect off
   * `formId`/config (rather than the `processors[]` the choke point filters) can
   * short-circuit on it. Today the only side-effect dispatcher is
   * `SubmissionProcessorListener` (`processors[]`-driven), so the choke-point
   * filter is sufficient — but a future formId-driven consumer must gate here
   * (#1252; ADR 0087 + its #3533 amendment).
   */
  isSmokeSubmission?: boolean;
  /**
   * Confirmed-payment details, present only on the event emitted after a
   * successful payment (PaymentWebhookService.fireDownstream). Surfaces the
   * amount received and EzPay transaction ID on the MDA/reviewer email.
   * Absent on non-payment submissions.
   */
  payment?: SubmissionPaymentSummary;
  /**
   * The polyclinic catchment resolved from the event location (coordinates →
   * point-in-polygon, else parish). Present only for forms with a
   * `catchmentRouting` block; drives the webhook programme_code. Serialisable so
   * it survives the SQS hop.
   */
  resolvedCatchment?: CatchmentResolution;
}

/** Confirmed-payment details carried on a post-payment `submission.created`
 * event and rendered on the MDA/reviewer confirmation email. */
export interface SubmissionPaymentSummary {
  /** Amount received, pre-formatted for display (e.g. "$50.00"). */
  amountReceived: string;
  /** EzPay transaction number. */
  transactionId: string;
}

/**
 * Emitted by the `PaymentProcessor` the moment an EzPay payment session is
 * freshly initiated for a submission (before the citizen pays). Drives the
 * pre-payment "payment required" email. Carries everything the email needs so
 * the listener never has to re-read the submission.
 */
export interface PaymentRequiredEvent {
  /** The citizen's email, resolved from the payment processor config. */
  customerEmail: string;
  formId: string;
  /** Optional post-#1196 (version retired): absent → canonical recipe. */
  formVersion?: string;
  referenceCode: string;
  submissionId: string;
  /** Amount due, in dollars. */
  amount: number;
  /** What the payment is for (the payment processor's description). */
  description: string;
  /** The EzPay-hosted payment page URL. */
  paymentUrl: string;
}

/**
 * Emitted by `AbandonedPaymentCleanupService` for each payment it cancels once
 * the TTL (72h) lapses. Drives the "your application was not submitted" email
 * (#3776). Carries only the stable keys — the listener re-reads the submission
 * and the contract to resolve the recipient and reference code, the same source
 * the original payment-required email used, so nothing extra is stored.
 */
export interface PaymentLapsedEvent {
  submissionId: string;
  formId: string;
}

/**
 * Emitted by `AbandonedPaymentReminderService` for each still-unpaid payment
 * past the reminder age (~24h) but not yet lapsed (<72h). Drives the "complete
 * your payment" reminder (#3776, Slice B). Like `PaymentLapsedEvent` it carries
 * only the stable keys; the listener re-reads the payment (for the pay link and
 * current status), the submission and the contract, and dedupes via
 * notification_log so the reminder is sent once.
 */
export interface PaymentReminderEvent {
  submissionId: string;
  formId: string;
}

export interface SubmitDto {
  idempotencyKey: string;
  formId: string;
  /** Optional post-#1196: pre-cutover clients still send it; new ones omit it
   *  and the recipe resolves to the canonical file. */
  formVersion?: string;
  draftId?: string;
  values: SubmissionValues;
  /**
   * Set by the controller only when a request carries a valid
   * `X-Smoke-Submission` token (see SMOKE_SUBMISSION_TOKEN). When true the
   * service drops the processor array at the choke point — the submission still
   * persists, validates, and gets a reference code, but no email or
   * payment-gating processor runs. Lets the post-deploy live smoke matrix
   * exercise the real submit path without firing real side-effects (#1252).
   *
   * One exception (#3533, amends ADR 0087): a mapped (CaMS) webhook whose
   * sent programme code (the catchment-resolved code when the form is
   * catchment-routed, else `mapping.programmeCode`) is a reserved test code is
   * KEPT, so E2E J4 (#3011) can follow a submission into a CaMS test programme.
   * See `smokeAllowedProcessors` in `processors/webhook-mapping.ts`. Email,
   * payment, and any webhook on a real programme code are still dropped, so a
   * smoke submission never creates a real case, emails a citizen, or opens a
   * payment.
   */
  isSmokeSubmission?: boolean;
  /**
   * Set by the controller only when a request carries a valid
   * `X-Recipe-Preview` token (see RECIPE_PREVIEW_TOKEN). When true the
   * submission bypasses the #1646 visibility gate so a published-but-flagged
   * (non-public) form resolves and submits normally for a reviewer — today's
   * `?preview=` link (#1682). Fail-closed: absent/invalid token → undefined.
   */
  bypassVisibility?: boolean;
  /**
   * The browser tab's journey ID, set by the controller only when the
   * `X-Journey-Id` header holds a UUID (#3507). Logged on the
   * `submission_accepted` line, so it can be joined to the journey's
   * `form-submit` event. Never stored.
   */
  journeyId?: string;
}

type SubmitOutcome = "created" | "duplicate" | "in_progress";

export interface SubmitResult {
  outcome: SubmitOutcome;
  data: FormSubmissionEntity;
  message: string;
  statusCode: number;
  /**
   * Name of the polyclinic the coordinate-based catchment router resolved for
   * this submission (e.g. "Maurice Byer Polyclinic"). Surfaced so the
   * confirmation page can tell the applicant which Environmental Health
   * Department their request went to. Absent when the form has no catchment
   * routing or nothing resolved. Never carries the MDA email.
   */
  resolvedPolyclinic?: string;
  /**
   * The routed polyclinic's single contact line (name + phone + email), shown
   * on the confirmation page in place of the full clinic list (#254). Absent
   * when the form has no catchment routing or nothing resolved — the page then
   * reads the shared all-clinics fallback.
   */
  resolvedPolyclinicContact?: string;
  /**
   * Whether the form sends to CaMS, so the application tracker can find this
   * reference and the chat's receipt can offer tracking (#3419). Read from the
   * recipe. Always set on a new submission; absent on a replay whose recipe no
   * longer resolves (unknown, not false).
   */
  trackable?: boolean;
  deferred?: {
    paymentUrl: string;
    paymentId: string;
    amount: number;
    description: string;
  };
}
