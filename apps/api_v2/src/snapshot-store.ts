/**
 * Where a content snapshot is kept between `export-content` and
 * `import-content`: a file, an https address (read only), or a bucket
 * (`s3://<bucket>/<key>`). Deployed, prod's export writes to a bucket that
 * staging and sandbox may only read (ADR 0147).
 */
import { readFileSync, writeFileSync } from "node:fs";

/** `versionId` reads one earlier version of the object; writes ignore it. */
export type BucketAddress = { bucket: string; key: string; versionId?: string };

/** The two things copy-down asks of a bucket. */
export type SnapshotBucket = {
  get(address: BucketAddress): Promise<string>;
  put(address: BucketAddress, body: string): Promise<void>;
};

/**
 * The bucket and key of an `s3://` address, or undefined for anything else.
 * Throws on an `s3://` address that names no key.
 */
export function parseBucketAddress(address: string): BucketAddress | undefined {
  if (!address.startsWith("s3://")) return undefined;
  const match = /^s3:\/\/([^/]+)\/([^?]+)(?:\?versionId=(.+))?$/.exec(address);
  if (!match?.[1] || !match[2]) {
    throw new Error(
      `${address}: expected s3://<bucket>/<key> or s3://<bucket>/<key>?versionId=<id>`,
    );
  }
  return {
    bucket: match[1],
    key: match[2],
    ...(match[3] ? { versionId: match[3] } : {}),
  };
}

/**
 * The snapshot's text. `bucket` is only called for an `s3://` address, so a
 * local run never builds an S3 client.
 */
export async function readSnapshot(
  from: string,
  bucket: () => SnapshotBucket,
): Promise<string> {
  const address = parseBucketAddress(from);
  if (address) return bucket().get(address);
  if (!/^https?:\/\//.test(from)) return readFileSync(from, "utf8");
  if (!from.startsWith("https://")) throw new Error("--from must use https");
  const response = await fetch(from, { signal: AbortSignal.timeout(60_000) });
  // The url may carry a signature, so it is never printed.
  if (!response.ok) throw new Error(`snapshot: HTTP ${response.status}`);
  return response.text();
}

/** Writes the snapshot to a file or a bucket. */
export async function writeSnapshot(
  out: string,
  json: string,
  bucket: () => SnapshotBucket,
): Promise<void> {
  const address = parseBucketAddress(out);
  if (address) await bucket().put(address, json);
  else writeFileSync(out, json);
}
