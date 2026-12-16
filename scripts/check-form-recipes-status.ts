#!/usr/bin/env node
/**
 * Checks what api v1 says about reading form recipes from api_v2 (epic
 * #3156, #3217). api v1's `GET /monitoring/recipes` reports its
 * `RECIPE_SOURCE` mode, when it last read api_v2, any current failure and, in
 * shadow mode, which forms' stored recipes differ from its files. This fails
 * when any of that is wrong.
 *
 * Inputs (env vars set by deploy-staging.yml, deploy-sandbox.yml and
 * check-form-recipes.yml):
 *   API_V1_URL            api v1 base, e.g. https://api.staging.alpha.gov.bb
 *   MONITORING_API_TOKEN  the environment's monitoring token
 *   IMPORTED_AT           optional: when import-forms finished, as an ISO
 *                         time. The check waits for api v1's first read of
 *                         api_v2 after it, so it judges the imported set.
 *   EXPECTED_MODE         optional: `files`, `shadow` or `api_v2`. Without
 *                         it any mode passes, and `files` has nothing to check.
 *
 * A request through the load balancer reaches one api v1 task, so this checks
 * the task that answered, not every task.
 *
 * Prints the problems, never the token, and exits 1 on any.
 */

/** api v1 reads api_v2 every minute; a read older than this means it has stopped. */
const STALE_READ_AFTER_MS = 5 * 60_000;

/**
 * A read takes seconds (its request alone is limited to 5 s), so one that
 * ended this long after the import began after it, and saw the imported set.
 */
const READ_TAKES_UNDER_MS = 30_000;

/** How long to wait for that read: api v1 starts one a minute after the last. */
const WAIT_FOR_READ_MS = 4 * 60_000;
const POLL_EVERY_MS = 10_000;

interface RecipeFileDifferences {
  missingFromApiV2: string[];
  differing: string[];
  extraInApiV2: string[];
}

/** `ApiV2RecipesStatus` in apps/api's api-v2-recipes.service.ts. */
interface FormRecipesStatus {
  mode: string;
  lastSuccessfulReadAt: string | null;
  lastFailure: { at: string; message: string } | null;
  installed: { forms: number; at: string } | null;
  differences: RecipeFileDifferences | null;
}

export interface CheckOptions {
  /** The mode api v1 must report. Any mode passes without it. */
  expectedMode?: string;
  /** When import-forms finished. api v1 must have read api_v2 since. */
  importedAt?: Date;
}

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** The status inside api v1's response envelope, or null when it is something else. */
function statusOf(answer: unknown): FormRecipesStatus | null {
  const data = (answer as { data?: unknown } | null)?.data;
  if (typeof data !== "object" || data === null) return null;
  const status = data as Partial<FormRecipesStatus>;
  if (typeof status.mode !== "string") return null;
  const { differences } = status;
  if (
    differences != null &&
    !(
      isStringList(differences.missingFromApiV2) &&
      isStringList(differences.differing) &&
      isStringList(differences.extraInApiV2)
    )
  )
    return null;
  return {
    mode: status.mode,
    lastSuccessfulReadAt: status.lastSuccessfulReadAt ?? null,
    lastFailure: status.lastFailure ?? null,
    installed: status.installed ?? null,
    differences: differences ?? null,
  };
}

const readSince = (status: FormRecipesStatus, since: Date) =>
  status.lastSuccessfulReadAt !== null &&
  new Date(status.lastSuccessfulReadAt).getTime() - READ_TAKES_UNDER_MS >
    since.getTime();

/**
 * Whether to ask api v1 again for a read that began after the import: not
 * when its answer is no status, or it is in `files` mode and reads nothing.
 */
export function needsAnotherRead(answer: unknown, importedAt: Date): boolean {
  const status = statusOf(answer);
  return (
    status !== null && status.mode !== "files" && !readSince(status, importedAt)
  );
}

const forms = (count: number) => (count === 1 ? "1 form" : `${count} forms`);

/**
 * What is wrong with api v1's form recipes status, one plain sentence each;
 * none when it is in the expected mode and, reading api_v2, read it without a
 * failure (and since the import) and found its files match in shadow mode.
 */
export function formRecipesStatusProblems(
  answer: unknown,
  now: Date,
  { expectedMode, importedAt }: CheckOptions = {},
): string[] {
  const status = statusOf(answer);
  if (!status)
    return [
      "api v1's answer is not a form recipes status. Check the URL and the monitoring token.",
    ];
  if (expectedMode && status.mode !== expectedMode)
    return [
      `api v1 reports RECIPE_SOURCE "${status.mode}", not "${expectedMode}".`,
    ];
  // api v1 serves its files and reads nothing from api_v2.
  if (status.mode === "files") return [];

  const problems: string[] = [];
  if (status.lastSuccessfulReadAt === null) {
    problems.push("api v1 has not read form recipes from api_v2 yet.");
  } else if (importedAt && !readSince(status, importedAt)) {
    problems.push(
      `api v1 has not read form recipes from api_v2 since the import at ${importedAt.toISOString()}. Its last read was at ${status.lastSuccessfulReadAt}.`,
    );
  } else {
    const age = now.getTime() - new Date(status.lastSuccessfulReadAt).getTime();
    if (age > STALE_READ_AFTER_MS)
      problems.push(
        `api v1 last read form recipes from api_v2 ${Math.round(age / 60_000)} minutes ago, at ${status.lastSuccessfulReadAt}. It reads every minute.`,
      );
  }
  if (status.lastFailure)
    problems.push(
      `api v1's last read of api_v2 failed at ${status.lastFailure.at}: ${status.lastFailure.message}`,
    );

  if (status.mode === "shadow") {
    const { differences } = status;
    // No read yet is already reported above.
    if (!differences) {
      if (status.lastSuccessfulReadAt !== null)
        problems.push(
          "api v1 is in shadow mode but has not compared its files with api_v2 yet.",
        );
      return problems;
    }
    const { missingFromApiV2, differing, extraInApiV2 } = differences;
    if (missingFromApiV2.length > 0)
      problems.push(
        `${forms(missingFromApiV2.length)} ${missingFromApiV2.length === 1 ? "has" : "have"} a recipe file that api_v2 does not have: ${missingFromApiV2.join(", ")}`,
      );
    if (differing.length > 0)
      problems.push(
        `${forms(differing.length)} ${differing.length === 1 ? "has" : "have"} a stored recipe that differs from ${differing.length === 1 ? "its" : "their"} file: ${differing.join(", ")}`,
      );
    if (extraInApiV2.length > 0)
      problems.push(
        `${forms(extraInApiV2.length)} ${extraInApiV2.length === 1 ? "is" : "are"} stored in api_v2 with no recipe file: ${extraInApiV2.join(", ")}`,
      );
  }
  return problems;
}

/** A line for the log once nothing is wrong. */
export function formRecipesStatusSummary(answer: unknown): string {
  const status = statusOf(answer);
  if (status?.mode === "shadow")
    return `api v1 is in shadow mode: its read at ${status.lastSuccessfulReadAt} found every stored recipe matches its file. It serves its files.`;
  if (status?.mode === "api_v2")
    return `api v1 serves ${status.installed?.forms ?? "no"} form recipes from api_v2, installed at ${status.installed?.at ?? "-"}. Its last read was at ${status.lastSuccessfulReadAt}.`;
  return "api v1 is in files mode: it serves its recipe files and reads nothing from api_v2.";
}

async function readStatus(url: string, token: string): Promise<unknown> {
  const response = await fetch(`${url}/monitoring/recipes`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok)
    throw new Error(`GET /monitoring/recipes returned HTTP ${response.status}`);
  return response.json();
}

async function main(): Promise<void> {
  const { API_V1_URL, MONITORING_API_TOKEN, IMPORTED_AT, EXPECTED_MODE } =
    process.env;
  if (!API_V1_URL) {
    console.error("::error::Missing env: API_V1_URL is required");
    process.exit(1);
  }
  if (!MONITORING_API_TOKEN) {
    console.error(
      "::error::MONITORING_API_TOKEN is empty: set this environment's monitoring token as a GitHub secret",
    );
    process.exit(1);
  }
  const importedAt = IMPORTED_AT ? new Date(IMPORTED_AT) : undefined;
  if (importedAt && Number.isNaN(importedAt.getTime())) {
    console.error(`::error::IMPORTED_AT is not a time: ${IMPORTED_AT}`);
    process.exit(1);
  }
  const url = API_V1_URL.replace(/\/+$/, "");

  let answer = await readStatus(url, MONITORING_API_TOKEN);
  const waitUntil = Date.now() + WAIT_FOR_READ_MS;
  while (
    importedAt &&
    needsAnotherRead(answer, importedAt) &&
    Date.now() < waitUntil
  ) {
    console.log("Waiting for api v1 to read api_v2 after the import…");
    await new Promise((resolve) => setTimeout(resolve, POLL_EVERY_MS));
    answer = await readStatus(url, MONITORING_API_TOKEN);
  }

  const problems = formRecipesStatusProblems(answer, new Date(), {
    expectedMode: EXPECTED_MODE || undefined,
    importedAt,
  });
  for (const problem of problems)
    console.error(`::error title=Form recipes check::${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(formRecipesStatusSummary(answer));
}

// Run only when executed directly, not when imported by the spec (see
// project-board-sync.ts for why this is not an env check).
if (require.main === module) {
  main().catch((error) => {
    console.error(`::error::${(error as Error).message}`);
    process.exit(1);
  });
}
