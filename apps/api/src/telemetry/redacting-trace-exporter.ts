import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { redactReferences } from "../common/log-sanitize";

type ExportArgs = Parameters<OTLPTraceExporter["export"]>;

const STACK_FRAME = /^\s+at /;

// Line by line, leaving stack frames alone: `…/forms/submissions/x.service.js`
// looks like a lookup's address, and the trace needs that file and line.
function redactLines(text: string): string {
  return text
    .split("\n")
    .map((line) => (STACK_FRAME.test(line) ? line : redactReferences(line)))
    .join("\n");
}

function redactValues(attributes: Record<string, unknown> = {}): void {
  for (const [key, value] of Object.entries(attributes)) {
    if (typeof value === "string") attributes[key] = redactLines(value);
  }
}

/**
 * Takes application references out of every span before it is sent (#3594).
 * Done here rather than in each instrumentation's hooks because several write
 * the URL (HTTP, undici and NestJS) and the NestJS one has no hook to change it.
 */
export class RedactingTraceExporter extends OTLPTraceExporter {
  override export(...[spans, onResult]: ExportArgs): void {
    for (const span of spans) {
      redactValues(span.attributes);
      // An exception's message and stack can quote the URL: "Cannot GET /…".
      for (const event of span.events) redactValues(event.attributes);
      if (span.status.message) {
        span.status.message = redactReferences(span.status.message);
      }
    }
    super.export(spans, onResult);
  }
}
