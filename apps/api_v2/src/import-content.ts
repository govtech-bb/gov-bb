/**
 * Content import, the second half of copy-down:
 * `node dist/src/import-content.js --from <file, https url or s3://bucket/key> [--dry-run] [--expect <snapshot hash>] [--allow-deletes]`.
 *
 * Runs inside the deployed image with the API's database settings, in an
 * environment whose content is a copy (staging, sandbox). It makes this
 * database's content match the snapshot `export-content` wrote, and replaces
 * whatever was saved here: see `applyContent()`.
 *
 * It refuses unless `CONTENT_COPIED_FROM` names the snapshot's source. Prod
 * never sets that variable, so a copy cannot land on prod by mistake. It is
 * a guard against mistakes, not against someone who can start tasks in prod
 * with their own settings, or reach its database: they could write to it
 * without this command.
 */
import { parseArgs } from "node:util";
import { S3SnapshotBucket } from "./adapters/snapshot-bucket";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { parseCopyConfig } from "./config";
import {
  applyContent,
  ContentSnapshot,
  copyExitCode,
  snapshotHash,
} from "./content-copy";
import { connect, createPool } from "./db";
import { pendingMigrations } from "./migrate";
import { readSnapshot } from "./snapshot-store";

/** Only called for an `s3://` address. */
const s3Bucket = () => new S3SnapshotBucket();

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      from: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      expect: { type: "string" },
      "allow-deletes": { type: "boolean", default: false },
    },
  });
  if (!values.from) {
    console.error("--from <file, https url or s3://bucket/key> is required");
    process.exitCode = 1;
    return;
  }
  const parsed = parseCopyConfig(process.env);
  if (!parsed.ok) {
    // Field names only: the supplied values may be secrets.
    console.error(parsed.error.message, parsed.error.fields);
    process.exitCode = 1;
    return;
  }
  const config = parsed.value;
  if (config.contentCopiedFrom === undefined) {
    console.error(
      "CONTENT_COPIED_FROM is not set, so this environment's content is not a copy and nothing may replace it. Refusing.",
    );
    process.exitCode = 1;
    return;
  }

  let snapshot: ContentSnapshot;
  try {
    snapshot = ContentSnapshot.parse(
      JSON.parse(await readSnapshot(values.from, s3Bucket)),
    );
  } catch (error) {
    const why =
      error instanceof z.ZodError
        ? z.prettifyError(error)
        : error instanceof Error
          ? error.message
          : String(error);
    console.error(`Could not read the snapshot: ${why}`);
    process.exitCode = 1;
    return;
  }
  if (snapshot.source !== config.contentCopiedFrom) {
    console.error(
      `The snapshot is from ${snapshot.source}; this environment copies from ${config.contentCopiedFrom}. Refusing.`,
    );
    process.exitCode = 1;
    return;
  }
  // `--expect` ties a copy to the snapshot a dry run reported on: an export
  // can land between the two.
  const hash = snapshotHash(snapshot);
  if (values.expect !== undefined && values.expect !== hash) {
    console.error(
      `The snapshot is ${hash}, not ${values.expect}: it has changed since it was checked. Run a dry run again. Refusing.`,
    );
    process.exitCode = 1;
    return;
  }
  if (snapshot.pages.length === 0) {
    console.error(
      "The snapshot has no pages; applying it would delete every page here. Refusing.",
    );
    process.exitCode = 1;
    return;
  }

  // The copy holds the content tables against writes until it commits, so it
  // must never hang: each statement, lock waits included, gets a minute, and
  // the whole run nine minutes, inside the ten the workflow waits for it. Exiting drops the connection, and
  // Postgres then rolls back a transaction that had not committed.
  setTimeout(() => {
    console.error(
      "The copy did not finish in 9 minutes. Stopping; a copy that had not committed is rolled back.",
    );
    process.exit(1);
  }, 9 * 60_000).unref();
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
    const db = connected.value;
    // Never migrate here. This task's image can be newer than the API that
    // is serving (a deploy that was rolled back), and the API migrates its
    // own database when it starts.
    const pending = await pendingMigrations(pool);
    if (pending.length > 0) {
      console.error(
        `This database is behind this build by ${pending.length} migration(s): ${pending.join(", ")}. The API applies them when it starts, so deploy first. Refusing.`,
      );
      process.exitCode = 1;
      return;
    }

    const target = await db.execute(
      sql`select current_database() as database, inet_server_addr()::text as host`,
    );
    const { database, host } = z
      .object({ database: z.string(), host: z.string().nullable() })
      .parse(target.rows[0]);
    console.log(`database: ${database} host: ${host ?? "local socket"}`);

    // A copy that would remove more than a tenth of the pages here is more
    // likely a bad export than an intended change, so it has to be allowed.
    const report = await applyContent(db, snapshot, {
      dryRun: values["dry-run"],
      ...(values["allow-deletes"] ? {} : { maxPageDeleteShare: 0.1 }),
    });
    console.log(
      JSON.stringify({
        mode: values["dry-run"] ? "dry-run" : "copy",
        ...report,
      }),
    );
    if (report.over_delete_limit) {
      console.error(
        `A copy would delete ${report.pages.deleted} pages here, more than a tenth of them. It will refuse unless it is run with --allow-deletes.`,
      );
    }
    if (copyExitCode(report) !== 0) {
      console.error(
        `The copy was applied, but some of it was left out. Records that did not fit this environment's collection fields, left as they were: ${report.records_refused.join(", ") || "none"}. Collections whose definition was not accepted: ${report.collections_skipped.join(", ") || "none"}.`,
      );
      process.exitCode = copyExitCode(report);
    }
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
