/**
 * import-form-maintenance (#4039) against real Postgres: an environment's
 * `form_disabled` rows become the stored forms' maintenance flags (#4035).
 */

import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { importFormMaintenance } from "./form-maintenance";
import { importFormRecipes } from "./form-recipes";
import type { ServiceStatus } from "./modules/service-status";
import { forms } from "./schema";
import { createTestDb, type TestDb } from "./test-db";

const recipe = (formId: string) => ({
  formId,
  text: JSON.stringify({ formId, title: formId }),
});

describe("importFormMaintenance", () => {
  let testDb: TestDb;

  beforeEach(async () => {
    testDb = await createTestDb();
    await importFormRecipes(testDb.db, [
      recipe("permit"),
      recipe("licence"),
      recipe("zoning"),
    ]);
  });

  afterEach(async () => {
    await testDb.close();
  });

  const flags = async () =>
    Object.fromEntries(
      (
        await testDb.db
          .select({ formId: forms.formId, flag: forms.underMaintenance })
          .from(forms)
      ).map((row) => [row.formId, row.flag]),
    );
  const formEvents = async () =>
    (
      await testDb.db.execute<{ count: number }>(
        sql`select count(*)::int as count from change_events where entity_kind = 'form'`,
      )
    ).rows[0]!.count;
  const flag = (formId: string) =>
    testDb.db
      .update(forms)
      .set({ underMaintenance: true })
      .where(eq(forms.formId, formId));

  const STATUSES = new Map<string, ServiceStatus>([
    ["permit", "form_disabled"],
    ["licence", "enabled"],
    ["zoning", "disabled"],
    ["retired-form", "form_disabled"],
  ]);

  it("flags every stored form whose row is form_disabled, and names a row with no stored form", async () => {
    expect(
      await importFormMaintenance(testDb.db, STATUSES, { dryRun: false }),
    ).toEqual({
      flagged: ["permit"],
      alreadyFlagged: [],
      noStoredForm: ["retired-form"],
    });
    expect(await flags()).toEqual({
      permit: true,
      licence: false,
      zoning: false,
    });
  });

  it("never clears a flag", async () => {
    await flag("licence");
    await flag("zoning");

    await importFormMaintenance(testDb.db, new Map([["licence", "enabled"]]), {
      dryRun: false,
    });

    expect(await flags()).toEqual({
      permit: false,
      licence: true,
      zoning: true,
    });
  });

  it("writes nothing in a dry run, and reports what a run would do", async () => {
    const events = await formEvents();

    expect(
      await importFormMaintenance(testDb.db, STATUSES, { dryRun: true }),
    ).toEqual({
      flagged: ["permit"],
      alreadyFlagged: [],
      noStoredForm: ["retired-form"],
    });
    expect(await flags()).toEqual({
      permit: false,
      licence: false,
      zoning: false,
    });
    expect(await formEvents()).toBe(events);
  });

  it("records each flag it sets as a form event, and changes nothing on a second run", async () => {
    const before = await formEvents();
    await importFormMaintenance(testDb.db, STATUSES, { dryRun: false });
    const afterFirst = await formEvents();

    expect(
      await importFormMaintenance(testDb.db, STATUSES, { dryRun: false }),
    ).toEqual({
      flagged: [],
      alreadyFlagged: ["permit"],
      noStoredForm: ["retired-form"],
    });
    expect(afterFirst).toBe(before + 1);
    expect(await formEvents()).toBe(afterFirst);
  });

  it("lists each group in form id order", async () => {
    await importFormRecipes(testDb.db, [
      recipe("permit"),
      recipe("licence"),
      recipe("zoning"),
      recipe("a-form"),
    ]);

    const report = await importFormMaintenance(
      testDb.db,
      new Map([
        ["zoning", "form_disabled"],
        ["z-gone", "form_disabled"],
        ["a-form", "form_disabled"],
        ["a-gone", "form_disabled"],
      ]),
      { dryRun: false },
    );

    expect(report.flagged).toEqual(["a-form", "zoning"]);
    expect(report.noStoredForm).toEqual(["a-gone", "z-gone"]);
  });
});
