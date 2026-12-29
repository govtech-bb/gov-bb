/**
 * Page import: `node dist/src/import-pages.js [--dry-run]`.
 *
 * Runs inside the deployed image with the API's database settings, in
 * sandbox and staging only, and writes this build's markdown estate over the
 * pages stored there: see `importPages()`. `--dry-run` prints the same
 * report and writes nothing.
 *
 * It refuses unless `CONTENT_COPIED_FROM` is set, as `import-content` does.
 * Prod never sets that variable, so prod's content cannot be replaced by
 * mistake.
 */
import { parseArgs } from "node:util";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { parseCopyConfig } from "./config";
import { refuseImportInto } from "./content-copy";
import { connect, createPool } from "./db";
import { pendingMigrations } from "./migrate";
import { importPages } from "./page-import";

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { "dry-run": { type: "boolean", default: false } },
  });
  const parsed = parseCopyConfig(process.env);
  if (!parsed.ok) {
    // Field names only: the supplied values may be secrets.
    console.error(parsed.error.message, parsed.error.fields);
    process.exitCode = 1;
    return;
  }
  const config = parsed.value;
  const refusal = refuseImportInto(config);
  if (refusal !== undefined) {
    console.error(refusal);
    process.exitCode = 1;
    return;
  }

  // The import holds the content tables against writes until it commits, so
  // no statement, lock waits included, may take more than a minute.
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
    // Never migrate here: the API does that when it starts.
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

    const report = await importPages(db, { dryRun: values["dry-run"] });
    console.log(
      JSON.stringify({
        mode: values["dry-run"] ? "dry-run" : "import",
        ...report,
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
