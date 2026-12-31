import { NonRetryableError } from "./non-retryable-error";

/**
 * Permanent webhook misconfiguration — a mapped (case-management) webhook whose
 * MDA destination can't be resolved: the form has no ministry key (unmapped
 * MDA), or the key has no valid entry in `MDA_WEBHOOK_DESTINATIONS`
 * (#1920/#2020). Retrying won't help; a `form_config` ministry key or the JSON
 * secret must be fixed. Thrown from WebhookProcessor and routed to SQS
 * retry/DLQ by the submission-processor listener, so the gap is visible rather
 * than a form silently never syncing.
 */
export class WebhookConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookConfigError";
  }
}

/**
 * The destination refused the submission for good, for a reason in the
 * submission itself, so a retry sends the same content for the same answer.
 * Today the one case is case management's malware check at intake
 * (case-management#518): `409 file_threat_found` when a submitted file is
 * tagged THREATS_FOUND. Its `503 file_scan_unavailable` ("not scanned yet")
 * stays a plain retryable failure.
 *
 * A NonRetryableError, so the SQS consumer deletes the message rather than
 * retrying it into the DLQ (#4030). The consumer alerts it as a refusal, not
 * as a config error: nothing is wrong with the config, and there is nothing
 * to redrive.
 */
export class SubmissionRefusedError extends NonRetryableError {
  constructor(
    readonly url: string,
    readonly reason: "file_threat_found",
  ) {
    super(`Endpoint ${url} refused the submission: ${reason}`);
    this.name = "SubmissionRefusedError";
  }
}
