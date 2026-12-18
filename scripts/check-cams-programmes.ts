#!/usr/bin/env node
/**
 * Reads api v1's CaMS programme audit (#3986) and fails when a recipe sends a
 * programme code its CaMS cannot take (#3987).
 *
 * api v1's `GET /monitoring/webhook-destinations` carries `data.programmes`:
 *   checkedAt    when the last successful audit read the recipes, or null
 *                before the first
 *   failedAt     when the latest audit failed, or null when it succeeded.
 *                When set, the rest is from an earlier audit.
 *   problems     [{formId, ministryKey, code, kind}], kind one of missing,
 *                test_mismatch or team_archived
 *   unreachable  [{ministryKey, reason}]: a CaMS the audit could not ask
 *
 * api v1 runs the audit after boot, after it installs a new recipe set from
 * api_v2, and on this request when the last result is a minute old or more.
 *
 * This writes the audit to the job summary. Each problem is an error and fails
 * the job; an unreachable CaMS is a warning and never fails it. Until api v1
 * serves a current audit it asks again, for WAIT_SECONDS: while there is no
 * `programmes` or `failedAt` (an older release), `failedAt` is set,
 * `checkedAt` is not a time or is before AUDIT_AFTER, or there is an error
 * while tasks change behind the load balancer.
 *
 * Inputs (env vars set by deploy-sandbox.yml, deploy-staging.yml and
 * deploy-prod.yml):
 *   API_V1_URL            api v1 base, e.g. https://api.staging.alpha.gov.bb
 *   ENV_LABEL             environment name for the summary, e.g. staging
 *   MONITORING_API_TOKEN  equal to that api v1's MONITORING_API_TOKEN
 *   REPORT_ONLY           optional, `true`: report everything as warnings and
 *                         always exit 0 (production). A missing token is then
 *                         a warning too.
 *   WAIT_SECONDS          optional, default 300
 *   POLL_SECONDS          optional, default 15 (the endpoint allows 5
 *                         requests in 10 s)
 *   AUDIT_AFTER           optional ISO time: keep asking until the audit read
 *                         the recipes after it, so it judges the recipes api
 *                         v1 serves since then. Every deploy workflow sets it
 *                         to the job's start.
 *   GITHUB_STEP_SUMMARY   the job summary file; stdout without it
 *
 * A request through the load balancer reaches one api v1 task, so this checks
 * the task that answered. Never prints the token.
 */
import { appendFileSync } from "node:fs";

const PATH = "/monitoring/webhook-destinations";

export interface CheckOptions {
  /** Environment name for the summary and messages, e.g. staging. */
  envLabel: string;
  /** Report problems as warnings and never fail (production). */
  reportOnly: boolean;
}

/** What the check writes and whether it fails the job. */
export interface Outcome {
  /** Markdown for the job summary. */
  summary: string;
  /** Lines for the log: workflow commands (`::error ...`), and after an audit a count. */
  log: string[];
  fail: boolean;
}

/** The next step after one answer from api v1. */
export type Step =
  | { kind: "done"; programmes: Record<string, unknown> }
  | { kind: "stop"; reason: string }
  | { kind: "wait"; reason: string };

// Values come from recipes and from CaMS, so each is made one line before it
// is printed. A field the audit leaves out reads "null"; an empty one "(none)".
const text = (value: unknown): string => {
  const raw =
    typeof value === "string"
      ? value
      : value === undefined
        ? "null"
        : JSON.stringify(value);
  const flat = raw.replace(/[\r\n]+/g, " ");
  return flat === "" ? "(none)" : flat;
};

/** Safe for a Markdown table cell: no line break, no `|`. */
const cell = (value: unknown) =>
  text(value).replace(/\\/g, "\\\\").replace(/\|/g, "\\|");

/** Safe for a workflow command's message: GitHub's `%`, CR and LF escapes. */
const cmd = (value: unknown) => text(value).replace(/%/g, "%25");

const kindText = (kind: unknown) => {
  if (kind === "missing") return "is not a programme in its CaMS";
  if (kind === "test_mismatch")
    return "has a test flag that does not match its code (E2E_ codes must be test programmes, other codes must not)";
  if (kind === "team_archived")
    return "belongs to a programme whose team is archived";
  return `is reported as ${cmd(kind)}`;
};

const level = ({ reportOnly }: CheckOptions) =>
  reportOnly ? "warning" : "error";

const heading = ({ envLabel }: CheckOptions) =>
  `## CaMS programme codes (${envLabel})\n\n`;

/** Ends the check without an audit: fails it, unless report-only. */
export function notChecked(reason: string, options: CheckOptions): Outcome {
  return {
    summary: `${heading(options)}⚠️ Not checked: ${reason}\n`,
    log: [`::${level(options)} title=CaMS programme check::${cmd(reason)}`],
    fail: !options.reportOnly,
  };
}

/**
 * What to do with one answer: `status` is its HTTP status, or null when api
 * v1 did not answer; `body` is its parsed JSON, if any. `auditAfter` is
 * AUDIT_AFTER.
 */
export function nextStep(
  status: number | null,
  body: unknown,
  { envLabel }: CheckOptions,
  auditAfter?: Date,
): Step {
  if (status === 200) {
    const programmes = (
      body as { data?: { programmes?: Record<string, unknown> } } | null
    )?.data?.programmes;
    // An audit after a failed one is a new attempt: wait for it.
    if (typeof programmes?.failedAt === "string")
      return {
        kind: "wait",
        reason:
          "api v1's latest programme audit failed, so the result it holds is from an earlier audit",
      };
    const checkedAt =
      typeof programmes?.checkedAt === "string"
        ? Date.parse(programmes.checkedAt)
        : Number.NaN;
    if (
      programmes?.failedAt === null &&
      !Number.isNaN(checkedAt) &&
      // Whole seconds (AUDIT_AFTER) against milliseconds: an audit in the
      // same second as AUDIT_AFTER counts as after it.
      (!auditAfter || checkedAt >= auditAfter.getTime())
    )
      return { kind: "done", programmes };
    const after = auditAfter ? ` run after ${auditAfter.toISOString()}` : "";
    return {
      kind: "wait",
      reason: `api v1 answered without a programme audit${after} yet (an older release, or the audit has not run)`,
    };
  }
  if (status === 401 || status === 403)
    return {
      kind: "stop",
      reason: `api v1 refused the monitoring token (HTTP ${status}). Check that the secret equals ${envLabel} api v1's MONITORING_API_TOKEN.`,
    };
  return {
    kind: "wait",
    reason:
      status === null
        ? `GET ${PATH} got no answer`
        : `GET ${PATH} returned HTTP ${status}`,
  };
}

const isObjectList = (value: unknown): value is Record<string, unknown>[] =>
  Array.isArray(value) &&
  value.every((item) => typeof item === "object" && item !== null);

/** The summary, the workflow commands and the result for a finished audit. */
export function auditReport(
  programmes: Record<string, unknown>,
  options: CheckOptions,
): Outcome {
  const { problems } = programmes;
  const unreachable = programmes.unreachable ?? [];
  if (!isObjectList(problems) || !isObjectList(unreachable))
    return notChecked(
      "api v1's programme audit is not in the expected shape.",
      options,
    );

  const lines = [
    `${heading(options)}Audit run at ${cell(programmes.checkedAt)}.`,
    "",
  ];
  if (problems.length === 0) {
    lines.push(
      unreachable.length === 0
        ? "✅ Every recipe's programme code is in its CaMS."
        : "No problems found among the programme codes checked. Some ministries could not be checked.",
    );
  } else {
    lines.push(
      `❌ ${problems.length} programme code problem(s):`,
      "",
      "| Form | Ministry | Code | Problem |",
      "|------|----------|------|---------|",
      ...problems.map(
        (p) =>
          `| ${cell(p.formId)} | ${cell(p.ministryKey)} | ${cell(p.code)} | ${cell(p.kind)} |`,
      ),
    );
  }
  if (unreachable.length > 0) {
    lines.push(
      "",
      "⚠️ CaMS not reached (reported, does not fail the deploy):",
      "",
      "| Ministry | Reason |",
      "|----------|--------|",
      ...unreachable.map(
        (u) => `| ${cell(u.ministryKey)} | ${cell(u.reason)} |`,
      ),
    );
  }

  return {
    summary: `${lines.join("\n")}\n`,
    log: [
      ...problems.map(
        (p) =>
          `::${level(options)} title=CaMS programme code::Form ${cmd(p.formId)} (ministry ${cmd(p.ministryKey)}): code ${cmd(p.code)} ${kindText(p.kind)}.`,
      ),
      ...unreachable.map(
        (u) =>
          `::warning title=CaMS not reached::Ministry ${cmd(u.ministryKey)}: ${cmd(u.reason)}. Its forms' codes were not checked.`,
      ),
      `CaMS programme check for ${options.envLabel}: ${problems.length} problem(s), ${unreachable.length} CaMS not reached.`,
    ],
    fail: problems.length > 0 && !options.reportOnly,
  };
}

/** What runCheck reads from and writes to, so the spec can stand in for each. */
export interface CheckIo {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** A line for the log. */
  log: (line: string) => void;
  /** Markdown for the job summary. */
  summary: (markdown: string) => void;
}

/** Runs the check with these env vars; returns the exit code. */
export async function runCheck(
  env: Record<string, string | undefined>,
  io: CheckIo,
): Promise<number> {
  const { API_V1_URL, ENV_LABEL, MONITORING_API_TOKEN, AUDIT_AFTER } = env;
  const waitSeconds = Number(env.WAIT_SECONDS || 300);
  const pollSeconds = Number(env.POLL_SECONDS || 15);
  const auditAfter = AUDIT_AFTER ? new Date(AUDIT_AFTER) : undefined;
  if (
    !API_V1_URL ||
    !ENV_LABEL ||
    !Number.isFinite(waitSeconds) ||
    !Number.isFinite(pollSeconds) ||
    (auditAfter && Number.isNaN(auditAfter.getTime()))
  ) {
    io.log(
      "::error::API_V1_URL and ENV_LABEL are required; WAIT_SECONDS and POLL_SECONDS must be numbers and AUDIT_AFTER an ISO time",
    );
    return 1;
  }
  const options: CheckOptions = {
    envLabel: ENV_LABEL,
    reportOnly: env.REPORT_ONLY === "true",
  };
  const finish = (outcome: Outcome) => {
    io.summary(outcome.summary);
    for (const line of outcome.log) io.log(line);
    return outcome.fail ? 1 : 0;
  };

  if (!MONITORING_API_TOKEN)
    return finish(
      notChecked(
        `the monitoring token secret for ${ENV_LABEL} is not set, so api v1's programme audit could not be read.`,
        options,
      ),
    );
  io.log(`::add-mask::${MONITORING_API_TOKEN}`);

  const url = `${API_V1_URL.replace(/\/+$/, "")}${PATH}`;
  const deadline = io.now() + waitSeconds * 1000;
  for (;;) {
    let status: number | null = null;
    let body: unknown;
    try {
      const response = await io.fetch(url, {
        headers: { authorization: `Bearer ${MONITORING_API_TOKEN}` },
        signal: AbortSignal.timeout(20_000),
      });
      status = response.status;
      body = await response.json().catch(() => undefined);
    } catch {
      // No answer: a task stopping behind the load balancer, or a timeout.
    }

    const step = nextStep(status, body, options, auditAfter);
    if (step.kind === "done")
      return finish(auditReport(step.programmes, options));
    if (step.kind === "stop") return finish(notChecked(step.reason, options));
    if (io.now() >= deadline)
      return finish(
        notChecked(
          `no programme audit from api v1 within ${waitSeconds}s. Last: ${step.reason}.`,
          options,
        ),
      );
    io.log(`${step.reason}; asking again in ${pollSeconds}s…`);
    await io.sleep(pollSeconds * 1000);
  }
}

// Run only when executed directly, not when imported by the spec (see
// project-board-sync.ts for why this is not an env check).
if (require.main === module) {
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  runCheck(process.env, {
    fetch,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: Date.now,
    log: (line) => console.log(line),
    summary: (markdown) =>
      summaryFile
        ? appendFileSync(summaryFile, markdown)
        : process.stdout.write(markdown),
  })
    .then((code) => process.exit(code))
    .catch((error) => {
      console.log(`::error::${(error as Error).message}`);
      process.exit(1);
    });
}
