import { createServer, type IncomingHttpHeaders } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Category, CategoryFields } from "./categories";
import {
  ApiFailure,
  ApiAnswerMalformed,
  CategoryConflict,
  CategoryInUse,
  CategoryAnswerMalformed,
  CategoryOutcomeUnknown,
  createEditorApi,
  type SavePageInput,
} from "./client";

let origin: string;

let status = 200;

let response = "";

const requests: { url: string; method: string; headers: IncomingHttpHeaders; body: string }[] = [];

const server = createServer(async (request, reply) => {
  let body = "";

  for await (const chunk of request) body += chunk;
  requests.push({
    url: request.url ?? "",
    method: request.method ?? "",
    headers: request.headers,
    body,
  });
  reply.writeHead(status, { "content-type": "application/json" });
  reply.end(response);
});

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Parse the Node server address union at its I/O boundary.
  if (!address || typeof address === "string") throw new Error("Test server has no TCP address");
  origin = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

const fields: SavePageInput = {
  url: "/money-financial-support/calculate-severance-pay",
  category_id: null,
  title: "Calculate severance pay",
  description: null,
  visibility: "draft",
  form_id: null,
  body_markdown: "Hello",
  frontmatter: {},
};

const savedPage = {
  ...fields,
  id: "page-1",
  version: 2,
  parent_id: null,
  slug: "calculate-severance-pay",
  published_at: null,
  created_at: "2026-10-07T12:00:00.000Z",
  updated_at: "2026-10-07T12:00:00.000Z",
  pending_revision: null,
  last_edited_by: null,
};

async function failureOf<Value>(promise: Promise<Value>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiFailure) return error;
  }

  return undefined;
}

const health: Category = {
  id: "6f1c1a52-2d0a-4f6e-9a57-8e0c2d1b3a01",
  parent_id: null,
  title: "Health",
  slug: "health",
  description: null,
  url: "/health",
  position: 0,
  services: 2,
  version: 1,
  reserved_route: false,
  last_edited_by: null,
  updated_at: "2026-10-26T12:00:00.123Z",
};

const clinics: Category = {
  ...health,
  id: "6f1c1a52-2d0a-4f6e-9a57-8e0c2d1b3a02",
  parent_id: health.id,
  title: "Clinics",
  slug: "clinics",
  description: "Where to go",
  url: "/health/clinics",
  services: 0,
  reserved_route: true,
};

const categoryFields: CategoryFields = {
  title: "Clinics",
  slug: "clinics",
  parent_id: health.id,
  description: null,
};

describe("editor API client", () => {
  it("reads the site pages from their own index, and passes a refusal on", async () => {
    const pages = [{ id: "site-1", title: "Terms", url: "/terms", visibility: "public" }];
    status = 200;
    response = JSON.stringify({ pages });
    const api = createEditorApi(origin);

    expect(await api.sitePages()).toEqual(pages);
    expect(requests.at(-1)).toMatchObject({ method: "GET", url: "/editor/site-pages" });
    status = 401;
    response = JSON.stringify({ error: "unauthenticated" });
    expect(await failureOf(api.sitePages())).toMatchObject({ status: 401 });
  });

  it("saves with the page's numeric version, as JSON", async () => {
    status = 200;
    response = JSON.stringify(savedPage);
    const api = createEditorApi(origin);

    expect(await api.savePage("page-1", fields, 1)).toMatchObject({
      id: "page-1",
    });
    expect(requests.at(-1)).toMatchObject({
      url: "/pages/page-1",
      method: "PUT",
      headers: {
        "content-type": "application/json",
      },
    });
    expect(JSON.parse(requests.at(-1)?.body ?? "null")).toEqual({ ...fields, expected_version: 1 });
  });

  it("reads the review queue, and decides on a change at the version the approver reviewed", async () => {
    const api = createEditorApi(origin);
    const reviewed = 1;
    status = 200;
    response = JSON.stringify({ revisions: [{ page_id: "page-1" }] });

    expect(await api.reviewQueue()).toEqual([{ page_id: "page-1" }]);
    expect(requests.at(-1)).toMatchObject({ url: "/revisions?status=submitted", method: "GET" });

    response = JSON.stringify(savedPage);
    await api.publishRevision("page-1", reviewed);
    expect(requests.at(-1)).toMatchObject({
      url: "/pages/page-1/revision/publish",
      method: "POST",
      headers: { "content-type": "application/json" },
    });
    expect(JSON.parse(requests.at(-1)!.body)).toEqual({ expected_version: reviewed });
    response = JSON.stringify({
      id: "revision-1",
      page_id: "page-1",
      version: 3,
      status: "rejected",
      comment: "Check the fees.",
      fields: savedPage,
      live_updated_at: savedPage.updated_at,
      updated_at: savedPage.updated_at,
      contributors: [],
      changes: [],
    });

    await api.rejectRevision("page-1", "Check the fees.", reviewed);
    expect(requests.at(-1)).toMatchObject({
      url: "/pages/page-1/revision/reject",
      method: "POST",
      headers: { "content-type": "application/json" },
    });
    expect(JSON.parse(requests.at(-1)?.body ?? "null")).toEqual({
      comment: "Check the fees.",
      expected_version: reviewed,
    });
  });

  it("discards a page's open change at the version the editor holds, and reads the page it leaves", async () => {
    const api = createEditorApi(origin);
    status = 200;
    response = JSON.stringify(savedPage);

    expect(await api.discardRevision("page-1", 4)).toMatchObject({ id: "page-1" });
    expect(requests.at(-1)).toMatchObject({
      url: "/pages/page-1/revision/discard",
      method: "POST",
      headers: { "content-type": "application/json" },
    });
    expect(JSON.parse(requests.at(-1)?.body ?? "null")).toEqual({ expected_version: 4 });

    status = 409;
    response = JSON.stringify({ error: "version_conflict", message: "Changed." });
    expect(await failureOf(api.discardRevision("page-1", 4))).toMatchObject({
      status: 409,
      code: "version_conflict",
    });
  });

  it.each([undefined, null, "not-a-stamp"])(
    "refuses a revision whose live timestamp cannot support publish recovery: %j",
    async (live_updated_at) => {
      status = 200;
      response = JSON.stringify({
        id: "revision-1",
        page_id: "page-1",
        version: 1,
        status: "submitted",
        comment: null,
        fields: { ...fields, parent_id: null },
        live_updated_at,
        updated_at: savedPage.updated_at,
        contributors: [],
        changes: [],
      });

      await expect(createEditorApi(origin).revision("page-1")).rejects.toBeInstanceOf(
        ApiAnswerMalformed,
      );
    },
  );

  it.each([
    ["version_no", undefined],
    ["version_no", "9"],
    ["version_no", 1.5],
    ["action", undefined],
    ["action", "restored"],
    ["restored_from", undefined],
    ["restored_from", "1"],
    ["restored_from", 1.5],
  ])("refuses unchecked history confirmation evidence: %s=%j", async (field, value) => {
    status = 200;
    response = JSON.stringify({
      entries: [
        {
          version_no: 9,
          action: "reverted",
          restored_from: 1,
          actor: "editor",
          actor_name: null,
          occurred_at: savedPage.updated_at,
          changed: [],
          comment: null,
          [field]: value,
        },
      ],
    });
    await expect(createEditorApi(origin).history("page-1")).rejects.toBeInstanceOf(
      ApiAnswerMalformed,
    );
  });

  it("reads validated history entries, including a non-restore's null source", async () => {
    status = 200;

    const entries = [
      {
        version_no: 9,
        action: "reverted",
        restored_from: 1,
        actor: "editor",
        actor_name: null,
        occurred_at: savedPage.updated_at,
        changed: ["title"],
        comment: null,
      },
      {
        version_no: 1,
        action: "created",
        restored_from: null,
        actor: "system",
        actor_name: "System",
        occurred_at: savedPage.created_at,
        changed: [],
        comment: null,
      },
    ];

    response = JSON.stringify({ entries });
    await expect(createEditorApi(origin).history("page-1")).resolves.toEqual(entries);
  });

  describe("a record's detail (#3782)", () => {
    // What the API may send in place of a value: a list of anything, or an object
    type Sent = (string | number)[] | { nested: boolean };

    const detail = (type: string, value: string | number | boolean | string[] | Sent | null) =>
      JSON.stringify({
        collection: {
          key: "shelters",
          title: "Shelters",
          record_key: "key",
          schema: {
            fields: [
              { key: "key", label: "Key", type: "slug" },
              { key: "value", label: "Value", type },
            ],
          },
          schema_version: 1,
          updated_at: "2026-10-26T12:00:00.000Z",
        },
        record: {
          record_key: "st-judes",
          data: { key: "st-judes", value },
          version: 1,
          updated_at: "2026-10-26T12:00:00.000Z",
        },
      });

    it.each([
      ["number", 0.1725],
      ["boolean", false],
      ["date", "2026-08-01"],
      ["list", ["ID card", "Proof of address"]],
    ])("reads a %s field's value", async (type, value) => {
      status = 200;
      response = detail(type, value);

      expect((await createEditorApi(origin).record("shelters", "st-judes")).record.data).toEqual({
        key: "st-judes",
        value,
      });
    });

    it.each([
      ["a field type the editor doesn't know", detail("json", "{}")],
      ["an object as a value", detail("text", { nested: true })],
      ["a list holding a number", detail("list", ["ID card", 2])],
      ["null as a value", detail("number", null)],
    ])("refuses %s", async (_, body) => {
      status = 200;
      response = body;

      await expect(createEditorApi(origin).record("shelters", "st-judes")).rejects.toBeInstanceOf(
        ApiAnswerMalformed,
      );
    });
  });

  it("sends no content type with a request that has no body", async () => {
    status = 204;
    response = "";
    await createEditorApi(origin).deletePage("page-1", 1);

    expect(requests.at(-1)).toMatchObject({
      url: "/pages/page-1?expected_version=1",
      method: "DELETE",
    });
    expect(requests.at(-1)?.headers["content-type"]).toBeUndefined();
  });

  it("reads the shared category list from /editor/categories", async () => {
    status = 200;
    response = JSON.stringify({ categories: [health, clinics] });

    expect(await createEditorApi(origin).categories()).toEqual({
      ok: true,
      value: [health, clinics],
    });
    expect(requests.at(-1)).toMatchObject({ url: "/editor/categories", method: "GET" });
  });

  it.each([
    null,
    { id: "editor", name: "Jane Smith" },
    { id: "system", name: "System" },
    { id: "former", name: null },
  ])("preserves category attribution %j", async (last_edited_by) => {
    status = 200;
    response = JSON.stringify({ categories: [{ ...health, last_edited_by }] });
    expect(await createEditorApi(origin).categories()).toEqual({
      ok: true,
      value: [{ ...health, last_edited_by }],
    });
  });

  it.each([
    ["no list", { items: [] }],
    ["missing attribution", { categories: [{ ...health, last_edited_by: undefined }] }],
    ["an actor without an id", { categories: [{ ...health, last_edited_by: { name: "Jane" } }] }],
    ["an actor without a name", { categories: [{ ...health, last_edited_by: { id: "editor" } }] }],
    [
      "an actor with a numeric name",
      { categories: [{ ...health, last_edited_by: { id: "editor", name: 12 } }] },
    ],
    ["a missing reserved_route", { categories: [{ ...health, reserved_route: undefined }] }],
    [
      "a stamp without milliseconds",
      { categories: [{ ...health, updated_at: "2026-10-26T12:00:00Z" }] },
    ],
    ["a count that isn't a whole number", { categories: [{ ...health, services: 1.5 }] }],
    ["an id that isn't a UUID", { categories: [{ ...health, id: "health" }] }],
    ["a number for a title", { categories: [{ ...health, title: 7 }] }],
    [
      "an empty description left undefined",
      { categories: [{ ...health, description: undefined }] },
    ],
  ])("returns a malformed category list with %s as a failure", async (_case, body) => {
    status = 200;
    response = JSON.stringify(body);
    const listed = await createEditorApi(origin).categories();

    expect(listed.ok).toBe(false);
    expect(listed.ok || listed.error).toBeInstanceOf(CategoryAnswerMalformed);
  });

  it("returns a category read's refusal or lost answer as a failure", async () => {
    status = 401;
    response = JSON.stringify({ error: "unauthorized", message: "Sign in." });
    expect(await createEditorApi(origin).categories()).toMatchObject({
      ok: false,
      error: { _tag: "CategoryAccessDenied", status: 401 },
    });

    // Without the content API's own sentence there is none at all, never a status code for a screen to show
    status = 503;
    response = "";
    expect(await createEditorApi(origin).categories()).toMatchObject({
      ok: false,
      error: { _tag: "CategoryRefused", status: 503, message: "" },
    });

    status = 403;
    expect(await createEditorApi(origin).categories()).toMatchObject({
      ok: false,
      error: { _tag: "CategoryAccessDenied", status: 403, message: "" },
    });

    // A read that got no answer changed nothing: it is only unreachable
    expect(await createEditorApi("http://127.0.0.1:1").categories()).toMatchObject({
      ok: false,
      error: { _tag: "CategoryUnreachable", status: 0 },
    });
  });

  it("creates, edits, orders and deletes categories with their last-read versions", async () => {
    const api = createEditorApi(origin);

    status = 201;
    response = JSON.stringify(clinics);
    expect(await api.createCategory(categoryFields)).toEqual({ ok: true, value: clinics });
    expect(requests.at(-1)).toMatchObject({
      url: "/editor/categories",
      method: "POST",
      headers: { "content-type": "application/json" },
    });
    expect(JSON.parse(requests.at(-1)?.body ?? "null")).toEqual(categoryFields);

    status = 200;
    expect(await api.updateCategory(clinics.id, categoryFields, clinics.version)).toEqual({
      ok: true,
      value: clinics,
    });
    expect(requests.at(-1)).toMatchObject({
      url: `/editor/categories/${clinics.id}`,
      method: "PUT",
      body: JSON.stringify({ ...categoryFields, expected_version: clinics.version }),
    });

    const order = {
      parent_id: null,
      expected: [{ id: health.id, version: health.version }],
      ordered_ids: [health.id],
    };

    response = JSON.stringify({ categories: [health] });
    expect(await api.orderCategories(order)).toEqual({ ok: true, value: [health] });
    expect(requests.at(-1)).toMatchObject({ url: "/editor/categories/order", method: "PUT" });
    expect(JSON.parse(requests.at(-1)?.body ?? "null")).toEqual(order);

    status = 204;
    response = "";
    expect(await api.deleteCategory(clinics.id, clinics.version)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(requests.at(-1)).toMatchObject({
      url: `/editor/categories/${clinics.id}?expected_version=${clinics.version}`,
      method: "DELETE",
    });
    expect(requests.at(-1)?.headers["content-type"]).toBeUndefined();
  });

  it("tells a stale category version from a category still in use", async () => {
    const api = createEditorApi(origin);

    status = 409;
    response = JSON.stringify({ error: "version_conflict", message: "These categories changed." });

    const stale = await api.updateCategory(health.id, categoryFields, health.version);

    expect(stale.ok || stale.error).toBeInstanceOf(CategoryConflict);
    expect(stale).toMatchObject({
      ok: false,
      error: { status: 409, message: "These categories changed." },
    });

    const blockers = { pages: 3, subcategories: 1, reserved_route: false };

    response = JSON.stringify({ error: "category_in_use", message: "Still in use.", blockers });
    const inUse = await api.deleteCategory(health.id, health.version);

    expect(inUse.ok || inUse.error).toBeInstanceOf(CategoryInUse);
    expect(inUse).toMatchObject({
      ok: false,
      error: { status: 409, message: "Still in use.", blockers },
    });

    // An order's stale snapshot is a conflict too
    response = JSON.stringify({ error: "version_conflict", message: "These categories changed." });
    expect(
      await api.orderCategories({ parent_id: null, expected: [], ordered_ids: [] }),
    ).toMatchObject({ ok: false, error: { _tag: "CategoryConflict" } });

    // Without its discriminator, a 409 is only a refusal
    response = JSON.stringify({ message: "No." });
    expect(await api.deleteCategory(health.id, health.version)).toMatchObject({
      ok: false,
      error: { _tag: "CategoryRefused", status: 409, message: "No." },
    });

    // In use is a deletion's refusal only: an update can't be refused that way
    response = JSON.stringify({ error: "category_in_use", message: "Still in use.", blockers });
    expect(await api.updateCategory(health.id, categoryFields, health.version)).toMatchObject({
      ok: false,
      error: { _tag: "CategoryRefused", status: 409 },
    });
  });

  it("returns refused fields, a missing category and an ended session as their own failures", async () => {
    const api = createEditorApi(origin);
    const errors = [{ field: "slug", message: "Another category already uses this slug." }];

    status = 422;
    response = JSON.stringify({ error: "validation_failed", message: "Not saved.", errors });
    expect(await api.createCategory(categoryFields)).toMatchObject({
      ok: false,
      error: { _tag: "CategoryRejected", status: 422, errors },
    });

    status = 404;
    response = JSON.stringify({ error: "not_found", message: "No category." });
    expect(await api.updateCategory(health.id, categoryFields, health.version)).toMatchObject({
      ok: false,
      error: { _tag: "CategoryNotFound", status: 404 },
    });
    expect(await api.deleteCategory(health.id, health.version)).toMatchObject({
      ok: false,
      error: { _tag: "CategoryNotFound" },
    });

    for (const denied of [401, 403]) {
      status = denied;
      response = JSON.stringify({ error: "forbidden", message: "No." });
      expect(await api.createCategory(categoryFields)).toMatchObject({
        ok: false,
        error: { _tag: "CategoryAccessDenied", status: denied },
      });
    }

    // A request the API couldn't read: refused
    status = 400;
    response = "";
    expect(await api.updateCategory(health.id, categoryFields, health.version)).toMatchObject({
      ok: false,
      error: { _tag: "CategoryRefused", status: 400 },
    });
  });

  it("calls a category write's outcome unknown when its answer is lost or unreadable", async () => {
    const lost = createEditorApi("http://127.0.0.1:1");

    const writes: [CategoryOutcomeUnknown["operation"], Promise<{ ok: boolean }>][] = [
      ["create", lost.createCategory(categoryFields)],
      ["update", lost.updateCategory(health.id, categoryFields, health.version)],
      ["order", lost.orderCategories({ parent_id: null, expected: [], ordered_ids: [] })],
      ["delete", lost.deleteCategory(health.id, health.version)],
    ];

    for (const [operation, write] of writes)
      expect(await write).toMatchObject({
        ok: false,
        error: { _tag: "CategoryOutcomeUnknown", operation },
      });

    const api = createEditorApi(origin);

    // A server or gateway failure can follow a committed write: unknown, never refused
    for (const failedStatus of [500, 502, 503, 504]) {
      status = failedStatus;
      response = JSON.stringify({ error: "internal", message: "Try again." });

      const answers: [CategoryOutcomeUnknown["operation"], { ok: boolean }][] = [
        ["create", await api.createCategory(categoryFields)],
        ["update", await api.updateCategory(health.id, categoryFields, health.version)],
        ["order", await api.orderCategories({ parent_id: null, expected: [], ordered_ids: [] })],
        ["delete", await api.deleteCategory(health.id, health.version)],
      ];

      for (const [operation, answer] of answers)
        expect(answer).toMatchObject({
          ok: false,
          error: { _tag: "CategoryOutcomeUnknown", operation, cause: { status: failedStatus } },
        });
    }

    // An answer that says it saved, but can't be read, leaves the outcome unknown too

    status = 201;
    response = '{"id":';

    const created = await api.createCategory(categoryFields);

    expect(created.ok || created.error).toBeInstanceOf(CategoryOutcomeUnknown);
    expect(created).toMatchObject({ ok: false, error: { operation: "create" } });

    status = 200;
    response = JSON.stringify({ categories: [{ ...health, id: "health" }] });
    expect(
      await api.orderCategories({ parent_id: null, expected: [], ordered_ids: [] }),
    ).toMatchObject({ ok: false, error: { _tag: "CategoryOutcomeUnknown", operation: "order" } });
  });

  it("turns refusals into failures carrying the status and any field errors", async () => {
    const api = createEditorApi(origin);
    status = 422;
    response = JSON.stringify({
      error: "validation_failed",
      errors: [{ field: "url", message: "Another page already has this url." }],
    });
    const rejected = await failureOf(api.createPage(fields));
    expect(rejected?.status).toBe(422);
    expect(rejected?.errors).toEqual([
      { field: "url", message: "Another page already has this url." },
    ]);

    for (const refused of [401, 404, 409]) {
      status = refused;
      response = JSON.stringify({ error: "refused", message: "No." });
      const failure = await failureOf(api.page("page-1"));
      expect(failure?.status).toBe(refused);
      expect(failure?.message).toBe("No.");
    }

    status = 500;
    response = "not json";
    expect(await failureOf(api.version())).toMatchObject({ status: 500, errors: [] });
  });

  it("reports an API it could not reach as status 0", async () => {
    const failure = await failureOf(createEditorApi("http://127.0.0.1:1").services());
    expect(failure?.status).toBe(0);
  });
});
