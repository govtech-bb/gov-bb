/**
 * The S3 adapter through the real AWS SDK, against a server on this machine
 * that speaks just enough of S3: it stores what is PUT and serves it back.
 * Proves the request shape (bucket, key, body, content type) and that the
 * body the SDK streams back is read whole.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { S3SnapshotBucket } from "./snapshot-bucket";

const stored = new Map<string, { body: Buffer; type: string | undefined }>();
let server: Server;
let bucket: S3SnapshotBucket;

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = request.url!.split("?")[0]!;
    if (request.method === "PUT") {
      const parts: Buffer[] = [];
      request.on("data", (part: Buffer) => parts.push(part));
      request.on("end", () => {
        stored.set(path, {
          body: Buffer.concat(parts),
          type: request.headers["content-type"],
        });
        response.writeHead(200, { ETag: '"stand-in"' }).end();
      });
      return;
    }
    const object = stored.get(path);
    if (!object) {
      response
        .writeHead(404, { "content-type": "application/xml" })
        .end(
          "<Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>",
        );
      return;
    }
    response
      .writeHead(200, { "content-length": object.body.length })
      .end(object.body);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  bucket = new S3SnapshotBucket({
    endpoint: `http://127.0.0.1:${port}`,
    forcePathStyle: true,
    region: "ca-central-1",
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
  });
});
afterAll(() => new Promise((done) => server.close(done)));

describe("S3SnapshotBucket", () => {
  it("writes a snapshot as JSON and reads the same text back", async () => {
    // Larger than one network chunk, with non-ASCII, as real content is.
    const snapshot = `${JSON.stringify({ title: "Café ünïcode", body: "x".repeat(300_000) })}\n`;
    const address = { bucket: "content-prod", key: "snapshots/latest.json" };

    await bucket.put(address, snapshot);

    const object = stored.get("/content-prod/snapshots/latest.json");
    expect(object?.type).toBe("application/json");
    expect(object?.body.toString("utf8")).toBe(snapshot);
    await expect(bucket.get(address)).resolves.toBe(snapshot);
  });

  it("says so when the snapshot does not exist", async () => {
    await expect(
      bucket.get({ bucket: "content-prod", key: "snapshots/none.json" }),
    ).rejects.toThrow("The specified key does not exist.");
  });
});
