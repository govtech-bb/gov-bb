import { createServer } from "node:http";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import type { ApiPage } from "../src/api/client";
import { countRawHtml, resaveLegacyHtml, Stop } from "./legacy-html-resave";

type Page = ApiPage;

const STAMP = "2026-12-01T00:00:00.000Z";

const CATEGORY = "0b9c8f1e-6c1d-4f7e-9a51-2f4d3c7b8a10";

const page = (id: string, url: string, body: string, more: Partial<Page> = {}): Page => ({
  id,
  url,
  slug: url.split("/").at(-1) ?? "",
  created_at: STAMP,
  updated_at: STAMP,
  published_at: null,
  last_edited_by: null,
  title: `Page ${id}`,
  description: null,
  category_id: CATEGORY,
  parent_id: null,
  visibility: "preview",
  form_id: null,
  body_markdown: body,
  frontmatter: {},
  version: 5,
  pending_revision: null,
  ...more,
});

const ORIGIN = "https://editor.example";

/** Each page's working copy, as `GET /pages/:id` returns it. */
let pages = new Map<string, Page>();

/** A public page's live body, kept once a save puts a draft over it. */
const liveBodies = new Map<string, string>();

let refuseWrites = false;

let refuseSubmits = false;

let expireOnSubmit = false;

let session = "ok";

let roles = ["editor"];

/** What the run printed. */
let lines: string[] = [];

/** Each write the run sent, its body as JSON text. */
const writes: { method: string; url: string; body: string }[] = [];

const bodyOf = (index: number) => JSON.parse(writes[index]?.body ?? "null");

// A fake api_v2: the editor routes the run reads and writes.
const server = createServer(async (request, reply) => {
  let text = "";

  for await (const chunk of request) text += chunk;
  const url = request.url ?? "";

  // oxlint-disable-next-line anti-slop/no-object-parameters -- The fake API answers each route with that route's own JSON shape.
  const send = (status: number, body: object) => {
    reply.writeHead(status, { "content-type": "application/json" });
    reply.end(JSON.stringify(body));
  };

  if (request.headers.cookie !== session) return send(401, { error: "unauthorized" });

  if (request.method !== "GET") {
    writes.push({ method: request.method ?? "", url, body: text });

    // api_v2's wrong-Origin reply has no message.
    if (request.headers.origin !== ORIGIN) return send(403, { error: "forbidden" });

    if (refuseWrites) return send(409, { error: "version_conflict", message: "Reload" });
  }

  if (url === "/editor/me") return send(200, { email: "ed@example.com", roles });

  if (url === "/editor/categories")
    return send(200, {
      categories: [
        {
          id: CATEGORY,
          slug: "business",
          parent_id: null,
          title: "Business",
          description: null,
          url: "/business",
          position: 0,
          services: 1,
          reserved_route: false,
          version: 1,
          updated_at: STAMP,
          last_edited_by: null,
        },
      ],
    });

  if (url === "/services") return send(200, [{ id: "a", url: "/business/a" }]);

  if (url === "/services/a")
    return send(200, {
      pages: [...pages.values()].filter((p) => p.url.startsWith("/business/")),
    });

  if (url === "/editor/site-pages")
    return send(200, { pages: [...pages.values()].filter((p) => !p.url.startsWith("/business/")) });

  const [, id, rest] = /^\/pages\/([^/]+)(.*)$/.exec(url) ?? [];
  const found = id === undefined ? undefined : pages.get(id);

  if (!found) return send(404, { error: "not_found" });

  if (request.method === "GET" && rest === "/revision")
    return send(200, {
      changes: [
        { field: "body_markdown", live: liveBodies.get(found.id), proposed: found.body_markdown },
      ],
    });

  if (request.method === "GET") return send(200, found);

  if (request.method === "PUT") {
    if (found.visibility === "public" && !liveBodies.has(found.id))
      liveBodies.set(found.id, found.body_markdown);

    const saved: Page = {
      ...found,
      version: found.version + 1,
      body_markdown: JSON.parse(text).body_markdown,
      pending_revision: found.visibility === "public" ? { status: "draft", comment: null } : null,
    };

    pages.set(found.id, saved);

    return send(200, saved);
  }

  if (rest === "/revision/submit") {
    if (expireOnSubmit) return send(401, { error: "unauthorized" });

    if (refuseSubmits) return send(409, { error: "version_conflict", message: "Reload" });

    return send(200, { status: "submitted" });
  }

  send(404, { error: "not_found" });
});

let baseUrl = "";

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Parse the Node server address union at its I/O boundary.
  if (!address || typeof address === "string") throw new Error("Test server has no TCP address");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

beforeEach(() => {
  pages = new Map(
    [
      page("a", "/business/a", "Apply online<br>\ntoday.\n\n<a data-start-link>Start now</a>\n", {
        description: "Apply for it",
        form_id: "apply-a",
        frontmatter: { lede: "Apply for a", keywords: ["licence"], stage: "alpha" },
      }),
      page("b", "/business/a/start", "<a data-start-link>Start now</a>\n", {
        parent_id: "a",
        category_id: null,
        visibility: "public",
      }),
      page("c", "/business/c", "Fees.\n\n<muted>Small print</muted>\n", {
        visibility: "public",
        pending_revision: { status: "rejected", comment: "Too long" },
      }),
      page("d", "/business/d", "> <a data-start-link>Start now</a>\n"),
      page("e", "/business/e", "Line<br>\nbreak.\n", {
        visibility: "public",
        pending_revision: { status: "submitted", comment: null },
      }),
      page("f", "/about", "No HTML here. `<br>` is code.\n"),
    ].map((p) => [p.id, p]),
  );
  liveBodies.clear();
  writes.length = 0;
  refuseWrites = false;
  refuseSubmits = false;
  expireOnSubmit = false;
  session = "ok";
  roles = ["editor"];
  lines = [];
});

/** One run, its output in `lines`; returns its exit code. */
async function run(apply: boolean, editorOrigin = ORIGIN) {
  lines = [];

  const code = await resaveLegacyHtml({
    baseUrl,
    editorOrigin,
    session: "ok",
    apply,
    log: (line) => lines.push(line),
  });

  return { code, lines };
}

test("a dry run lists what it would re-save and writes nothing", async () => {
  const { code, lines } = await run(false);

  expect(code).toBe(1);
  expect(writes).toEqual([]);
  expect(lines.filter((line) => /^(resave|kept|skipped|failed) /.test(line))).toEqual([
    "resave /business/a: preview: 3 of 3 HTML nodes rewritten",
    "resave /business/a/start: public: 2 of 2 HTML nodes rewritten",
    "resave /business/c: public, rejected revision: 2 of 2 HTML nodes rewritten",
    "failed /business/d: preview opens only as Markdown source: fix it in the editor",
    "skipped /business/e: public, submitted revision is under review: approve or reject it, then run again",
  ]);
});

test("applying saves each page without its HTML and submits a public page's revision", async () => {
  const { code } = await run(true);

  expect(code).toBe(1);
  expect(writes.map(({ method, url }) => `${method} ${url}`)).toEqual([
    "PUT /pages/a",
    "PUT /pages/b",
    "POST /pages/b/revision/submit",
    "PUT /pages/c",
    "POST /pages/c/revision/submit",
  ]);

  for (const index of [0, 1, 3]) {
    expect(countRawHtml(bodyOf(index).body_markdown)).toBe(0);
    expect(bodyOf(index).expected_version).toBe(5);
  }

  // Only the body changes: the page keeps its other fields.
  expect(bodyOf(0)).toMatchObject({
    url: "/business/a",
    title: "Page a",
    visibility: "preview",
    category_id: CATEGORY,
    description: "Apply for it",
    form_id: "apply-a",
    frontmatter: { lede: "Apply for a", keywords: ["licence"], stage: "alpha" },
  });
  expect(bodyOf(0).body_markdown).toContain("today.");
  expect(bodyOf(2)).toEqual({ expected_version: 6 });
  // The pages the run left alone are as they were.
  expect(pages.get("d")?.version).toBe(5);
  expect(pages.get("e")?.version).toBe(5);
});

test("a refused save fails that page and the run goes on", async () => {
  refuseWrites = true;
  const { code, lines } = await run(true);

  expect(code).toBe(1);
  expect(lines).toContain("failed /business/a: PUT /pages/a: 409 version_conflict Reload");
  expect(writes.filter((write) => write.method === "PUT")).toHaveLength(3);
  expect(pages.get("a")?.version).toBe(5);
});

test("a saved page whose submit is refused fails, and so does every later run until it's submitted", async () => {
  refuseSubmits = true;
  const first = await run(true);

  expect(first.code).toBe(1);
  expect(first.lines).toContain(
    "failed /business/a/start: public: 2 of 2 HTML nodes rewritten, saved as a draft revision but not submitted (POST /pages/b/revision/submit: 409 version_conflict Reload): submit it in the editor",
  );

  refuseSubmits = false;
  writes.length = 0;
  const again = await run(true);

  expect(again.code).toBe(1);
  expect(writes).toEqual([]);
  expect(again.lines.filter((line) => line.startsWith("failed "))).toEqual([
    "failed /business/a/start: public, draft revision: the draft has no HTML, but the live page still has 2 HTML nodes: submit the draft in the editor",
    "failed /business/c: public, draft revision: the draft has no HTML, but the live page still has 2 HTML nodes: submit the draft in the editor",
    "failed /business/d: preview opens only as Markdown source: fix it in the editor",
  ]);
});

test("a session that expires at the submit prints the saved page's row, then stops", async () => {
  expireOnSubmit = true;

  await expect(run(true)).rejects.toThrow(Stop);
  expect(lines.at(-1)).toMatch(
    /^failed \/business\/a\/start: public: 2 of 2 HTML nodes rewritten, saved as a draft revision but not submitted \(.+refused EDITOR_SESSION.+\): submit it in the editor$/,
  );
  expect(writes.map(({ method, url }) => `${method} ${url}`)).toEqual([
    "PUT /pages/a",
    "PUT /pages/b",
    "POST /pages/b/revision/submit",
  ]);
});

test("a wrong editor origin fails each save with api_v2's reason", async () => {
  const { code, lines } = await run(true, "https://wrong.example");

  expect(code).toBe(1);
  expect(lines).toContain("failed /business/a: PUT /pages/a: 403 forbidden");
});

test("a session api_v2 refuses stops the run before anything is written", async () => {
  session = "other";

  await expect(run(true)).rejects.toThrow(Stop);
  expect(writes).toEqual([]);
});

test("a session without the editor role stops the run before anything is written", async () => {
  roles = ["approver"];

  await expect(run(true)).rejects.toThrow(Stop);
  expect(writes).toEqual([]);
});
