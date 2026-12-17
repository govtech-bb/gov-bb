import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { z } from "zod";
import type { ServiceContractRecipe } from "@govtech-bb/form-types";
import { catchmentProgrammeCodes } from "@/catchment/catchment-routing.service";
import { sanitizeForLog } from "@/common/log-sanitize";
import { FormConfigService } from "@/forms/form-config/form-config.service";
import { RecipeFileLoaderService } from "@/forms/form-definitions/recipe-file-loader.service";
import { assertSafeUrl } from "@/forms/submissions/processors/url-safety";
import {
  isTestProgrammeCode,
  programmeCodeFromProcessors,
} from "@/forms/submissions/processors/webhook-mapping";
import type { WebhookDestination } from "./webhook-destinations.parser";
import { WebhookDestinationsService } from "./webhook-destinations.service";

/** A result younger than this is served as it is; an older one is redone. */
const AUDIT_MAX_AGE_MS = 60_000;
const PROGRAMMES_TIMEOUT_MS = 5_000;

export interface ProgrammeCodeProblem {
  formId: string;
  ministryKey: string;
  code: string;
  kind: "missing" | "test_mismatch" | "team_archived";
}

/** A ministry whose programmes could not be read, so its codes were not checked. */
export interface UnreachableMinistry {
  ministryKey: string;
  reason: string;
}

/** The `programmes` part of `GET /monitoring/webhook-destinations` (#3986). */
export interface ProgrammeCodesAudit {
  /**
   * When the last successful audit read the recipes it checked; null before
   * the first.
   */
  checkedAt: string | null;
  /**
   * When the latest audit failed (it could not read the forms' ministries);
   * null when the latest audit succeeded. When set, the other fields are from
   * an earlier audit, maybe of an earlier recipe set, so they are not current.
   */
  failedAt: string | null;
  /** True when `problems` is empty. An unreachable ministry does not make it false. */
  ok: boolean;
  problems: ProgrammeCodeProblem[];
  unreachable: UnreachableMinistry[];
}

// CaMS `GET /api/programmes` (govtech-bb/case-management#851). Other fields
// (`name`, `form_id`) are not needed here.
const programmesResponse = z.object({
  programmes: z.array(
    z.object({
      code: z.string(),
      is_test: z.boolean(),
      team_archived: z.boolean(),
    }),
  ),
});
type CamsProgramme = z.infer<typeof programmesResponse>["programmes"][number];

/**
 * Every programme code a recipe's mapped webhooks can send. A catchment-routed
 * form sends its programme code composed with each serving catchment's suffix
 * (the same composition `CatchmentRoutingService` uses at submission); any
 * other form sends each mapped webhook's own code.
 */
export function programmeCodesOf(
  recipe: Pick<ServiceContractRecipe, "catchmentRouting" | "processors">,
): string[] {
  const processors = recipe.processors ?? [];
  if (recipe.catchmentRouting) {
    const code = programmeCodeFromProcessors(processors);
    return code ? catchmentProgrammeCodes(code) : [];
  }
  const codes = processors.flatMap((p) => {
    const code = programmeCodeFromProcessors([p]);
    return code ? [code] : [];
  });
  return [...new Set(codes)];
}

/**
 * The CaMS `GET /api/programmes` URL for a destination. The destination `url`
 * is CaMS's case-creation endpoint, `POST {base}/api/cases`, so the programmes
 * list sits beside it. A url that does not end in `/api/cases` is taken to be
 * at the CaMS root. Query string and credentials are dropped.
 */
export function programmesUrl(destinationUrl: string): string {
  const url = new URL(destinationUrl);
  const path = url.pathname.replace(/\/+$/, "");
  const base = path.endsWith("/api/cases")
    ? path.slice(0, -"/api/cases".length)
    : "";
  return `${url.origin}${base}/api/programmes`;
}

/** The problems with one form's codes, given its ministry's CaMS programmes. */
export function classifyProgrammeCodes(
  formId: string,
  ministryKey: string,
  codes: readonly string[],
  programmes: readonly CamsProgramme[],
): ProgrammeCodeProblem[] {
  const byCode = new Map(programmes.map((p) => [p.code, p]));
  const problems: ProgrammeCodeProblem[] = [];
  for (const code of codes) {
    const programme = byCode.get(code);
    if (!programme) {
      problems.push({ formId, ministryKey, code, kind: "missing" });
      continue;
    }
    // ADR 0087 amendment (#3533): an E2E_ code must be a test programme, and
    // a test programme must have an E2E_ code.
    if (programme.is_test !== isTestProgrammeCode(code)) {
      problems.push({ formId, ministryKey, code, kind: "test_mismatch" });
    }
    if (programme.team_archived) {
      problems.push({ formId, ministryKey, code, kind: "team_archived" });
    }
  }
  return problems;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Checks every programme code the served recipes can send against their
 * ministry's CaMS (#3986), so a wrong code shows at deploy, not when a
 * citizen's case lands in the DLQ.
 *
 * It reads the recipes api v1 is serving now (files, or api_v2's set), runs
 * once after boot without holding boot up, again when api v1 installs a new
 * set from api_v2, and again on a monitoring request once the last result is a
 * minute old. Concurrent requests share one run. A result describes only the
 * set it read: when a new set is installed, a run of the old set publishes
 * nothing and every reader waits for the run of the new set. It never throws:
 * a run that cannot read the ministry keys keeps the previous result and sets
 * `failedAt`. It logs only when the result changes, so polling repeats no
 * error. Neither the response nor the logs carry a secret, a URL or a host.
 */
@Injectable()
export class ProgrammeCodesAuditService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ProgrammeCodesAuditService.name);
  private result: ProgrammeCodesAudit = {
    checkedAt: null,
    failedAt: null,
    ok: true,
    problems: [],
    unreachable: [],
  };
  /** The served recipe set: one more each time a new set is installed. */
  private generation = 0;
  /** When the result's run ended, if it is a successful audit of the served set. */
  private checkedAt?: number;
  private running?: {
    generation: number;
    promise: Promise<ProgrammeCodesAudit>;
  };
  private logged?: string;

  constructor(
    private readonly recipes: RecipeFileLoaderService,
    private readonly formConfig: FormConfigService,
    private readonly destinations: WebhookDestinationsService,
  ) {}

  onApplicationBootstrap(): void {
    void this.refresh();
  }

  /**
   * In `RECIPE_SOURCE=api_v2` the boot run reads the files, because api_v2's
   * set is installed after boot. Check each set once it is served.
   *
   * Not `async: true`: the listener runs inside the install's `emit`, so no
   * read between the install and this listener gets the old set's result.
   */
  @OnEvent("form-recipes.installed")
  async auditInstalledRecipes(): Promise<void> {
    // The result and any run already going are for the old set.
    this.generation += 1;
    this.checkedAt = undefined;
    await this.refresh();
  }

  /**
   * The last result, redone first when it is a minute old, is for an older
   * recipe set, or there is none.
   */
  async audit(): Promise<ProgrammeCodesAudit> {
    if (
      this.checkedAt !== undefined &&
      Date.now() - this.checkedAt < AUDIT_MAX_AGE_MS
    ) {
      return this.result;
    }
    return this.refresh();
  }

  /** Joins the run of the served set, or starts one. */
  private refresh(): Promise<ProgrammeCodesAudit> {
    const { generation } = this;
    if (this.running?.generation !== generation) {
      const promise = this.run(generation).finally(() => {
        if (this.running?.promise === promise) this.running = undefined;
      });
      this.running = { generation, promise };
    }
    return this.running.promise;
  }

  private async run(generation: number): Promise<ProgrammeCodesAudit> {
    let audit: ProgrammeCodesAudit | undefined;
    let ministries = 0;
    try {
      const ministryKeys = await this.formConfig.listMinistryKeysByForm();
      // The recipes are read now, so the result describes the set served now.
      const readAt = new Date();
      const unreachable: UnreachableMinistry[] = [];
      const formsByMinistry = new Map<
        string,
        { formId: string; codes: string[] }[]
      >();
      for (const { formId } of this.recipes.findAll()) {
        const recipe = this.recipes.findByFormId({ formId });
        const codes = recipe ? programmeCodesOf(recipe) : [];
        if (codes.length === 0) continue;
        const ministryKey = ministryKeys.get(formId);
        if (!ministryKey) {
          // No ministry, so no CaMS to ask. The webhook processor sends such
          // a form's cases to the DLQ.
          unreachable.push({
            ministryKey: "",
            reason: `form "${formId}" has no ministry key (form_config → mda_contact)`,
          });
          continue;
        }
        const forms = formsByMinistry.get(ministryKey) ?? [];
        forms.push({ formId, codes });
        formsByMinistry.set(ministryKey, forms);
      }

      const problems: ProgrammeCodeProblem[] = [];
      await Promise.all(
        [...formsByMinistry].map(async ([ministryKey, forms]) => {
          const programmes = await this.fetchProgrammes(ministryKey);
          if ("reason" in programmes) {
            unreachable.push({ ministryKey, reason: programmes.reason });
            return;
          }
          for (const { formId, codes } of forms) {
            problems.push(
              ...classifyProgrammeCodes(formId, ministryKey, codes, programmes),
            );
          }
        }),
      );

      problems.sort(
        (a, b) =>
          compare(a.formId, b.formId) ||
          compare(a.code, b.code) ||
          compare(a.kind, b.kind),
      );
      unreachable.sort(
        (a, b) =>
          compare(a.ministryKey, b.ministryKey) || compare(a.reason, b.reason),
      );
      audit = {
        checkedAt: readAt.toISOString(),
        failedAt: null,
        ok: problems.length === 0,
        problems,
        unreachable,
      };
      ministries = formsByMinistry.size;
    } catch (err) {
      // Once per failure, not again on each poll while it lasts.
      if (this.result.failedAt === null) {
        this.logger.warn(
          `[programme-codes] audit skipped — could not read the forms' ministries: ${sanitizeForLog(
            err instanceof Error ? err.message : String(err),
          )}`,
        );
      }
    }

    // A new set was installed during this run, so this run may have read the
    // old one. It publishes nothing; its readers get the new set's result:
    // the cached one if that run has ended, else they join that run.
    if (generation !== this.generation) return this.audit();
    if (audit) {
      this.checkedAt = Date.now();
      this.result = audit;
      this.log(ministries);
    } else {
      this.result = { ...this.result, failedAt: new Date().toISOString() };
    }
    return this.result;
  }

  /** One ministry's CaMS programmes, or why they could not be read. */
  private async fetchProgrammes(
    ministryKey: string,
  ): Promise<CamsProgramme[] | { reason: string }> {
    const destination = this.destinations.get(ministryKey);
    if (!destination) {
      return { reason: "no destination in MDA_WEBHOOK_DESTINATIONS" };
    }
    // One time limit for the host lookup, the request and the body, so a
    // stalled ministry cannot hold up the whole run.
    const controller = new AbortController();
    const timer = setTimeout(
      () =>
        controller.abort(
          new DOMException("The operation timed out.", "TimeoutError"),
        ),
      PROGRAMMES_TIMEOUT_MS,
    );
    try {
      return await this.readProgrammes(destination, controller.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  private async readProgrammes(
    destination: WebhookDestination,
    signal: AbortSignal,
  ): Promise<CamsProgramme[] | { reason: string }> {
    let url: string;
    try {
      url = programmesUrl(destination.url);
      // The API key goes with the request, so the same guard as the webhook
      // processor's: https only, no internal address. Its host lookup has no
      // time limit of its own.
      await Promise.race([
        assertSafeUrl(url),
        new Promise<never>((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          }),
        ),
      ]);
    } catch (err) {
      if (err instanceof Error && err.name === "TimeoutError") {
        return { reason: requestFailure(err) };
      }
      const message = err instanceof Error ? err.message : "";
      return {
        reason: /^(Could not resolve host|Host did not resolve)/.test(message)
          ? "destination host did not resolve"
          : "destination url is not https or resolves to an internal address",
      };
    }

    let response: Response;
    try {
      response = await fetch(url, {
        headers: {
          "X-API-Key": destination.secret,
          accept: "application/json",
        },
        signal,
        // fetch would send the key on to wherever a redirect points.
        redirect: "error",
      });
    } catch (err) {
      return { reason: requestFailure(err) };
    }
    if (!response.ok) {
      await response.body?.cancel();
      // CaMS answers 404 until govtech-bb/case-management#851 is deployed.
      return {
        reason:
          response.status === 404
            ? "GET /api/programmes not deployed"
            : `GET /api/programmes answered ${response.status}`,
      };
    }
    try {
      return programmesResponse.parse(await response.json()).programmes;
    } catch (err) {
      return {
        reason:
          err instanceof Error && err.name === "TimeoutError"
            ? requestFailure(err)
            : "GET /api/programmes answered with an unexpected body",
      };
    }
  }

  private log(ministries: number): void {
    const { problems, unreachable } = this.result;
    const fingerprint = JSON.stringify([problems, unreachable]);
    if (fingerprint === this.logged) return;
    this.logged = fingerprint;
    // Form ids and codes can come from recipes edited in api_v2.
    for (const p of problems) {
      this.logger.error(
        sanitizeForLog(
          `[programme-codes] form "${p.formId}" (ministry "${p.ministryKey}") sends "${p.code}": ${p.kind}`,
        ),
      );
    }
    for (const u of unreachable) {
      this.logger.warn(
        sanitizeForLog(
          `[programme-codes] not checked${u.ministryKey ? ` for ministry "${u.ministryKey}"` : ""}: ${u.reason}`,
        ),
      );
    }
    if (problems.length === 0 && unreachable.length === 0) {
      this.logger.log(
        `[programme-codes] OK — every code found in ${ministries} ministry CaMS`,
      );
    }
  }
}

/**
 * Why a request failed. Only the error code: fetch's messages name the host
 * or address (`getaddrinfo ENOTFOUND <host>`), which comes from the secret.
 */
function requestFailure(err: unknown): string {
  if (err instanceof Error && err.name === "TimeoutError") {
    return `GET /api/programmes timed out after ${PROGRAMMES_TIMEOUT_MS / 1000} s`;
  }
  // fetch reports every network failure as "fetch failed", with the reason in
  // `cause`.
  const cause = err instanceof Error ? err.cause : undefined;
  const code =
    cause instanceof Error ? (cause as NodeJS.ErrnoException).code : undefined;
  return code
    ? sanitizeForLog(`GET /api/programmes failed: ${code}`)
    : "GET /api/programmes failed";
}
