import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { SpanStatusCode, trace } from "@opentelemetry/api";

const REFERENCE = "MOH-TRL-2610-47E4AE6";
const FRAME =
  "at SubmissionsService.submit (/app/dist/src/forms/submissions/submissions.service.js:120:15)";

/**
 * Checks what leaves the process (#3594): the API's own tracing.ts sends spans
 * to a local collector, and the assertions read what the collector received.
 */
describe("exported traces", () => {
  let collector: Server;
  let received = "";

  beforeAll(async () => {
    collector = createServer((req, res) => {
      req.on("data", (chunk) => (received += chunk));
      req.on("end", () => res.end("{}"));
    });
    await new Promise<void>((done) => collector.listen(0, "127.0.0.1", done));
    const { port } = collector.address() as AddressInfo;

    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", `http://127.0.0.1:${port}`);
    vi.stubEnv("OTEL_SERVICE_NAME", "test");
    // Send finished spans straight away, not after the default 5 seconds.
    vi.stubEnv("OTEL_BSP_SCHEDULE_DELAY", "10");
    // It starts on import, from the environment.
    await import("../tracing");
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    collector.closeAllConnections();
    await new Promise((done) => collector.close(done));
  });

  it("carry no reference, and still say what failed and where", async () => {
    const tracer = trace.getTracer("test");
    const incoming = tracer.startSpan("incoming", {
      attributes: {
        "url.path": `/submissions/${REFERENCE}/status`,
        "http.route": "/submissions/:reference/status",
        "http.status_code": 503,
      },
    });
    // What the exception filter records for an address no route matches.
    const message = `Cannot GET /submissions/${REFERENCE}`;
    const error = new Error(message);
    error.stack = `Error: ${message}\n    ${FRAME}`;
    incoming.recordException(error);
    incoming.setStatus({ code: SpanStatusCode.ERROR, message });
    const outgoing = tracer.startSpan("outgoing", {
      attributes: { "url.full": `https://tracker.example/status/${REFERENCE}` },
    });
    outgoing.end();
    incoming.end();

    await vi.waitFor(() => {
      expect(received).toContain('"name":"incoming"');
      expect(received).toContain('"name":"outgoing"');
    });

    expect(received).not.toContain(REFERENCE);
    expect(received).toContain("https://tracker.example/status/:reference");
    expect(received).toContain("Cannot GET /submissions/:reference");
    expect(received).toContain('"intValue":503');
    // Our own code lives in a `submissions` folder, so a stack frame looks like
    // a lookup's address. It has to keep its file and line.
    expect(received).toContain(FRAME);
  });
});
