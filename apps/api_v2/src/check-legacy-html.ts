/**
 * Raw HTML check (#4312): `node dist/src/check-legacy-html.js [--json]`.
 *
 * Runs inside the deployed image with the API's own configuration, as
 * `import-estate` does, and only reads. It lists every live page body and
 * revision that can still be published that holds raw HTML, so the pages can be re-saved in
 * the editor (#4313) before landing escapes HTML (#3609).
 *
 * Exit code: 0 when there is none, 1 when there is some, 2 when it can't read.
 */
import { parseArgs } from "node:util";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { parseConfig } from "./config";
import { connect, createPool } from "./db";
import { listLegacyHtml, report } from "./legacy-html";

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { json: { type: "boolean", default: false } },
  });
  const parsed = parseConfig(process.env);
  if (!parsed.ok) {
    // Field names only: the supplied values may be secrets.
    console.error(parsed.error.message, parsed.error.fields);
    process.exitCode = 2;
    return;
  }
  const config = parsed.value;

  const created = createPool(config.database, console);
  if (!created.ok) {
    console.error(created.error.message);
    process.exitCode = 2;
    return;
  }
  const pool = created.value;
  try {
    const connected = await connect(pool, config.database);
    if (!connected.ok) {
      console.error(connected.error.message);
      process.exitCode = 2;
      return;
    }
    const db = connected.value;
    const target = await db.execute(
      sql`select current_database() as database, host(inet_server_addr()) as host`,
    );
    const { database, host } = z
      .object({ database: z.string(), host: z.string().nullable() })
      .parse(target.rows[0]);
    // stderr, so `--json` leaves stdout parseable.
    console.error(`database: ${database} host: ${host ?? "local socket"}`);

    const { out, code } = report(await listLegacyHtml(db), values);
    for (const line of out) console.log(line);
    process.exitCode = code;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
