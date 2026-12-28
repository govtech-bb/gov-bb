/**
 * The content snapshot's bucket on S3 (ADR 0147). Credentials and region come
 * from the SDK's default chain: the ECS task role when deployed. The task's
 * role decides what it may do: prod's may only write the snapshot, and
 * staging's and sandbox's may only read it.
 */
import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import type { BucketAddress, SnapshotBucket } from "../snapshot-store";

export class S3SnapshotBucket implements SnapshotBucket {
  private readonly client: S3Client;

  /** `options` is for tests; deployed, the defaults find everything. */
  constructor(options: S3ClientConfig = {}) {
    this.client = new S3Client({
      maxAttempts: 3,
      requestHandler: { connectionTimeout: 5_000, requestTimeout: 60_000 },
      ...options,
    });
  }

  async get({ bucket, key, versionId }: BucketAddress): Promise<string> {
    const object = await this.client.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        ...(versionId ? { VersionId: versionId } : {}),
      }),
    );
    if (!object.Body) throw new Error(`s3://${bucket}/${key} is empty`);
    return object.Body.transformToString("utf8");
  }

  async put({ bucket, key }: BucketAddress, body: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: "application/json",
      }),
    );
  }
}
