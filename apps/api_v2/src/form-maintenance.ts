/**
 * Carry an environment's `form_disabled` rows (api v1's `service_status`)
 * into the stored forms' maintenance flags (#4039), so those forms stay down
 * when #3470 retires the rows.
 */
import { inArray, sql } from "drizzle-orm";
import type { Database } from "./db";
import type { ServiceStatus } from "./modules/service-status";
import { forms } from "./schema";

/** What a run did, or in a dry run would do; each list in form id order. */
export interface FormMaintenanceImport {
  /** Stored forms whose row is `form_disabled` and that this run flags. */
  flagged: string[];
  /** Stored forms whose row is `form_disabled` that were flagged already. */
  alreadyFlagged: string[];
  /** `form_disabled` rows that name no stored form. */
  noStoredForm: string[];
}

const byFormId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Flag every stored form whose row is `form_disabled`. It never clears a
 * flag, so a second run changes nothing. The transaction names no user, so
 * the `record_change` trigger records each flag it sets by `system`.
 */
export async function importFormMaintenance(
  db: Database,
  statuses: ReadonlyMap<string, ServiceStatus>,
  { dryRun }: { dryRun: boolean },
): Promise<FormMaintenanceImport> {
  const down = [...statuses]
    .filter(([, status]) => status === "form_disabled")
    .map(([formId]) => formId)
    .sort(byFormId);
  return db.transaction(async (tx) => {
    // As import-forms does, so a concurrent import can't remove a form between
    // the read and the write.
    await tx.execute(sql`lock table forms in share row exclusive mode`);
    const stored = new Map(
      (
        await tx
          .select({ formId: forms.formId, flag: forms.underMaintenance })
          .from(forms)
      ).map((row) => [row.formId, row.flag]),
    );
    const report: FormMaintenanceImport = {
      flagged: down.filter((formId) => stored.get(formId) === false),
      alreadyFlagged: down.filter((formId) => stored.get(formId) === true),
      noStoredForm: down.filter((formId) => !stored.has(formId)),
    };
    if (!dryRun && report.flagged.length > 0) {
      await tx
        .update(forms)
        .set({ underMaintenance: true })
        .where(inArray(forms.formId, report.flagged));
    }
    return report;
  });
}
