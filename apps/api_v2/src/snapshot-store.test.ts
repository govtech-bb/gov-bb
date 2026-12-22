import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  parseBucketAddress,
  readSnapshot,
  type SnapshotBucket,
  writeSnapshot,
} from "./snapshot-store";

/** A bucket in memory, recording what was asked of it. */
function fakeBucket(objects: Record<string, string> = {}) {
  const calls: string[] = [];
  const bucket: SnapshotBucket = {
    async get(address) {
      calls.push(`get ${address.bucket} ${address.key}`);
      const body = objects[`${address.bucket}/${address.key}`];
      if (body === undefined) throw new Error("NoSuchKey");
      return body;
    },
    async put(address, body) {
      calls.push(`put ${address.bucket} ${address.key}`);
      objects[`${address.bucket}/${address.key}`] = body;
    },
  };
  return { bucket, calls, objects };
}

const refuseBucket = (): SnapshotBucket => {
  throw new Error("no bucket should be opened");
};

describe("parseBucketAddress", () => {
  it("splits an s3 address into its bucket and key", () => {
    expect(
      parseBucketAddress("s3://content-prod/snapshots/latest.json"),
    ).toEqual({
      bucket: "content-prod",
      key: "snapshots/latest.json",
    });
  });

  it("reads a version of the object when the address names one", () => {
    expect(
      parseBucketAddress(
        "s3://content-prod/snapshots/latest.json?versionId=abc.123",
      ),
    ).toEqual({
      bucket: "content-prod",
      key: "snapshots/latest.json",
      versionId: "abc.123",
    });
  });

  it("says a file path is not a bucket address", () => {
    expect(parseBucketAddress("/tmp/prod-content.json")).toBeUndefined();
    expect(parseBucketAddress("https://example.test/a.json")).toBeUndefined();
  });

  it("refuses an s3 address with no key", () => {
    expect(() => parseBucketAddress("s3://content-prod")).toThrow(
      "s3://<bucket>/<key>",
    );
    expect(() => parseBucketAddress("s3://content-prod/")).toThrow(
      "s3://<bucket>/<key>",
    );
  });
});

describe("readSnapshot", () => {
  it("reads an s3 address from the bucket", async () => {
    const { bucket, calls } = fakeBucket({
      "content-prod/snapshots/latest.json": '{"format":1}',
    });
    await expect(
      readSnapshot("s3://content-prod/snapshots/latest.json", () => bucket),
    ).resolves.toBe('{"format":1}');
    expect(calls).toEqual(["get content-prod snapshots/latest.json"]);
  });

  it("reads a path from the file system without opening a bucket", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "snapshot-")), "a.json");
    writeFileSync(file, '{"format":1}');
    await expect(readSnapshot(file, refuseBucket)).resolves.toBe(
      '{"format":1}',
    );
  });

  it("refuses plain http", async () => {
    await expect(
      readSnapshot("http://example.test/a.json", refuseBucket),
    ).rejects.toThrow("--from must use https");
  });
});

describe("writeSnapshot", () => {
  it("writes an s3 address to the bucket", async () => {
    const { bucket, objects } = fakeBucket();
    await writeSnapshot(
      "s3://content-prod/snapshots/latest.json",
      '{"format":1}\n',
      () => bucket,
    );
    expect(objects["content-prod/snapshots/latest.json"]).toBe(
      '{"format":1}\n',
    );
  });

  it("writes a path to the file system without opening a bucket", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "snapshot-")), "a.json");
    await writeSnapshot(file, '{"format":1}\n', refuseBucket);
    expect(readFileSync(file, "utf8")).toBe('{"format":1}\n');
  });
});
