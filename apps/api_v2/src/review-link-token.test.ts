/**
 * The review link's token (#4335): an editor copies a link to a public page's
 * open change for an MDA reviewer, so the editor's reads of that change carry
 * the site's preview token. Nothing else does.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Database } from "./db";
import { UserId, type Employee } from "./modules/auth";
import { Redacted } from "./modules/redacted";
import {
  PageDocument,
  withDefaults,
  type EditorPage,
  type PageId,
} from "./modules/page";
import { categories } from "./schema";
import {
  aPage,
  createTestApp,
  createTestDb,
  createTestServices,
  expectOk,
  registerEmployees,
  requestAs,
  SELF_APPROVAL,
  sessionsFor,
  TEST_EDITOR,
  TEST_EMPLOYEE,
} from "./test-db";

/** A placeholder, never a real secret. */
const SECRET = "review-link-test-token";

/** Signed in, but holding no role: they can still open any page. */
const NO_ROLES: Employee = {
  id: UserId.parse("reader-test"),
  email: "reader@govtech.bb",
  name: "Test employee without roles",
  roles: [],
};

let db: Database;
let close: () => Promise<void>;
let services: ReturnType<typeof createTestServices>;
let app: FastifyInstance;

const appWith = async (previewSecret?: string) => {
  const built = await createTestApp(db, {
    sessions: sessionsFor([TEST_EMPLOYEE, TEST_EDITOR, NO_ROLES]),
    ...(previewSecret ? { previewSecret: new Redacted(previewSecret) } : {}),
  });
  await built.ready();
  return built;
};

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  services = createTestServices(db, SELF_APPROVAL);
  await registerEmployees(db, [NO_ROLES]);
  app = await appWith(SECRET);
});

afterEach(async () => {
  await app.close();
  await close();
});

const URL = "/money-financial-support/calculate-severance-pay";

/** A public page in a category, so the site lists it too. */
const livePage = async () => {
  const [category] = await db
    .insert(categories)
    .values({ slug: "money-financial-support", title: "Money" })
    .returning();
  const page = expectOk(
    await services.editing.create(
      aPage({ url: URL, category_id: category?.id }),
      TEST_EMPLOYEE,
    ),
  );
  return { ...PageDocument.parse(page), version: page.version };
};

/** An editor's save that opens a draft revision of the live page. */
const draftOf = async (page: { id: string; version: number }) => {
  const response = await requestAs(app, TEST_EDITOR, {
    method: "PUT",
    url: `/pages/${page.id}`,
    payload: {
      ...withDefaults(aPage({ url: URL, title: "Severance pay, updated" })),
      expected_version: page.version,
    },
  });
  expect(response.statusCode).toBe(200);
  return response;
};

const submitted = async (page: { id: PageId; version: number }) => {
  const draft = (await draftOf(page)).json<EditorPage>();
  return expectOk(
    await services.editing.submit(page.id, draft.version, TEST_EDITOR),
  );
};

const open = (id: string, as: Employee = NO_ROLES) =>
  requestAs(app, as, { url: `/pages/${id}` });

const revision = (id: string, as: Employee = NO_ROLES) =>
  requestAs(app, as, { url: `/pages/${id}/revision` });

describe("an editor's read of a page with an open change", () => {
  it("carries the preview token while the change is a draft", async () => {
    const page = await livePage();
    const saved = await draftOf(page);

    // The save's answer replaces the editor's copy, so it carries it too.
    expect(saved.json().pending_revision).toEqual({
      status: "draft",
      comment: null,
      preview_token: SECRET,
    });
    const opened = await open(page.id);
    expect(opened.statusCode).toBe(200);
    expect(opened.headers["cache-control"]).toBe("no-store");
    expect(opened.json().pending_revision).toEqual({
      status: "draft",
      comment: null,
      preview_token: SECRET,
    });
    const read = await revision(page.id);
    expect(read.headers["cache-control"]).toBe("no-store");
    expect(read.json()).toMatchObject({
      status: "draft",
      preview_token: SECRET,
    });
  });

  it("carries the preview token while the change waits for review", async () => {
    const page = await livePage();
    await draftOf(page);
    const opened = (await open(page.id, TEST_EDITOR)).json<EditorPage>();

    const response = await requestAs(app, TEST_EDITOR, {
      method: "POST",
      url: `/pages/${page.id}/revision/submit`,
      payload: { expected_version: opened.version },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: "submitted",
      preview_token: SECRET,
    });
    expect((await open(page.id)).json().pending_revision).toEqual({
      status: "submitted",
      comment: null,
      preview_token: SECRET,
    });
    expect((await revision(page.id)).json()).toMatchObject({
      status: "submitted",
      preview_token: SECRET,
    });
  });

  it("carries it on a restore into the open change, and not once the change is published or discarded", async () => {
    const page = await livePage();
    const waiting = await submitted(page);
    const published = await requestAs(app, TEST_EMPLOYEE, {
      method: "POST",
      url: `/pages/${page.id}/revision/publish`,
      payload: { expected_version: waiting.version },
    });
    expect(published.statusCode).toBe(200);
    expect(published.body).not.toContain(SECRET);

    // Restoring the page as it was created opens a new change.
    const restored = await requestAs(app, TEST_EDITOR, {
      method: "POST",
      url: `/pages/${page.id}/history/1/restore`,
      payload: { expected_version: published.json().version },
    });
    expect(restored.statusCode).toBe(200);
    expect(restored.json().pending_revision).toEqual({
      status: "draft",
      comment: null,
      preview_token: SECRET,
    });

    const discarded = await requestAs(app, TEST_EDITOR, {
      method: "POST",
      url: `/pages/${page.id}/revision/discard`,
      payload: { expected_version: restored.json().version },
    });
    expect(discarded.statusCode).toBe(200);
    expect(discarded.json().pending_revision).toBeNull();
    expect(discarded.body).not.toContain(SECRET);
  });
});

describe("the preview token is left out", () => {
  it("when the page has no open change", async () => {
    const page = await livePage();

    const response = await open(page.id);

    expect(response.statusCode).toBe(200);
    expect(response.json().pending_revision).toBeNull();
    expect(response.body).not.toContain(SECRET);
  });

  it("when the change was rejected", async () => {
    const page = await livePage();
    const waiting = await submitted(page);
    const decided = await requestAs(app, TEST_EMPLOYEE, {
      method: "POST",
      url: `/pages/${page.id}/revision/reject`,
      payload: { expected_version: waiting.version, comment: "Check the fee" },
    });
    expect(decided.statusCode).toBe(200);
    expect(decided.json().status).toBe("rejected");
    expect(decided.body).not.toContain(SECRET);

    const opened = await open(page.id);
    expect(opened.json().pending_revision).toEqual({
      status: "rejected",
      comment: "Check the fee",
    });
    const read = await revision(page.id);
    expect(read.json().status).toBe("rejected");
    expect(read.json()).not.toHaveProperty("preview_token");
  });

  it("when no preview secret is set", async () => {
    await app.close();
    app = await appWith();
    const page = await livePage();

    const saved = await draftOf(page);

    expect(saved.json().pending_revision).toEqual({
      status: "draft",
      comment: null,
    });
    expect((await open(page.id)).json().pending_revision).toEqual({
      status: "draft",
      comment: null,
    });
    expect((await revision(page.id)).json()).not.toHaveProperty(
      "preview_token",
    );
  });

  it("without a session", async () => {
    const page = await livePage();
    await draftOf(page);

    for (const url of [`/pages/${page.id}`, `/pages/${page.id}/revision`]) {
      const response = await app.inject({ url });
      expect(response.statusCode).toBe(401);
      expect(response.body).not.toContain(SECRET);
    }
  });

  it("from every site read, the reviewer's included, and the editor's other reads", async () => {
    const page = await livePage();
    await submitted(page);

    const siteReads = [
      `/pages?url=${URL}`,
      "/categories",
      "/categories/money-financial-support",
      "/catalog",
      "/search/documents",
    ];
    for (const url of siteReads)
      for (const headers of [{}, { "x-preview-token": SECRET }]) {
        const response = await app.inject({ url, headers });
        expect(response.statusCode, url).toBe(200);
        expect(response.body, url).not.toContain(SECRET);
      }
    for (const url of [
      "/revisions?status=submitted",
      `/pages/${page.id}/history`,
      "/editor/site-pages",
      "/services",
    ]) {
      const response = await requestAs(app, NO_ROLES, { url });
      expect(response.statusCode, url).toBe(200);
      expect(response.body, url).not.toContain(SECRET);
    }
  });
});
