/**
 * A reviewer's read of a public page with an open change (#4332): with the
 * preview token, `GET /pages?url=` serves the page as its draft or submitted
 * revision would make it, at the live url, with what the change does. The
 * public keeps the live page, byte for byte.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Database } from "./db";
import { PostgresPages } from "./adapters/postgres-pages";
import { withDefaults, type EditorPage } from "./modules/page";
import { Redacted } from "./modules/redacted";
import { importPages } from "./page-import";
import { EDITOR_READ, PUBLIC_READ } from "./routes/responses";
import { categories, pageRevisions } from "./schema";
import {
  aPage,
  createTestApp,
  createTestDb,
  createTestServices,
  expectOk,
  SELF_APPROVAL,
  TEST_EMPLOYEE,
} from "./test-db";

const SECRET = "preview-secret-for-tests";
const LIVE = "/money/severance";

let app: FastifyInstance;
let db: Database;
let close: () => Promise<void>;
let services: ReturnType<typeof createTestServices>;
let money: string;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  services = createTestServices(db, SELF_APPROVAL);
  const [category] = await db
    .insert(categories)
    .values({ slug: "money", title: "Money" })
    .returning();
  money = category?.id ?? expect.unreachable();
  app = await createTestApp(db, { previewSecret: new Redacted(SECRET) });
  await app.ready();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
  await close();
});

const publicRead = (url = LIVE) => app.inject({ url: `/pages?url=${url}` });
const reviewerRead = (url = LIVE) =>
  app.inject({
    url: `/pages?url=${url}`,
    headers: { "x-preview-token": SECRET },
  });

/** What a cache or the site sees of a response. */
const seen = (response: Awaited<ReturnType<typeof publicRead>>) => ({
  status: response.statusCode,
  cacheControl: response.headers["cache-control"],
  etag: response.headers.etag,
  body: response.body,
});

const livePage = async (overrides: Record<string, unknown> = {}) =>
  expectOk(
    await services.editing.create(
      aPage({
        url: LIVE,
        title: "Severance pay",
        category_id: money,
        body_markdown: "Intro\n\n## Fees\n\nTen dollars",
        ...overrides,
      }),
      TEST_EMPLOYEE,
    ),
  );

/** Save `fields` over the page as it is; a public page's save opens its revision. */
const change = async (page: EditorPage, fields: Record<string, unknown>) =>
  expectOk(
    await services.editing.save(
      page.id,
      withDefaults(aPage({ ...page, ...fields })),
      page.version,
      TEST_EMPLOYEE,
    ),
  );

const submit = async (page: EditorPage) =>
  expectOk(await services.editing.submit(page.id, page.version, TEST_EMPLOYEE));

describe("a reviewer's read of a public page with an open change", () => {
  it.each(["draft", "submitted"] as const)(
    "serves a %s change at the live url, with what it changes",
    async (status) => {
      const live = await livePage();
      const before = (await reviewerRead()).json();
      const draft = await change(live, {
        title: "Severance pay you are owed",
        body_markdown: "Intro\n\n## Fees\n\nTwenty dollars",
      });
      if (status === "submitted") await submit(draft);
      const editorView = expectOk(await services.editing.revision(live.id));

      const response = await reviewerRead();

      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe(EDITOR_READ);
      expect(response.json()).toEqual({
        ...before,
        frontmatter: {
          ...before.frontmatter,
          title: "Severance pay you are owed",
        },
        body_markdown: "Intro\n\n## Fees\n\nTwenty dollars",
        breadcrumbs: [
          { name: "Money", url: "/money" },
          { name: "Severance pay you are owed", url: LIVE },
        ],
        content_updated_at: editorView?.updated_at,
        updated_at: editorView?.updated_at,
        revision: {
          status,
          updated_at: editorView?.updated_at,
          changes: [
            {
              field: "title",
              live: "Severance pay",
              proposed: "Severance pay you are owed",
            },
            {
              field: "body_markdown",
              live: "Intro\n\n## Fees\n\nTen dollars",
              proposed: "Intro\n\n## Fees\n\nTwenty dollars",
            },
          ],
        },
      });
      // The same list the editor's review screen shows.
      expect(response.json().revision.changes).toEqual(editorView?.changes);
    },
  );

  it("serves the live page while only the deploy import's request waits (#4570)", async () => {
    const imported = (title: string, visibility: "public" | "preview") =>
      importPages(db, {
        dryRun: false,
        estate: {
          categories: [],
          pages: [
            {
              url: LIVE,
              category: null,
              parent: null,
              title,
              description: null,
              visibility,
              form_id: null,
              content_slug: "severance",
              published_at: null,
              body_markdown: "Intro",
              frontmatter: {},
            },
          ],
        },
      });
    await imported("Severance pay", "public");
    await imported("Severance pay", "preview");
    await imported("Severance pay you are owed", "preview");
    expect(await db.select().from(pageRevisions)).toMatchObject([
      { kind: "visibility", status: "submitted" },
    ]);

    const response = (await reviewerRead()).json();
    expect(response.frontmatter.title).toBe("Severance pay you are owed");
    expect(response).not.toHaveProperty("revision");
  });

  it("leaves the public's read byte for byte as it was, headers and ETag included", async () => {
    const live = await livePage();
    const before = seen(await publicRead());
    expect(before.cacheControl).toBe(PUBLIC_READ);
    expect(before.etag).toBeDefined();

    await submit(await change(live, { title: "Severance pay you are owed" }));
    const revisionReads = vi.spyOn(PostgresPages.prototype, "openRevisionOf");

    const after = await publicRead();
    expect(seen(after)).toEqual(before);
    expect(after.json()).not.toHaveProperty("revision");
    // The public's read never looks for a revision.
    expect(revisionReads).not.toHaveBeenCalled();
  });

  it("keeps a change that moves the page at its live url, and lists the move", async () => {
    const live = await livePage();
    await change(live, { url: "/money/severance-pay" });

    const before = (await publicRead()).json();
    const response = await reviewerRead();

    expect(response.statusCode).toBe(200);
    expect(response.json().url).toBe(LIVE);
    // A move is no change to the content, so its date stays.
    expect(response.json().content_updated_at).toBe(before.content_updated_at);
    expect(response.json().breadcrumbs.at(-1)).toEqual({
      name: "Severance pay",
      url: LIVE,
    });
    expect(response.json().revision.changes).toEqual([
      { field: "url", live: LIVE, proposed: "/money/severance-pay" },
    ]);
    // Nothing is at the proposed url until the change is published.
    expect((await reviewerRead("/money/severance-pay")).statusCode).toBe(404);
  });

  it("follows a change that files the page under another category in the trail", async () => {
    const [work] = await db
      .insert(categories)
      .values({ slug: "work", title: "Work" })
      .returning();
    const live = await livePage();
    await change(live, { category_id: work?.id });

    const response = (await reviewerRead()).json();

    expect(response.category).toBe("work");
    expect(response.breadcrumbs).toEqual([
      { name: "Work", url: "/work" },
      { name: "Severance pay", url: LIVE },
    ]);
    expect(response.revision.changes).toEqual([
      { field: "category_id", live: money, proposed: work?.id },
    ]);
  });

  it("follows a change that moves the page beneath another in the trail", async () => {
    const guide = await livePage({ url: "/money/guide", title: "Guide" });
    const live = await livePage();
    await change(live, { parent_id: guide.id });

    const response = (await reviewerRead()).json();

    expect(response.url).toBe(LIVE);
    expect(response.breadcrumbs).toEqual([
      { name: "Money", url: "/money" },
      { name: "Guide", url: "/money/guide" },
      { name: "Severance pay", url: LIVE },
    ]);
  });

  it("leaves a proposed parent the reviewer may not see out of the trail", async () => {
    const hidden = await livePage({
      url: "/money/hidden",
      title: "Not ready",
      visibility: "draft",
    });
    const live = await livePage();
    await change(live, { parent_id: hidden.id });

    const response = await reviewerRead();

    expect(response.statusCode).toBe(200);
    expect(response.json().breadcrumbs).toEqual([
      { name: "Money", url: "/money" },
      { name: "Severance pay", url: LIVE },
    ]);
    // Published, the change would hide the page from the public.
    expect(response.json().visibility).toBe("preview");
  });

  it("names the page once in its trail when the live tree has since put its proposed parent beneath it", async () => {
    const guide = await livePage({
      url: "/money/guide",
      title: "Guide",
      visibility: "preview",
    });
    const live = await livePage();
    await change(live, { parent_id: guide.id });
    // Guide isn't public, so its move is written live.
    await change(guide, { parent_id: live.id });

    const response = (await reviewerRead()).json();

    expect(response.breadcrumbs).toEqual([
      { name: "Money", url: "/money" },
      { name: "Guide", url: "/money/guide" },
      { name: "Severance pay", url: LIVE },
    ]);
  });

  it("is refused when the live page sits beneath one the reviewer may not see, wherever the change moves it", async () => {
    const hidden = await livePage({
      url: "/money/hidden",
      title: "Not ready",
      visibility: "draft",
    });
    const live = await livePage({ parent_id: hidden.id });
    await change(live, { parent_id: null });

    expect((await reviewerRead()).statusCode).toBe(404);
  });
});

describe("a reviewer's read of a page whose change is closed", () => {
  it("serves the live page, with no revision, when the change was rejected", async () => {
    const live = await livePage();
    const before = (await reviewerRead()).json();
    const submitted = await submit(
      await change(live, { title: "Severance pay you are owed" }),
    );
    expectOk(
      await services.editing.reject(
        live.id,
        "Check the fees.",
        submitted.version,
        TEST_EMPLOYEE,
      ),
    );

    expect((await reviewerRead()).json()).toEqual(before);
  });

  it("serves the live page, with no revision, when the change was discarded", async () => {
    const live = await livePage();
    const draft = await change(live, { title: "Severance pay you are owed" });
    const discarded = expectOk(
      await services.editing.discard(live.id, draft.version, TEST_EMPLOYEE),
    );

    const response = await reviewerRead();

    expect(response.json()).not.toHaveProperty("revision");
    expect(response.json().frontmatter.title).toBe("Severance pay");
    expect(response.json().updated_at).toBe(discarded.updated_at);
  });

  it("serves the same page the public sees once the change is published", async () => {
    const live = await livePage();
    const submitted = await submit(
      await change(live, { title: "Severance pay you are owed" }),
    );
    expectOk(
      await services.editing.publish(live.id, submitted.version, TEST_EMPLOYEE),
    );

    const reviewer = await reviewerRead();
    const citizen = await publicRead();

    expect(reviewer.headers["cache-control"]).toBe(EDITOR_READ);
    expect(reviewer.json()).toEqual(citizen.json());
    expect(citizen.json().frontmatter.title).toBe("Severance pay you are owed");
  });

  it("serves a page with no change as the live page, with no revision", async () => {
    await livePage();

    const reviewer = await reviewerRead();

    expect(reviewer.json()).toEqual((await publicRead()).json());
    expect(reviewer.json()).not.toHaveProperty("revision");
  });
});
