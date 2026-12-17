/**
 * GET /forms/:formId and PUT /forms/:formId/maintenance (#4036) against real
 * Postgres: any signed-in employee reads whether a form is down for
 * maintenance, and only an approver takes it down or brings it back.
 */

import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { importFormRecipes } from "./form-recipes";
import { UserId, type Employee } from "./modules/auth";
import {
  createTestApp,
  createTestDb,
  registerEmployees,
  requestAs,
  sessionsFor,
  TEST_EDITOR,
  TEST_HTTP_CONFIG,
  type TestDb,
} from "./test-db";

const FORM_ID = "renew-a-licence";
const RECIPE = '{"formId":"renew-a-licence","title":"Renew a licence"}\n';

const APPROVER: Employee = {
  id: UserId.parse("approver-test"),
  email: "approver@govtech.bb",
  name: "Test approver",
  roles: ["approver"],
};
/** A signed-in employee with no role but the default one. */
const READER: Employee = {
  id: UserId.parse("reader-test"),
  email: "reader@govtech.bb",
  name: "Test reader",
  roles: [],
};

let testDb: TestDb;
let app: FastifyInstance;

beforeEach(async () => {
  testDb = await createTestDb();
  await registerEmployees(testDb.db, [APPROVER, READER]);
  await importFormRecipes(testDb.db, [{ formId: FORM_ID, text: RECIPE }]);
  app = await createTestApp(testDb.db, {
    sessions: sessionsFor([APPROVER, READER, TEST_EDITOR]),
  });
});

afterEach(async () => {
  await app.close();
  await testDb.close();
});

const read = (employee: Employee, formId = FORM_ID) =>
  requestAs(app, employee, { url: `/forms/${formId}` });

const setMaintenance = (
  employee: Employee,
  underMaintenance: boolean,
  formId = FORM_ID,
) =>
  requestAs(app, employee, {
    method: "PUT",
    url: `/forms/${formId}/maintenance`,
    payload: { under_maintenance: underMaintenance },
  });

/** The stored form, and every change recorded against it after its import. */
const stored = async () => {
  const [form] = (
    await testDb.db.execute<{
      under_maintenance: boolean;
      recipe_sha256: string;
    }>(
      sql`select under_maintenance, recipe_sha256 from forms where form_id = ${FORM_ID}`,
    )
  ).rows;
  const events = (
    await testDb.db.execute<{ action: string; actor: string; flag: boolean }>(
      sql`select action, actor, (snapshot->>'under_maintenance')::boolean as flag
          from change_events
          where entity_kind = 'form' and actor <> 'system'
          order by event_order`,
    )
  ).rows;
  if (!form) throw new Error(`No stored form ${FORM_ID}`);
  return { form, events };
};

describe("GET /forms/:formId", () => {
  it("says whether the form is down for maintenance, to an employee with no role but the default one", async () => {
    const response = await read(READER);

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toEqual({
      form_id: FORM_ID,
      under_maintenance: false,
    });
  });

  it("answers 404 for a form api_v2 doesn't have", async () => {
    const response = await read(READER, "no-such-form");

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: "not_found" });
  });

  it("needs a signed-in employee", async () => {
    const response = await app.inject({
      url: `/forms/${FORM_ID}`,
      headers: { origin: TEST_HTTP_CONFIG.editorOrigin },
    });

    expect(response.statusCode).toBe(401);
  });
});

describe("PUT /forms/:formId/maintenance", () => {
  it("lets an approver take a form down and bring it back, recorded against them, without changing the recipe", async () => {
    const before = await stored();

    const down = await setMaintenance(APPROVER, true);

    expect(down.statusCode).toBe(200);
    expect(down.json()).toEqual({ form_id: FORM_ID, under_maintenance: true });
    expect((await read(READER)).json().under_maintenance).toBe(true);

    const back = await setMaintenance(APPROVER, false);

    expect(back.statusCode).toBe(200);
    expect(back.json()).toEqual({ form_id: FORM_ID, under_maintenance: false });
    expect((await read(READER)).json().under_maintenance).toBe(false);
    const after = await stored();
    expect(after.form.recipe_sha256).toBe(before.form.recipe_sha256);
    expect(after.events).toEqual([
      { action: "updated", actor: APPROVER.id, flag: true },
      { action: "updated", actor: APPROVER.id, flag: false },
    ]);
  });

  it("records nothing when the form already has the flag", async () => {
    const response = await setMaintenance(APPROVER, false);

    expect(response.statusCode).toBe(200);
    expect((await stored()).events).toEqual([]);
  });

  it.each([
    ["an editor", TEST_EDITOR],
    ["an employee with no role but the default one", READER],
  ])("refuses %s, and changes nothing", async (_name, employee) => {
    const before = await stored();

    const response = await setMaintenance(employee, true);

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({
      error: "forbidden",
      message:
        "You don't have permission to take a form down for maintenance and bring it back. Ask an admin for the approver role.",
    });
    expect(await stored()).toEqual(before);
  });

  it("answers 404 for a form api_v2 doesn't have, and changes nothing", async () => {
    const before = await stored();

    const response = await setMaintenance(APPROVER, true, "no-such-form");

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: "not_found" });
    expect(await stored()).toEqual(before);
  });

  it("refuses a request from another origin, as every editor write does", async () => {
    const response = await requestAs(app, APPROVER, {
      method: "PUT",
      url: `/forms/${FORM_ID}/maintenance`,
      payload: { under_maintenance: true },
      headers: { origin: "https://elsewhere.example" },
    });

    expect(response.statusCode).toBe(403);
    expect((await stored()).form.under_maintenance).toBe(false);
  });
});
