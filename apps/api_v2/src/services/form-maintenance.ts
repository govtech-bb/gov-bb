import type { Employee } from "../modules/auth";
import type { ContentStoreUnavailable } from "../modules/page";
import {
  authorize,
  type Grant,
  type PermissionDenied,
} from "../modules/permissions";
import type { Result } from "../modules/result";

/** Whether a form is down for maintenance (#4036). */
export interface FormStatus {
  form_id: string;
  under_maintenance: boolean;
}

/** api_v2 has no form with this id. */
export class FormNotFound extends Error {
  /** Stable protocol-projection discriminator. */
  readonly _tag = "FormNotFound" as const;

  constructor(readonly formId: string) {
    super(`No form with id ${formId}`);
  }
}

/** Where each form's maintenance flag is stored. */
export interface FormMaintenanceRecords {
  /** The form's flag, or null when there is no such form. */
  status(
    formId: string,
  ): Promise<Result<FormStatus | null, ContentStoreUnavailable>>;
  /**
   * Set the flag in a transaction on behalf of the grant's actor, whom
   * storage records against the change. Only a `forms:maintain` check opens it.
   */
  setUnderMaintenance(
    grant: Grant<"forms:maintain">,
    formId: string,
    underMaintenance: boolean,
  ): Promise<Result<FormStatus, FormNotFound | ContentStoreUnavailable>>;
}

/**
 * Taking a form down for maintenance and bringing it back. A direct change
 * with no review, because maintenance is often urgent (ADR 0134).
 */
export class FormMaintenance {
  constructor(private readonly records: FormMaintenanceRecords) {}

  /** Whether the form is down for maintenance, or null when there is no such form. */
  status(
    formId: string,
  ): Promise<Result<FormStatus | null, ContentStoreUnavailable>> {
    return this.records.status(formId);
  }

  /** Set the flag; needs `forms:maintain`. */
  async set(
    formId: string,
    underMaintenance: boolean,
    actor: Employee,
  ): Promise<
    Result<
      FormStatus,
      PermissionDenied | FormNotFound | ContentStoreUnavailable
    >
  > {
    const grant = authorize(actor, "forms:maintain");
    if (!grant.ok) return grant;
    return this.records.setUnderMaintenance(
      grant.value,
      formId,
      underMaintenance,
    );
  }
}
