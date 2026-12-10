/**
 * Local development only: a real editor session without Google (#3342).
 *
 * Inserts or reuses a verified employee in `auth_user`, gives them exactly the
 * roles `--as` names, and asks BetterAuth to mint and store a session, as the
 * e2e helper `createEmployeeSession` does. The API then admits the cookie
 * through the same session check as production. Prints the cookie and a line
 * to paste into the editor tab's console. Refuses NODE_ENV=production.
 *
 *   pnpm dev-session [--as editor|approver|admin]... [--email <address>]
 *
 * Roles follow production rules (ADR 0134): an admin is an email listed in
 * API_V2_ADMIN_EMAILS, and an approver can't approve their own change, so try
 * review with two sessions in two browser profiles.
 */

import { createHmac, randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { betterAuth } from "better-auth";
import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  betterAuthOptions,
  createBetterAuth,
} from "../src/adapters/better-auth";
import { PostgresRoles } from "../src/adapters/postgres-roles";
import { parseConfig } from "../src/config";
import { connect, createPool } from "../src/db";
import { GrantableRole } from "../src/modules/permissions";
import { Redacted } from "../src/modules/redacted";
import { authUser } from "../src/schema";
import { EditorAccess } from "../src/services/editor-access";

class Stop extends Error {}

const USAGE =
  "Usage: pnpm dev-session [--as editor|approver|admin]... [--email <address>]";

/** The command line's options; undefined when it names one this script doesn't take. */
function options() {
  try {
    return parseArgs({
      options: {
        as: { type: "string", multiple: true, default: ["editor"] },
        email: { type: "string" },
      },
    }).values;
  } catch {
    return undefined;
  }
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production")
    throw new Stop("dev-session is for local development: NODE_ENV=production");

  const args = z
    .object({
      as: z.array(GrantableRole).min(1),
      email: z
        .email()
        .transform((email) => email.toLowerCase())
        .optional(),
    })
    .safeParse(options());
  if (!args.success) throw new Stop(USAGE);
  const roles = [...new Set(args.data.as)];
  // One user per role set, and the admin .env.example lists for any set with admin.
  const email =
    args.data.email ??
    `${roles.includes("admin") ? "admin" : roles.toSorted().join("-")}@dev.localhost`;

  const parsed = parseConfig(process.env);
  if (!parsed.ok)
    throw new Stop(
      `${parsed.error.message}. ${parsed.error.reasons.join(" ")}`.trim(),
    );
  const config = parsed.value;
  // Only for an API and editor on this machine: refuses a .env copied from a deployed environment.
  // It can't tell a tunnelled database from a local one, since both are DB_HOST=localhost.
  for (const origin of [config.auth.apiOrigin, config.auth.editorOrigin])
    if (!["localhost", "127.0.0.1"].includes(new URL(origin).hostname))
      throw new Stop(
        `dev-session is for an API and editor on localhost, not ${origin}`,
      );
  // Admins come only from the allowlist, which grants admin and editor on every request.
  const listed = config.adminEmails.includes(email);
  if (roles.includes("admin") && !listed)
    throw new Stop(
      `Add ${email} to API_V2_ADMIN_EMAILS: an admin is someone that list names (ADR 0134).`,
    );
  if (!roles.includes("admin") && listed)
    throw new Stop(
      `${email} is in API_V2_ADMIN_EMAILS, so it would be an admin too. Use another --email, or --as admin.`,
    );
  const wanted = new Set<GrantableRole>(listed ? [...roles, "editor"] : roles);

  const created = createPool(config.database, console);
  if (!created.ok) throw new Stop(created.error.message);
  const pool = created.value;
  try {
    const connected = await connect(pool, config.database);
    if (!connected.ok) throw new Stop(connected.error.message);
    const db = connected.value;

    await db
      .insert(authUser)
      .values({
        id: randomUUID(),
        name: `Local ${roles.join(" and ")}`,
        email,
        emailVerified: true,
      })
      .onConflictDoUpdate({
        target: authUser.email,
        set: { emailVerified: true },
      });
    const [user] = await db
      .select({ id: authUser.id })
      .from(authUser)
      .where(eq(authUser.email, email));
    if (!user) throw new Stop(`No user has ${email}`);

    // As an admin would, so a reused user holds only what --as names now,
    // with any role given to the email before it signed in claimed first.
    const records = new PostgresRoles(db);
    const claimed = await records.claimWaiting(user.id, email);
    if (!claimed.ok) throw claimed.error;
    const held = await records.rolesOf(user.id);
    if (!held.ok) throw held.error;
    for (const role of held.value)
      if (!wanted.has(role)) {
        const revoked = await records.revoke(user.id, role);
        if (!revoked.ok) throw revoked.error;
      }
    for (const role of wanted) {
      const granted = await records.grant(user.id, role, null);
      if (!granted.ok) throw granted.error;
    }

    const context = await betterAuth(
      betterAuthOptions(db, config.auth, console),
    ).$context;
    const session = await context.internalAdapter.createSession(
      user.id,
      false,
      {},
      true,
    );
    const signature = createHmac("sha256", config.auth.secret.reveal())
      .update(session.token)
      .digest("base64");
    const cookie = `${context.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${signature}`)}`;

    // The API's own check, over this script's settings: the running API
    // admits the cookie when it has the same database, secret and URL.
    const access = new EditorAccess(
      await createBetterAuth(db, config.auth, console),
      records,
      config.adminEmails,
    );
    const employee = await access.requireEmployee(new Redacted(cookie));
    if (!employee.ok) throw new Stop(employee.error.message);

    const maxAge = Math.floor(
      (session.expiresAt.getTime() - Date.now()) / 1000,
    );
    const secure = config.auth.apiOrigin.startsWith("https://")
      ? "; secure"
      : "";
    console.log(
      [
        `Signed in ${email} as ${employee.value.roles.join(", ")} until ${session.expiresAt.toISOString()}.`,
        `Cookie: ${cookie}`,
        "",
        `Paste into the console of the editor's tab (${config.auth.editorOrigin}), then reload:`,
        `document.cookie = "${cookie}; path=/; max-age=${maxAge}; samesite=lax${secure}";`,
      ].join("\n"),
    );
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  // Driver errors can carry connection settings, so only the failure's tag.
  const tag =
    error instanceof Error && "_tag" in error ? ` (${String(error._tag)})` : "";
  console.error(
    error instanceof Stop
      ? error.message
      : `dev-session failed${tag}. Check the database settings, and start api_v2 once so it migrates.`,
  );
  process.exitCode = 1;
});
