import { Injectable } from "@nestjs/common";
import { TOOLS } from "@govtech-bb/umami-analytics";
import { DataSource } from "typeorm";
import { FormDefinitionsService } from "@/forms/form-definitions/form-definitions.service";
import {
  isTestApplicant,
  parseNamedTestInboxes,
  type IdentityAnswers,
} from "./mission6-test-rule";

/** One service in one month (Barbados time, `YYYY-MM`). */
export interface Mission6ApplicationsRow {
  formId: string;
  month: string;
  applications: number;
  /** Internal only: how many were left out as team tests. */
  leftOutAsTests: number;
}

export interface Mission6PaymentsRow {
  formId: string;
  month: string;
  payments: number;
  /** Total settled, in BBD, rounded to cents. */
  amountBbd: number;
  /** Internal only: how many payments were left out as team tests. */
  leftOutAsTests: number;
}

/**
 * Feedback survey (exit-survey) responses for satisfaction (Mission 6, 6.6
 * and 6.8): how many responses in a month gave each combination of answers.
 * The combination is kept, not each question on its own, because before #4459
 * "satisfied" needed both the ease and the clarity answer of one response.
 * Dated by the first answer. Counts only: no comments, no submission ids.
 */
export interface Mission6SurveyRow {
  month: string;
  /** What the feedback is about (one of our form or tool ids), or null when none was recorded or it isn't one of ours. */
  service: string | null;
  serviceType: "form" | "tool" | null;
  /** Null on a response to the earlier questions (before #4459). */
  satisfaction: SurveySatisfaction | null;
  /** These two are null on a first answer on its own, and before #4459. */
  ableToComplete: SurveyAbleToComplete | null;
  alternativeChannel: SurveyAlternativeChannel | null;
  /** Null on a response to the new questions: ease and clarity are no longer asked. */
  ease: SurveyEase | null;
  clarity: SurveyClarity | null;
  technicalProblem: "yes" | "no" | null;
  /** Everyone who gave the first answer, whether or not they sent the rest. */
  responses: number;
  /** How many of `responses` sent the rest. */
  completed: number;
}

export interface Mission6Report {
  generatedAt: string;
  /** formId → the form's title, for every form that appears below. Tools aren't listed. */
  services: Record<string, string>;
  applications: Mission6ApplicationsRow[];
  payments: Mission6PaymentsRow[];
  survey: Mission6SurveyRow[];
  /** Internal only: survey responses about our own `e2e-` forms, left out. */
  surveyLeftOutAsE2e: number;
  /**
   * Internal only: survey responses marked as tests (ADR 0148), left out. The
   * team's own unmarked feedback can't be told apart: the survey asks for no
   * name or email.
   */
  surveyLeftOutAsTests: number;
}

// The exit survey's answer values (recipes/exit-survey.json). Anything else is
// returned as null, never passed through. Satisfaction replaced ease and
// clarity in #4459; those two are still read for the responses that have them.
export const SURVEY_FORM_ID = "exit-survey";
// How a response stores a tool. A form ID can't contain ":", so a tool can
// never be mistaken for a form.
export const TOOL_PREFIX = "tool:";
export const SATISFACTION = [
  "very-satisfied",
  "satisfied",
  "neither",
  "dissatisfied",
  "very-dissatisfied",
] as const;
export const ABLE_TO_COMPLETE = ["yes", "partly", "no"] as const;
export const ALTERNATIVE_CHANNEL = [
  "government-office",
  "phone",
  "paper-form",
  "would-not-have",
] as const;
const EASE = [
  "very-easy",
  "easy",
  "neither",
  "difficult",
  "very-difficult",
] as const;
const CLARITY = [
  "very-clear",
  "clear",
  "neither",
  "unclear",
  "very-unclear",
] as const;
type SurveySatisfaction = (typeof SATISFACTION)[number];
type SurveyAbleToComplete = (typeof ABLE_TO_COMPLETE)[number];
type SurveyAlternativeChannel = (typeof ALTERNATIVE_CHANNEL)[number];
type SurveyEase = (typeof EASE)[number];
type SurveyClarity = (typeof CLARITY)[number];
const oneOf = <T extends string>(
  allowed: readonly T[],
  v: unknown,
): T | null =>
  typeof v === "string" && (allowed as readonly string[]).includes(v)
    ? (v as T)
    : null;
// The service comes from the "Give feedback" link's ?source=, which a citizen
// can edit. So a value is passed on only when it is one of our forms or tools
// (see surveyCounts); this pattern is the first, cheap check.
const FORM_ID = /^[a-z0-9][a-z0-9-]{0,99}$/;

// The applicant's identity answers: every answer whose field id mentions
// email or name, keyed "<stepId>.<fieldId>" (top-level answers by field id).
// Only these leave the database, never the full answers.
const IDENTITY_SQL = `(
  select jsonb_object_agg(k, v) from (
    select step.key || '.' || kv.key as k, kv.value as v
    from jsonb_each(case when jsonb_typeof(fs.values) = 'object' then fs.values else '{}'::jsonb end) step
    cross join lateral jsonb_each_text(case when jsonb_typeof(step.value) = 'object' then step.value else '{}'::jsonb end) kv
    where kv.key ~* '(email|name)'
    union all
    select top.key, top.value #>> '{}'
    from jsonb_each(case when jsonb_typeof(fs.values) = 'object' then fs.values else '{}'::jsonb end) top
    where jsonb_typeof(top.value) = 'string' and top.key ~* '(email|name)'
  ) ids
)`;

const MARKED_TEST_SQL = `coalesce(fs.meta ->> 'test' = 'true', false)`;

// Applications: submissions that reached the MDA (submitted, processing or
// complete). Drafts, unpaid and errored submissions are not applications.
// Dated by created_at (when the applicant pressed submit), not submitted_at:
// that is what the September services report used, so the figures stay
// comparable. For a paid form, a citizen who submits on 31 Oct and pays on
// 2 Nov is an October application with a November payment.
// created_at is UTC; Barbados is UTC-4 all year.
// The survey asks for no name or email, so its tests carry a mark instead (ADR
// 0148).
const APPLICATIONS_SQL = `
  select fs.form_id as "formId",
         to_char(fs.created_at - interval '4 hours', 'YYYY-MM') as month,
         ${IDENTITY_SQL} as identity,
         ${MARKED_TEST_SQL} as "isTest"
  from form_submissions fs
  where fs.status in ('submitted', 'processing', 'complete')`;

// Payments: successful EzPay transactions with a real (numeric) transaction
// number. The unique index on transaction_number makes each transaction count
// once. A payment EzPay settled for a different amount (payments.status
// 'mismatched') still counts, with the EzPay amount: the money was received,
// and the September services report counted these too. date_settled is EzPay's own Barbados local time, stored as given, so
// it is NOT shifted.
const PAYMENTS_SQL = `
  select p.form_id as "formId",
         to_char(pt.date_settled, 'YYYY-MM') as month,
         pt.amount::text as amount,
         ${IDENTITY_SQL} as identity
  from payment_transactions pt
  join payments p on p.id = pt.payment_id
  left join form_submissions fs on fs.id = p.submission_id
  where pt.status = 'success'
    and pt.transaction_number ~ '^[0-9]+$'
    and pt.date_settled is not null`;

// Survey responses: the same statuses as an application, plus `draft`, which is
// a first answer whose rest hasn't been sent (ADR 0148). created_at is when the
// first answer was given, and completing the row doesn't move it. Each answer
// is read where the recipe puts it (step id, then field id), or top level for an
// older flat submission.
// Satisfaction sits in the step still called "difficulty-rating": the step kept
// its id when its question changed (#4459), so referring-service is in one place
// for old and new responses. No flat submission has a satisfaction answer.
const SURVEY_SQL = `
  select to_char(fs.created_at - interval '4 hours', 'YYYY-MM') as month,
         coalesce(fs.values #>> '{difficulty-rating,referring-service}', fs.values ->> 'referring-service') as service,
         fs.values #>> '{difficulty-rating,satisfaction-rating}' as satisfaction,
         fs.values #>> '{able-to-complete,able-to-complete}' as "ableToComplete",
         fs.values #>> '{alternative-channel,alternative-channel}' as "alternativeChannel",
         coalesce(fs.values #>> '{difficulty-rating,difficulty-rating}', fs.values ->> 'difficulty-rating') as ease,
         coalesce(fs.values #>> '{clarity-rating,clarity-rating}', fs.values ->> 'clarity-rating') as clarity,
         coalesce(fs.values #>> '{technical-problems,technical-problems}', fs.values ->> 'technical-problems') as "technicalProblem",
         fs.status <> 'draft' as completed,
         ${MARKED_TEST_SQL} as "isTest"
  from form_submissions fs
  where fs.form_id = $1
    and jsonb_typeof(fs.values) = 'object'
    and fs.status in ('draft', 'submitted', 'processing', 'complete')`;

interface SurveyRaw {
  month: string;
  service: string | null;
  satisfaction: string | null;
  ableToComplete: string | null;
  alternativeChannel: string | null;
  ease: string | null;
  clarity: string | null;
  technicalProblem: string | null;
  completed: boolean;
  isTest: boolean;
}

interface ApplicationRow {
  formId: string;
  month: string;
  identity: IdentityAnswers;
  isTest: boolean;
}

interface PaymentRow extends Omit<ApplicationRow, "isTest"> {
  amount: string;
}

const byFormThenMonth = (
  a: { formId: string; month: string },
  b: { formId: string; month: string },
) => a.formId.localeCompare(b.formId) || a.month.localeCompare(b.month);

/**
 * Count-only figures for the Mission 6 reporting page: applications and
 * payments by service and month, with team tests left out. No personal data
 * leaves this service: the identity answers are only used to apply the test
 * rule.
 */
@Injectable()
export class Mission6Service {
  constructor(
    private readonly dataSource: DataSource,
    private readonly formDefinitions: FormDefinitionsService,
  ) {}

  async report(): Promise<Mission6Report> {
    const namedInboxes = parseNamedTestInboxes(
      process.env.TEST_APPLICANT_EMAILS,
    );
    const [appRows, payRows, forms] = await Promise.all([
      this.dataSource.query<ApplicationRow[]>(APPLICATIONS_SQL),
      this.dataSource.query<PaymentRow[]>(PAYMENTS_SQL),
      this.formDefinitions.findAll(true),
    ]);
    // Our forms: the ones the API lists, plus any with applications, so
    // feedback about a retired form still counts.
    const ourForms = new Set([
      ...forms.map((f) => f.formId),
      ...appRows.map((r) => r.formId),
    ]);
    const survey = await this.surveyCounts(SURVEY_FORM_ID, ourForms);

    const applications = new Map<string, Mission6ApplicationsRow>();
    for (const r of appRows) {
      const key = `${r.formId}|${r.month}`;
      const row = applications.get(key) ?? {
        formId: r.formId,
        month: r.month,
        applications: 0,
        leftOutAsTests: 0,
      };
      if (r.isTest || isTestApplicant(r.identity, namedInboxes))
        row.leftOutAsTests++;
      else row.applications++;
      applications.set(key, row);
    }

    const payments = new Map<string, Mission6PaymentsRow & { cents: number }>();
    for (const r of payRows) {
      const key = `${r.formId}|${r.month}`;
      const row = payments.get(key) ?? {
        formId: r.formId,
        month: r.month,
        payments: 0,
        amountBbd: 0,
        leftOutAsTests: 0,
        cents: 0,
      };
      if (isTestApplicant(r.identity, namedInboxes)) {
        row.leftOutAsTests++;
      } else {
        row.payments++;
        row.cents += Math.round(Number(r.amount) * 100);
      }
      payments.set(key, row);
    }

    const titles = new Map(forms.map((f) => [f.formId, f.title]));
    const services: Record<string, string> = {};
    for (const { formId } of [...applications.values(), ...payments.values()]) {
      services[formId] = titles.get(formId) ?? formId;
    }

    for (const r of survey.rows) {
      if (r.serviceType === "form" && r.service && !services[r.service]) {
        services[r.service] = titles.get(r.service) ?? r.service;
      }
    }

    return {
      generatedAt: new Date().toISOString(),
      services,
      applications: [...applications.values()].sort(byFormThenMonth),
      payments: [...payments.values()]
        .map(({ cents, ...row }) => ({ ...row, amountBbd: cents / 100 }))
        .sort(byFormThenMonth),
      survey: survey.rows,
      surveyLeftOutAsE2e: survey.leftOutAsE2e,
      surveyLeftOutAsTests: survey.leftOutAsTests,
    };
  }

  /**
   * Survey responses by month, service and combination of answers. A response
   * marked as a test, or about one of our own `e2e-` forms, is left out and
   * only counted. The service is passed on only when it is one of `ourForms`
   * or our tools; anything else a citizen could have put in the link becomes
   * null. Public so the Postgres smoke spec can point it at its own form id.
   */
  async surveyCounts(
    formId: string,
    ourForms: ReadonlySet<string>,
  ): Promise<{
    rows: Mission6SurveyRow[];
    leftOutAsE2e: number;
    leftOutAsTests: number;
  }> {
    const raw = await this.dataSource.query<SurveyRaw[]>(SURVEY_SQL, [formId]);
    const rows = new Map<string, Mission6SurveyRow>();
    let leftOutAsE2e = 0;
    let leftOutAsTests = 0;
    for (const r of raw) {
      if (r.isTest) {
        leftOutAsTests++;
        continue;
      }
      // Checked on the shape, so feedback on an e2e form we don't list is
      // still left out.
      if (r.service?.startsWith("e2e-") && FORM_ID.test(r.service)) {
        leftOutAsE2e++;
        continue;
      }
      const answers = {
        month: r.month,
        ...surveyService(r.service, ourForms),
        satisfaction: oneOf(SATISFACTION, r.satisfaction),
        ableToComplete: oneOf(ABLE_TO_COMPLETE, r.ableToComplete),
        alternativeChannel: oneOf(ALTERNATIVE_CHANNEL, r.alternativeChannel),
        ease: oneOf(EASE, r.ease),
        clarity: oneOf(CLARITY, r.clarity),
        technicalProblem: oneOf(["yes", "no"] as const, r.technicalProblem),
      };
      const key = Object.values(answers).join("|");
      const row = rows.get(key) ?? { ...answers, responses: 0, completed: 0 };
      row.responses++;
      if (r.completed) row.completed++;
      rows.set(key, row);
    }
    // Month, then service, then each answer; a missing value sorts last.
    const by = (a: string | null, b: string | null) =>
      a === b ? 0 : a === null ? 1 : b === null ? -1 : a.localeCompare(b);
    return {
      leftOutAsE2e,
      leftOutAsTests,
      rows: [...rows.values()].sort(
        (a, b) =>
          by(a.month, b.month) ||
          by(a.service, b.service) ||
          by(a.serviceType, b.serviceType) ||
          by(a.satisfaction, b.satisfaction) ||
          by(a.ableToComplete, b.ableToComplete) ||
          by(a.alternativeChannel, b.alternativeChannel) ||
          by(a.ease, b.ease) ||
          by(a.clarity, b.clarity) ||
          by(a.technicalProblem, b.technicalProblem),
      ),
    };
  }
}

/** The form or tool a response is about, if it is one of ours. */
function surveyService(
  stored: string | null,
  ourForms: ReadonlySet<string>,
): Pick<Mission6SurveyRow, "service" | "serviceType"> {
  const tool = TOOLS.find(({ id }) => `${TOOL_PREFIX}${id}` === stored);
  if (tool) return { service: tool.id, serviceType: "tool" };
  if (stored && FORM_ID.test(stored) && ourForms.has(stored)) {
    return { service: stored, serviceType: "form" };
  }
  return { service: null, serviceType: null };
}
