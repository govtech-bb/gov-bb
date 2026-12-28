/**
 * What the site navigates by — categories, a category's listing, the catalog
 * and search text — as the public reads it and as a reviewer with the preview
 * token does.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { EDITOR_READ, NOT_FOUND_READ, PUBLIC_READ } from "./routes/responses";
import { Redacted } from "./modules/redacted";
import { categories } from "./schema";
import {
  aPage,
  createTestApp,
  createTestDb,
  createTestServices,
  SELF_APPROVAL,
  expectOk,
  TEST_EMPLOYEE,
  TEST_HTTP_CONFIG,
  type TestDb,
} from "./test-db";

const SECRET = "preview-secret-for-tests";

let test: TestDb;
let app: FastifyInstance;

const get = (url: string, token?: string) =>
  app.inject({
    url,
    headers: token === undefined ? {} : { "x-preview-token": token },
  });

/**
 * Youth (listed first) has a subcategory, Arts, whose Canvas page has its
 * form on its start step; Money lists three public pages, a preview one, a
 * start step, a preview start step holding a form, and a sub-page; Housing
 * lists nothing.
 */
beforeAll(async () => {
  test = await createTestDb();
  const { editing } = createTestServices(test.db, SELF_APPROVAL);
  const page = async (overrides: Record<string, unknown>) =>
    expectOk(await editing.create(aPage(overrides), TEST_EMPLOYEE));

  const [youth, money] = await test.db
    .insert(categories)
    .values([
      { slug: "youth", title: "Youth", position: 0 },
      { slug: "money", title: "Money", description: "Pay", position: 1 },
      { slug: "housing", title: "Housing", position: 2 },
    ])
    .returning();
  if (!youth || !money) throw new Error("The categories were not inserted");
  const [arts] = await test.db
    .insert(categories)
    .values({ slug: "arts", title: "Arts", parentId: youth.id })
    .returning();
  if (!arts) throw new Error("The subcategory was not inserted");

  const apply = await page({
    url: "/money/apply",
    title: "Apply for a grant",
    category_id: money.id,
    form_id: "grant",
    frontmatter: { stage: "alpha", keywords: ["grant", "money"] },
    body_markdown: "Who can apply.\n\n## Fees\n\nIt is free.",
  });
  await page({
    url: "/money/apply/start",
    title: "Start",
    category_id: money.id,
    parent_id: apply.id,
  });
  await page({
    url: "/money/apply/notes",
    title: "About grants",
    category_id: money.id,
    parent_id: apply.id,
  });
  const budget = await page({
    url: "/money/budget",
    title: "Budget guide",
    category_id: money.id,
  });
  await page({
    url: "/money/budget/start",
    title: "Start",
    category_id: money.id,
    parent_id: budget.id,
    form_id: "budget-form",
    visibility: "preview",
  });
  await page({
    url: "/money/draft-idea",
    title: "Coming soon",
    category_id: money.id,
    visibility: "preview",
  });
  const canvas = await page({
    url: "/youth/arts/canvas",
    title: "Canvas",
    category_id: arts.id,
    frontmatter: { service_type: "digital" },
  });
  await page({
    url: "/youth/arts/canvas/start",
    title: "Start",
    category_id: arts.id,
    parent_id: canvas.id,
    form_id: "canvas-form",
  });

  app = await createTestApp(test.db, {
    previewSecret: new Redacted(SECRET),
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await test.close();
});

describe("GET /categories", () => {
  it("lists categories with something to list, in order, with their subcategories", async () => {
    const response = await get("/categories");

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe(PUBLIC_READ);
    expect(response.headers.vary).toContain("x-preview-token");
    expect(response.json()).toEqual({
      categories: [
        {
          slug: "youth",
          url: "/youth",
          title: "Youth",
          description: null,
          subcategories: [
            {
              slug: "arts",
              url: "/youth/arts",
              title: "Arts",
              description: null,
            },
          ],
        },
        {
          slug: "money",
          url: "/money",
          title: "Money",
          description: "Pay",
          subcategories: [],
        },
      ],
    });
  });
});

describe("category cache boundaries", () => {
  it.each(["/categories", "/categories/money", "/categories/youth/arts"])(
    "validates public reads but never caches preview reads at %s",
    async (url) => {
      const response = await get(url);
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe(PUBLIC_READ);
      expect(response.headers.vary).toContain("x-preview-token");
      const etag = response.headers.etag;
      expect(etag).toEqual(expect.any(String));

      const unchanged = await app.inject({
        url,
        headers: { "if-none-match": etag },
      });
      expect(unchanged.statusCode).toBe(304);
      expect(unchanged.body).toBe("");
      expect(unchanged.headers.etag).toBe(etag);
      expect(unchanged.headers["cache-control"]).toBe(PUBLIC_READ);

      const preview = await app.inject({
        url,
        headers: { "if-none-match": etag, "x-preview-token": SECRET },
      });
      expect(preview.statusCode).toBe(200);
      expect(preview.headers["cache-control"]).toBe(EDITOR_READ);
      expect(preview.headers.etag).toBeUndefined();
      expect(preview.headers.vary).toContain("x-preview-token");
    },
  );

  it.each(["/categories/nope", "/categories/youth/nope"])(
    "does not cache a missing preview category at %s",
    async (url) => {
      const response = await get(url, SECRET);
      expect(response.statusCode).toBe(404);
      expect(response.headers["cache-control"]).toBe(EDITOR_READ);
      expect(response.headers.etag).toBeUndefined();
    },
  );
});

describe("Vary", () => {
  it("keys public reads on the preview token without dropping CORS's Origin", async () => {
    const response = await app.inject({
      url: "/categories",
      headers: { origin: TEST_HTTP_CONFIG.editorOrigin },
    });

    expect(response.headers["access-control-allow-origin"]).toBe(
      TEST_HTTP_CONFIG.editorOrigin,
    );
    const vary = String(response.headers.vary)
      .split(",")
      .map((value) => value.trim().toLowerCase());
    expect(vary).toEqual(expect.arrayContaining(["origin", "x-preview-token"]));
  });
});

describe("GET /categories/:slug", () => {
  it("lists the public pages at the category's root, A to Z", async () => {
    const response = await get("/categories/money");

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      category: {
        slug: "money",
        url: "/money",
        title: "Money",
        description: "Pay",
      },
      parent: null,
      subcategories: [],
      pages: [
        {
          url: "/money/apply",
          title: "Apply for a grant",
          description: null,
          digital: true,
        },
        {
          url: "/money/budget",
          title: "Budget guide",
          description: null,
          digital: false,
        },
      ],
    });
  });

  it("lists a parent category's subcategories", async () => {
    const response = await get("/categories/youth");

    expect(response.json()).toMatchObject({
      subcategories: [{ slug: "arts", url: "/youth/arts" }],
      pages: [],
    });
  });

  it.each(["/categories/housing", "/categories/arts", "/categories/nope"])(
    "404s %s, which lists nothing at that address",
    async (url) => {
      const response = await get(url);

      expect(response.statusCode).toBe(404);
      expect(response.headers["cache-control"]).toBe(NOT_FOUND_READ);
    },
  );
});

describe("GET /categories/:category/:slug", () => {
  it("lists a subcategory under its parent", async () => {
    const response = await get("/categories/youth/arts");

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      category: {
        slug: "arts",
        url: "/youth/arts",
        title: "Arts",
        description: null,
      },
      parent: {
        slug: "youth",
        url: "/youth",
        title: "Youth",
        description: null,
      },
      subcategories: [],
      pages: [
        {
          url: "/youth/arts/canvas",
          title: "Canvas",
          description: null,
          digital: true,
        },
      ],
    });
  });

  it("404s a subcategory under the wrong parent", async () => {
    expect((await get("/categories/money/arts")).statusCode).toBe(404);
  });
});

describe("GET /catalog", () => {
  it("lists every public page, sub-pages too, start steps not", async () => {
    const response = await get("/catalog");

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe(PUBLIC_READ);
    expect(response.json().pages).toEqual([
      {
        url: "/money/apply/notes",
        title: "About grants",
        description: null,
        digital: false,
        stage: null,
        slug: "notes",
        category: "money",
        subcategory: null,
        form_id: null,
        visibility: "public",
      },
      {
        url: "/money/apply",
        title: "Apply for a grant",
        description: null,
        digital: true,
        stage: "alpha",
        slug: "apply",
        category: "money",
        subcategory: null,
        form_id: "grant",
        visibility: "public",
      },
      {
        url: "/money/budget",
        title: "Budget guide",
        description: null,
        digital: false,
        stage: null,
        slug: "budget",
        category: "money",
        subcategory: null,
        form_id: null,
        visibility: "public",
      },
      {
        url: "/youth/arts/canvas",
        title: "Canvas",
        description: null,
        digital: true,
        stage: null,
        slug: "canvas",
        category: "youth",
        subcategory: "arts",
        form_id: "canvas-form",
        visibility: "public",
      },
    ]);
  });

  it("adds preview pages, with their visibility, only for the preview token", async () => {
    const urls = (response: { json(): { pages: { url: string }[] } }) =>
      response.json().pages.map((page) => page.url);

    expect(urls(await get("/catalog"))).not.toContain("/money/draft-idea");
    const preview = await get("/catalog", SECRET);
    expect(preview.headers["cache-control"]).toBe(EDITOR_READ);
    expect(preview.json().pages).toContainEqual({
      url: "/money/draft-idea",
      title: "Coming soon",
      description: null,
      digital: false,
      stage: null,
      slug: "draft-idea",
      category: "money",
      subcategory: null,
      form_id: null,
      visibility: "preview",
    });
  });

  it("gives a page its preview start step's form only for the preview token", async () => {
    const formOf = (response: {
      json(): { pages: { url: string; form_id: string | null }[] };
    }) =>
      response.json().pages.find((page) => page.url === "/money/budget")
        ?.form_id;

    expect(formOf(await get("/catalog"))).toBeNull();
    expect(formOf(await get("/catalog", SECRET))).toBe("budget-form");
  });
});

describe("GET /search/documents", () => {
  it("gives each catalog page its keywords and its text in chunks", async () => {
    const response = await get("/search/documents");

    expect(response.statusCode).toBe(200);
    const documents = response.json().documents;
    expect(documents.map((doc: { url: string }) => doc.url)).toEqual([
      "/money/apply/notes",
      "/money/apply",
      "/money/budget",
      "/youth/arts/canvas",
    ]);
    expect(documents[1]).toEqual({
      url: "/money/apply",
      title: "Apply for a grant",
      description: null,
      digital: true,
      keywords: ["grant", "money"],
      chunks: [
        { heading: null, body: "Who can apply." },
        { heading: "Fees", body: "It is free." },
      ],
    });
  });
});

describe("the preview token", () => {
  it("adds preview pages, uncached and without an ETag", async () => {
    const response = await get("/categories/money", SECRET);

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe(EDITOR_READ);
    expect(response.headers.etag).toBeUndefined();
    expect(
      response.json().pages.map((page: { url: string }) => page.url),
    ).toEqual(["/money/apply", "/money/budget", "/money/draft-idea"]);
  });

  it("serves a preview page by url", async () => {
    expect((await get("/pages?url=/money/draft-idea")).statusCode).toBe(404);
    expect((await get("/pages?url=/money/draft-idea", SECRET)).statusCode).toBe(
      200,
    );
  });

  it.each([
    "/categories",
    "/categories/money",
    "/categories/youth/arts",
    "/catalog",
    "/search/documents",
    "/pages?url=/money/apply",
  ])(
    "401s a wrong token on %s rather than serving the public view",
    async (url) => {
      const response = await get(url, "wrong");

      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({ error: "invalid_preview_token" });
      expect(response.headers["cache-control"]).toBe(EDITOR_READ);
    },
  );

  it("401s any token when no preview secret is configured", async () => {
    const bare = await createTestApp(test.db);
    const response = await bare.inject({
      url: "/categories",
      headers: { "x-preview-token": SECRET },
    });

    expect(response.statusCode).toBe(401);
    await bare.close();
  });
});

/**
 * Whether the site lists a category is the answer the header's About Barbados
 * link and the editor's site preview take from `GET /categories` (#3343): a
 * category is listed when a page at its root is visible to the viewer.
 */
describe("which categories GET /categories lists for each viewer", () => {
  let own: TestDb;
  let site: FastifyInstance;

  const listed = async (token?: string) => {
    const response = await site.inject({
      url: "/categories",
      headers: token === undefined ? {} : { "x-preview-token": token },
    });
    expect(response.statusCode).toBe(200);
    return response
      .json<{ categories: Array<{ url: string }> }>()
      .categories.map((category) => category.url);
  };

  beforeAll(async () => {
    own = await createTestDb();
    const { editing } = createTestServices(own.db, SELF_APPROVAL);
    const page = async (overrides: Record<string, unknown>) =>
      expectOk(await editing.create(aPage(overrides), TEST_EMPLOYEE));

    const [open, parked, drafts] = await own.db
      .insert(categories)
      .values([
        { slug: "open", title: "Open", position: 0 },
        { slug: "parked", title: "Parked", position: 1 },
        { slug: "drafts", title: "Drafts", position: 2 },
      ])
      .returning();
    if (!open || !parked || !drafts)
      throw new Error("The categories were not inserted");

    // One public page among others is enough.
    await page({ url: "/open/guide", title: "Guide", category_id: open.id });
    await page({
      url: "/open/soon",
      title: "Soon",
      category_id: open.id,
      visibility: "preview",
    });
    await page({
      url: "/open/idea",
      title: "Idea",
      category_id: open.id,
      visibility: "draft",
    });
    // No public page at its root: a public sub-page doesn't count.
    const flag = await page({
      url: "/parked/flag",
      title: "Flag",
      category_id: parked.id,
      visibility: "preview",
    });
    await page({
      url: "/parked/flag/history",
      title: "History",
      category_id: parked.id,
      parent_id: flag.id,
    });
    // Draft is editor-only: no viewer level reaches it (ADR 0099, #3247).
    await page({
      url: "/drafts/plan",
      title: "Plan",
      category_id: drafts.id,
      visibility: "draft",
    });

    site = await createTestApp(own.db, {
      previewSecret: new Redacted(SECRET),
    });
    await site.ready();
  });

  afterAll(async () => {
    await site?.close();
    await own?.close();
  });

  it("lists a category with a public page to the public, and hides one without", async () => {
    expect(await listed()).toEqual(["/open"]);
  });

  it("adds a category whose root pages are preview for a reviewer", async () => {
    expect(await listed(SECRET)).toEqual(["/open", "/parked"]);
  });

  it("lists a category with only draft pages to no viewer", async () => {
    expect(await listed()).not.toContain("/drafts");
    expect(await listed(SECRET)).not.toContain("/drafts");
  });
});
