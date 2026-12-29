// These will be the types used internally in the system to render a form.

import type { ContactDetails } from "@govtech-bb/form-types";
import type { ClientFormStep } from "./field-mapper.type";

export interface FormMeta {
  // Meta information for the client to render.
  formId: string;
  formTitle: string;
  formDescription?: string;
  contactDetails?: ContactDetails;
  /** Application deadline (#1936); when past, the closed page is shown. */
  closingDateTime?: string;
  /** One definition per step. Repeat pages belong to the current application. */
  steps: ClientFormStep[];
  defaultValues: Record<string, unknown>;
  idempotencyKey: string;
}
