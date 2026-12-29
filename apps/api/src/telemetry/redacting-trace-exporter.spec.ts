import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { RedactingTraceExporter } from "./redacting-trace-exporter";

const REFERENCE = "MOH-TRL-2610-47E4AE6";

/**
 * Checks what leaves the process (#3594): a real SDK sends its spans to a local
 * collector, and the assertions read the request body the collector got.
 */
describe("RedactingTraceExporter", () => {
  let collector: Server;
  let received: string;
  let sdk: NodeSDK;

  beforeEach(async () => {
    received = "";
    collector = createServer((req, res) => {
      req.on("data", (chunk) => (received += chunk));
      req.on("end", () => res.end("{}"));
    });
    await new Promise<void>((done) => collector.listen(0, "127.0.0.1", done));
    const { port } = collector.address() as AddressInfo;

    sdk = new NodeSDK({
      serviceName: "test",
      traceExporter: new RedactingTraceExporter({
        url: `http://127.0.0.1:${port}/v1/traces`,
      }),
    });
    sdk.start();
  });

  afterEach(async () => {
    collector.closeAllConnections();
    await new Promise((done) => collector.close(done));
  });

  it("exports a lookup's spans without the reference", async () => {
    const span = trace.getTracer("test").startSpan("GET", {
      attributes: {
        "url.path": `/submissions/${REFERENCE}/status`,
        "url.full": `https://tracker.example/status/${REFERENCE}`,
        "http.route": "/submissions/:reference/status",
        "http.status_code": 503,
      },
    });
    // What the exception filter records for an address no route matches.
    const message = `Cannot GET /submissions/${REFERENCE}`;
    span.recordException(new Error(message));
    span.setStatus({ code: SpanStatusCode.ERROR, message });
    span.end();
    await sdk.shutdown();

    expect(received).not.toContain(REFERENCE);
    // Still enough to debug with.
    expect(received).toContain("https://tracker.example/status/:reference");
    expect(received).toContain("Cannot GET /submissions/:reference");
    expect(received).toContain('"intValue":503');
  });
});
