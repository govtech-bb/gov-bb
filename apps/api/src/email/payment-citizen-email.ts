import type { ServiceContract } from "@govtech-bb/form-types";
import { readPath } from "../forms/submissions/processors/webhook-mapping";
import type { SubmissionValues } from "../forms/submissions/submissions.types";

/** The payment processor's `customerEmailPath` from the contract, if any — the
 *  "stepId.fieldId" path the citizen's email was read from at pay time. */
export function paymentEmailPath(
  contract: ServiceContract,
): string | undefined {
  const payment = contract.processors?.find((p) => p.type === "payment");
  const path = (payment?.config as { customerEmailPath?: string } | undefined)
    ?.customerEmailPath;
  return typeof path === "string" ? path : undefined;
}

/**
 * Resolve the citizen's email the same way the pay-link email did: the payment
 * processor's `customerEmailPath` read over the submission `values`. Returns
 * null when there is no payment config, no path, or nothing at that path —
 * shared by the payment-lapsed and payment-reminder emails (#3776).
 */
export function resolvePaymentCitizenEmail(
  contract: ServiceContract,
  values: SubmissionValues,
): string | null {
  const path = paymentEmailPath(contract);
  if (!path) return null;
  const email = readPath(values, path);
  return typeof email === "string" && email.length > 0 ? email : null;
}
