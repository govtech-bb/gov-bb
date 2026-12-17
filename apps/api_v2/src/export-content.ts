/**
 * Content export, the first half of copy-down:
 * `node dist/src/export-content.js --name <environment> [--out <file or s3://bucket/key>] [--no-drafts | --public-only]`.
 *
 * Runs inside the deployed image with the API's database settings, as
 * `import-estate` does, in the environment where content is written (prod).
 * It only reads. The snapshot is the environment's live categories, pages,
 * redirects and collection records; `import-content` applies it to an
 * environment that copies from this one. Without `--out` the snapshot goes
 * to stdout and the summary line to stderr.
 */
import { parseArgs } from "node:util";
import { S3SnapshotBucket } from "./adapters/snapshot-bucket";
import { parseCopyConfig } from "./config";
import { exportContent, snapshotHash } from "./content-copy";
import { connect, createPool } from "./db";
import { pendingMigrations } from "./migrate";
import { writeSnapshot } from "./snapshot-store";

/** Only called for an `s3://` address. */
const s3Bucket = () => new S3SnapshotBucket();

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      name: { type: "string" },
      out: { type: "string" },
      "no-drafts": { type: "boolean", default: false },
      "public-only": { type: "boolean", default: false },
    },
  });
  if (!values.name) {
    console.error(
      "--name <environment> is required: the snapshot records where it came from, and import-content checks it",
    );
    process.exitCode = 1;
    return;
  }
  const leaveOut = values["public-only"]
    ? "unpublished"
    : values["no-drafts"]
      ? "drafts"
      : undefined;
  const parsed = parseCopyConfig(process.env);
  if (!parsed.ok) {
    // Field names only: the supplied values may be secrets.
    console.error(parsed.error.message, parsed.error.fields);
    process.exitCode = 1;
    return;
  }
  const config = parsed.value;
  if (config.contentCopiedFrom !== undefined) {
    console.error(
      `This environment's content is a copy of ${config.contentCopiedFrom}'s (CONTENT_COPIED_FROM); export from there instead.`,
    );
    process.exitCode = 1;
    return;
  }

  // Deployed, stdout is the task's log: the snapshot does not belong there.
  if (config.database.production && !values.out) {
    console.error("--out <file or s3://bucket/key> is required in production");
    process.exitCode = 1;
    return;
  }
  const created = createPool(config.database, console, {
    queryTimeoutMs: 60_000,
  });
  if (!created.ok) {
    console.error(created.error.message);
    process.exitCode = 1;
    return;
  }
  const pool = created.value;
  try {
    const connected = await connect(pool, config.database);
    if (!connected.ok) {
      console.error(connected.error.message);
      process.exitCode = 1;
      return;
    }
    // A build newer than the database would read a schema it does not know.
    const pending = await pendingMigrations(pool);
    if (pending.length > 0) {
      console.error(
        `This database is behind this build by ${pending.length} migration(s): ${pending.join(", ")}. The API applies them when it starts, so deploy first. Refusing.`,
      );
      process.exitCode = 1;
      return;
    }
    const snapshot = await exportContent(connected.value, {
      name: values.name,
      ...(leaveOut ? { leaveOut } : {}),
    });
    const json = `${JSON.stringify(snapshot)}\n`;
    if (values.out) await writeSnapshot(values.out, json, s3Bucket);
    else process.stdout.write(json);
    console.error(
      JSON.stringify({
        mode: "export",
        source: snapshot.source,
        exported_at: snapshot.exported_at,
        snapshot: snapshotHash(snapshot),
        left_out: leaveOut ?? "nothing",
        categories: snapshot.categories.length,
        pages: snapshot.pages.length,
        redirects: snapshot.redirects.length,
        collections: snapshot.collections.length,
        records: snapshot.collections.reduce((n, c) => n + c.records.length, 0),
        bytes: Buffer.byteLength(json),
      }),
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
