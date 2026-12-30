import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ESTATE } from "../src/seed-data";
import {
  DB,
  HAS_DATABASE,
  createScratchDatabase,
  databaseQuery,
  dropScratchDatabase,
  runToExit,
  startServer,
} from "./support";

/** The built `import-pages` (#4554) against a database the built server has migrated. */
describe.skipIf(!HAS_DATABASE)("import-pages", () => {
  let database: string;
  const changed = ESTATE.pages.find((page) => page.parent === null)!;

  beforeAll(async () => {
    database = await createScratchDatabase();
    await (await startServer({ DB_NAME: database })).stop();
    // One page the estate would replace; every other page is missing.
    await databaseQuery(
      database,
      `insert into content_pages (url, slug, title, body_markdown)
       values ($1, 'changed', 'Changed here', 'Changed here.')`,
      [changed.url],
    );
  }, 60_000);

  afterAll(async () => {
    if (database) await dropScratchDatabase(database);
  });

  const run = (env: Record<string, string> = {}, args: string[] = []) =>
    runToExit(
      {
        DB_HOST: DB.host,
        DB_PORT: String(DB.port),
        DB_USERNAME: DB.user,
        DB_PASSWORD: DB.password,
        DB_NAME: database,
        ...env,
      },
      { script: "import-pages.js", args },
    );
  const titles = () =>
    databaseQuery(database, "select url, title from content_pages");
  const untouched = [{ url: changed.url, title: "Changed here" }];

  it("refuses where CONTENT_COPIED_FROM is not set, as in prod, and writes nothing", async () => {
    const refused = await run();

    expect(refused.code, refused.output).toBe(1);
    expect(refused.output).toContain("CONTENT_COPIED_FROM is not set");
    expect(await titles()).toEqual(untouched);
  });

  it("writes nothing on a dry run, then writes the build's pages", async () => {
    const copy = { CONTENT_COPIED_FROM: "prod" };
    const dry = await run(copy, ["--dry-run"]);

    expect(dry.code, dry.output).toBe(0);
    expect(dry.output).toContain('"mode":"dry-run"');
    expect(await titles()).toEqual(untouched);

    const real = await run(copy);

    expect(real.code, real.output).toBe(0);
    expect(real.output).toContain('"mode":"import"');
    const stored = await titles();
    expect(stored).toHaveLength(ESTATE.pages.length);
    expect(stored).toContainEqual({ url: changed.url, title: changed.title });
  });
});
