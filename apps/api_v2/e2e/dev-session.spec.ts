/**
 * `pnpm dev-session` (#3342): a local session the running API admits through
 * its own session check, with the roles `--as` names and no others.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AUTH_ENV,
  DB,
  HAS_DATABASE,
  createScratchDatabase,
  databaseQuery,
  dropScratchDatabase,
  runScript,
  startServer,
  type Server,
} from "./support";

describe.skipIf(!HAS_DATABASE)("dev-session", () => {
  let database: string;
  let server: Server;

  beforeAll(async () => {
    database = await createScratchDatabase();
    // The server migrates the database the script writes to.
    server = await startServer({ DB_NAME: database });
  });
  afterAll(async () => {
    await server?.stop();
    if (database) await dropScratchDatabase(database);
  });

  const run = (args: string[], env: Record<string, string> = {}) =>
    runScript("scripts/dev-session.ts", args, {
      ...AUTH_ENV,
      BETTER_AUTH_URL: server.url,
      DB_HOST: DB.host,
      DB_PORT: String(DB.port),
      DB_USERNAME: DB.user,
      DB_PASSWORD: DB.password,
      DB_NAME: database,
      ...env,
    });
  const cookieOf = (stdout: string) =>
    /^Cookie: (.+)$/m.exec(stdout)?.[1] ??
    expect.unreachable(`Expected a cookie in: ${stdout}`);
  const me = async (cookie: string) => {
    const response = await fetch(`${server.url}/editor/me`, {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    return (await response.json()) as { id: string; roles: string[] };
  };

  it("prints a session the API admits for reads and writes, recorded against its user", async () => {
    const signedIn = await run([]);
    expect(signedIn.code, signedIn.output).toBe(0);
    expect(signedIn.stdout).toContain('document.cookie = "');
    const cookie = cookieOf(signedIn.stdout);
    const editor = await me(cookie);
    expect(editor.roles).toEqual(["reader", "editor"]);

    const created = await fetch(`${server.url}/pages`, {
      method: "POST",
      headers: {
        cookie,
        origin: AUTH_ENV.EDITOR_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        url: "/dev-session/draft",
        title: "A local draft",
        body_markdown: "Written with a dev session.",
        visibility: "draft",
      }),
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    expect(
      await databaseQuery(
        database,
        "select actor from change_events where entity_id = $1",
        [id],
      ),
    ).toEqual([{ actor: editor.id }]);
  });

  it("gives a reused user only the roles --as names", async () => {
    const both = await run([
      "--as",
      "editor",
      "--as",
      "approver",
      "--email",
      "both@govtech.bb",
    ]);
    expect(both.code, both.output).toBe(0);
    expect((await me(cookieOf(both.stdout))).roles).toEqual([
      "reader",
      "approver",
      "editor",
    ]);

    // A role given to the email before it signed in is claimed, then reset too.
    const { id } = await me(cookieOf(both.stdout));
    await databaseQuery(
      database,
      "insert into waiting_roles (email, role, granted_by) values ($1, 'admin', $2)",
      ["both@govtech.bb", id],
    );
    const approver = await run([
      "--as",
      "approver",
      "--email",
      "both@govtech.bb",
    ]);
    expect(approver.code, approver.output).toBe(0);
    expect((await me(cookieOf(approver.stdout))).roles).toEqual([
      "reader",
      "approver",
    ]);
  });

  it("makes an admin only of an email API_V2_ADMIN_EMAILS lists", async () => {
    const unlisted = await run(["--as", "admin"]);
    expect(unlisted.code).toBe(1);
    expect(unlisted.output).toContain("API_V2_ADMIN_EMAILS");

    const listedAsEditor = await run(["--email", AUTH_ENV.API_V2_ADMIN_EMAILS]);
    expect(listedAsEditor.code).toBe(1);

    const admin = await run([
      "--as",
      "admin",
      "--email",
      AUTH_ENV.API_V2_ADMIN_EMAILS,
    ]);
    expect(admin.code, admin.output).toBe(0);
    expect((await me(cookieOf(admin.stdout))).roles).toEqual([
      "reader",
      "admin",
      "editor",
    ]);
  });

  it("refuses an API or editor that isn't on this machine", async () => {
    const remote = await run([], { EDITOR_ORIGIN: "https://editor.example" });
    expect(remote.code).toBe(1);
    expect(remote.output).toContain("localhost");
  });

  it("refuses to run in production", async () => {
    const before = await databaseQuery(
      database,
      "select count(*)::int as n from auth_session",
    );
    const refused = await run([], { NODE_ENV: "production" });
    expect(refused.code).toBe(1);
    expect(refused.output).toContain("NODE_ENV=production");
    expect(
      await databaseQuery(
        database,
        "select count(*)::int as n from auth_session",
      ),
    ).toEqual(before);
  });
});
