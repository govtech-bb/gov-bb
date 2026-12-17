import { eq } from "drizzle-orm";
import type { Database } from "../db";
import { ContentStoreUnavailable } from "../modules/page";
import type { Grant } from "../modules/permissions";
import { err, ok, type Result } from "../modules/result";
import { forms } from "../schema";
import {
  FormNotFound,
  type FormMaintenanceRecords,
  type FormStatus,
} from "../services/form-maintenance";
import { transactAs } from "./postgres-transaction";

const STATUS = {
  form_id: forms.formId,
  under_maintenance: forms.underMaintenance,
};

/**
 * `forms.under_maintenance`. A change goes through the forms triggers, so
 * `change_events` records it against the acting employee.
 */
export class PostgresFormMaintenance implements FormMaintenanceRecords {
  /** The process's database handle. */
  constructor(private readonly db: Database) {}

  async status(
    formId: string,
  ): Promise<Result<FormStatus | null, ContentStoreUnavailable>> {
    try {
      const [row] = await this.db
        .select(STATUS)
        .from(forms)
        .where(eq(forms.formId, formId));
      return ok(row ?? null);
    } catch (cause) {
      return err(new ContentStoreUnavailable("formStatus", cause));
    }
  }

  setUnderMaintenance(
    grant: Grant<"forms:maintain">,
    formId: string,
    underMaintenance: boolean,
  ): Promise<Result<FormStatus, FormNotFound | ContentStoreUnavailable>> {
    // The flag only: the recipe and its hash stay as they are. Setting the
    // value a form already has records no event.
    return transactAs(
      this.db,
      grant.actor,
      { contentLock: false },
      async (tx) => {
        const [row] = await tx
          .update(forms)
          .set({ underMaintenance })
          .where(eq(forms.formId, formId))
          .returning(STATUS);
        return row ? ok(row) : err(new FormNotFound(formId));
      },
    );
  }
}
