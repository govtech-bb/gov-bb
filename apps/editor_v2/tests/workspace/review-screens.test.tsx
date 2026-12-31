/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import {
  createEditorApi,
  type ApiPage,
  type ApiRevision,
  type ReviewQueueEntry,
  type ServiceSummary,
} from "../../src/api/client";
import { Toaster } from "../../src/ui/toast";
import { ReviewQueueScreen, ReviewScreen } from "../../src/workspace/review-screens";
import { permissionsOf } from "../helpers/employee";

const PAGE = "44444444-4444-4444-8444-444444444444";

/** The public site the editor links to. */
const SITE = "https://site.example.test";

const VERSION = "2026-10-28T12:00:00.000Z";

const entry: ReviewQueueEntry = {
  id: "55555555-5555-4555-8555-555555555555",
  page_id: PAGE,
  kind: "edit",
  title: "Severance pay",
  url: "/money/severance-pay",
  submitted_by: "editor-1",
  submitted_by_name: "Ada Editor",
  submitted_at: "2026-10-28T11:00:00.000Z",
  updated_at: VERSION,
};

const revision: ApiRevision = {
  version: 1,
  id: entry.id,
  page_id: PAGE,
  kind: "edit",
  status: "submitted",
  fields: {
    url: entry.url,
    category_id: null,
    parent_id: null,
    title: "Severance pay",
    description: null,
    visibility: "public",
    form_id: null,
    body_markdown: "Intro\n\n## Costs",
    frontmatter: {},
  },
  live_updated_at: "2026-10-27T12:00:00.000Z",
  created_by: "editor-1",
  contributors: ["editor-1"],
  submitted_by: "editor-1",
  submitted_at: entry.submitted_at,
  decided_by: null,
  decided_at: null,
  comment: null,
  created_at: "2026-10-28T10:00:00.000Z",
  updated_at: VERSION,
  changes: [
    { field: "title", live: "Calculate severance pay", proposed: "Severance pay" },
    { field: "body_markdown", live: "Intro\n\n## Fees", proposed: "Intro\n\n## Costs" },
  ],
};

const publishedPage: ApiPage = {
  ...revision.fields,
  id: PAGE,
  slug: "severance-pay",
  version: 2,
  created_at: VERSION,
  updated_at: VERSION,
  published_at: VERSION,
  pending_revision: null,
  last_edited_by: null,
};

const rejected: ApiRevision = {
  ...revision,
  version: 2,
  status: "rejected",
  comment: "Check the fees.",
  decided_by: "me",
  decided_at: VERSION,
};

/** The deploy import's request to remove the page (#4571). */
const removal: ApiRevision = {
  ...revision,
  kind: "removal",
  created_by: "system",
  contributors: ["system"],
  submitted_by: "system",
  changes: [],
};

type Sent = { method: string; path: string; body: unknown };

/** The content API's review routes; `decision` answers a publish or reject. */
function contentApi(
  roles: string[],
  body?: string,
  paths: () => Promise<Response> = async () => Response.json(["/money/severance-pay"]),
  opened = revision,
) {
  const sent: Sent[] = [];

  let current: ApiRevision | null = body
    ? { ...opened, fields: { ...opened.fields, body_markdown: body } }
    : opened;

  let decision: () => Response | Promise<Response> = () => Response.json({});

  let revisionRead: () => Response | Promise<Response> = () =>
    current ? Response.json(current) : Response.json({ error: "not_found" }, { status: 404 });

  let pageRead: () => Response | Promise<Response> = () =>
    Response.json({ error: "not_found" }, { status: 404 });

  let services: ServiceSummary[] = [];

  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname + new URL(url).search;
    const method = init?.method ?? "GET";

    if (method === "POST") {
      sent.push({
        method,
        path,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });

      return decision();
    }

    if (path === "/editor/me")
      return Response.json({
        id: "me",
        email: "me@govtech.bb",
        name: "Me",
        roles,
        permissions: permissionsOf(roles),
      });

    if (path === "/editor/page-paths") return paths();

    if (path === "/editor/categories") return Response.json({ categories: [] });

    if (path === "/revisions?status=submitted")
      return Response.json({
        revisions:
          current?.status === "submitted"
            ? [
                {
                  ...entry,
                  kind: current.kind,
                  submitted_by: current.submitted_by ?? entry.submitted_by,
                  submitted_by_name: current.kind === "edit" ? entry.submitted_by_name : "System",
                },
              ]
            : [],
      });

    if (path === `/pages/${PAGE}/revision`) return revisionRead();

    if (path === `/pages/${PAGE}`) return pageRead();

    if (path === "/services") return Response.json(services);

    return Response.json({ error: "not_found" }, { status: 404 });
  });

  return {
    fetch,
    sent,
    answer: (next: () => Response | Promise<Response>) => void (decision = next),
    revisionRead: (next: () => Response | Promise<Response>) => void (revisionRead = next),
    pageRead: (next: () => Response | Promise<Response>) => void (pageRead = next),
    services: (next: ServiceSummary[]) => void (services = next),
    replace: (next: ApiRevision | null) => void (current = next),
    reads: () =>
      fetch.mock.calls.filter(([url]) => String(url).endsWith(`/pages/${PAGE}/revision`)),
  };
}

let host: HTMLDivElement;

let root: Root;

let client: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  client.clear();
  vi.unstubAllGlobals();
});

async function render(
  screen: "queue" | "review",
  roles = ["editor", "approver"],
  body?: string,
  paths?: () => Promise<Response>,
  opened?: ApiRevision,
) {
  const server = contentApi(roles, body, paths, opened);
  vi.stubGlobal("fetch", server.fetch);
  const rootRoute = createRootRoute();

  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: "/reviews" }),
      createRoute({ getParentRoute: () => rootRoute, path: "/reviews/$pageId" }),
      createRoute({ getParentRoute: () => rootRoute, path: "/site-pages/$pageId" }),
      createRoute({ getParentRoute: () => rootRoute, path: "/services/$serviceId/$documentId" }),
    ]),
    history: createMemoryHistory({
      initialEntries: [screen === "queue" ? "/reviews" : `/reviews/${PAGE}`],
    }),
  });

  await act(() => router.load());
  const api = createEditorApi("https://api.example.test", SITE);

  const rerender = () =>
    act(async () =>
      root.render(
        <RouterContextProvider router={router}>
          <QueryClientProvider client={client}>
            <main id="workspace-content" tabIndex={-1}>
              {screen === "queue" ? (
                <ReviewQueueScreen api={api} />
              ) : (
                <ReviewScreen api={api} pageId={PAGE} />
              )}
            </main>
            <Toaster />
          </QueryClientProvider>
        </RouterContextProvider>,
      ),
    );

  await rerender();

  return { server, router, rerender };
}

const until = (ready: () => void) => act(async () => vi.waitFor(ready));

const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent === name,
  );

const press = (name: string) => act(async () => button(name)!.click());

const dialog = () =>
  document.querySelector<HTMLElement>(
    '[role="dialog"]:not([data-type]), [role="alertdialog"]:not([data-type])',
  );

const text = () => document.body.textContent ?? "";

function watchDecisionNotices() {
  let announced = false;

  const notice = "This change was published, rejected or discarded while you were reviewing it.";

  const watch = new MutationObserver((changes) => {
    announced ||=
      text().includes(notice) ||
      changes.some((change) =>
        [...change.addedNodes, ...change.removedNodes].some((node) =>
          node.textContent?.includes(notice),
        ),
      );
  });

  watch.observe(document.body, { childList: true, subtree: true, characterData: true });
  onTestFinished(() => watch.disconnect());

  return () => expect(announced).toBe(false);
}

const enterComment = (value: string) =>
  act(async () => {
    const field = dialog()!.querySelector("textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      field,
      value,
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

const confirmDecision = () =>
  act(async () => {
    const opened = dialog()!;

    const confirm =
      opened.querySelector<HTMLButtonElement>('button[type="submit"]') ??
      [...opened.querySelectorAll<HTMLButtonElement>("button")].at(-1)!;

    confirm.click();
  });

const shown = () =>
  until(() => expect(host.querySelector("h1")?.textContent).toBe("Severance pay"));

test("the queue lists each change waiting for review, linking to its comparison", async () => {
  await render("queue");

  await until(() => expect(text()).toContain("Submitted by Ada Editor"));
  const link = [...host.querySelectorAll("a")].find((item) => item.textContent === "Severance pay");
  expect(link?.getAttribute("href")).toBe(`/reviews/${PAGE}`);
  expect(text()).toContain(entry.url);
});

test("a failed queue refresh keeps the last loaded changes with a retry notice", async () => {
  const { server } = await render("queue");
  await until(() => expect(text()).toContain("Submitted by Ada Editor"));

  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{")),
  );
  await act(async () => {
    await client.refetchQueries({ queryKey: ["content", "review-queue"] });
  });
  await until(() =>
    expect(text()).toContain(
      "We could not refresh the review queue. Showing the last loaded list.",
    ),
  );
  expect(host.querySelector(`a[href="/reviews/${PAGE}"]`)?.textContent).toBe("Severance pay");
  expect(text()).not.toContain("We could not load the review queue");

  const retry = [...host.querySelectorAll("button")].find((item) =>
    item.textContent?.startsWith("Try again"),
  );

  expect(retry).toBeDefined();
  vi.stubGlobal("fetch", server.fetch);
  await act(async () => retry?.click());
  await until(() => expect(text()).not.toContain("We could not refresh the review queue"));
  expect(host.querySelector(`a[href="/reviews/${PAGE}"]`)?.textContent).toBe("Severance pay");
  expect(server.sent).toEqual([]);
});

test("an empty queue says nothing is waiting", async () => {
  const { server } = await render("queue");
  server.replace(null);
  await act(async () => client.invalidateQueries());

  await until(() => expect(text()).toContain("Nothing is waiting for review"));
});

test("the comparison shows each changed field against the live page, in words as well as colour", async () => {
  await render("review");
  await shown();

  expect(text()).toContain("Waiting for review");
  expect(text()).toContain("Calculate severance pay");
  const removed = [...host.querySelectorAll("del")].map((item) => item.textContent);
  const added = [...host.querySelectorAll("ins")].map((item) => item.textContent);
  expect(removed).toContain("Removed: - ## Fees");
  expect(added).toContain("Added: + ## Costs");
});

test("someone who isn't an approver can compare the change but isn't offered a decision", async () => {
  await render("review", ["editor"]);
  await shown();

  expect(button("Approve and publish")).toBeUndefined();
  expect(button("Reject")).toBeUndefined();
  expect(text()).toContain("An approver will publish or reject this change.");
});

const COPY_LINK = "Copy review link";

test.each(["draft", "submitted"] as const)(
  "a %s change copies a review link to the page's live address, even when the change moves it",
  async (status) => {
    const { server } = await render("review", ["editor"]);
    server.replace({
      ...revision,
      status,
      preview_token: "review token/1",
      fields: { ...revision.fields, url: "/money/severance" },
      changes: [{ field: "url", live: entry.url, proposed: "/money/severance" }],
    });
    await act(async () => client.invalidateQueries());
    await until(() => expect(button(COPY_LINK)).toBeDefined());
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });

    await press(COPY_LINK);

    expect(writeText).toHaveBeenCalledWith(`${SITE}${entry.url}?preview=review%20token%2F1`);
    await until(() => expect(text()).toContain("Review link copied"));
    expect(text()).toContain(
      "Anyone with the link can see changes that aren't published yet, without signing in.",
    );
  },
);

test("a change without a token offers no review link", async () => {
  await render("review");
  await shown();

  expect(text()).toContain("Waiting for review");
  expect(button(COPY_LINK)).toBeUndefined();
});

test("an approver publishes the change at the version they reviewed, and returns to the queue", async () => {
  const { server, router } = await render("review");
  await shown();
  const noFalseNotice = watchDecisionNotices();
  const lateRead = Promise.withResolvers<Response>();
  server.revisionRead(() => lateRead.promise);
  server.answer(() => {
    server.replace(null);

    return Response.json({
      ...revision.fields,
      id: PAGE,
      slug: "severance-pay",
      version: 2,
      created_at: VERSION,
      updated_at: VERSION,
      published_at: VERSION,
      pending_revision: null,
      last_edited_by: null,
    });
  });

  await press("Approve and publish");
  await until(() => expect(dialog()?.textContent).toContain("Publish this change?"));
  const confirm = [...dialog()!.querySelectorAll("button")].at(-1)!;
  await act(async () => {
    confirm.click();
    confirm.click();
  });

  await until(() => expect(router.state.location.pathname).toBe("/reviews"));
  expect(server.sent).toEqual([
    {
      method: "POST",
      path: `/pages/${PAGE}/revision/publish`,
      body: { expected_version: revision.version },
    },
  ]);
  expect(text()).toContain("Change published");
  // Gone from the queue it returns to
  expect(
    client
      .getQueryData<ReviewQueueEntry[]>(["content", "review-queue"])
      ?.map((item) => item.page_id),
  ).toEqual([]);
  expect(document.activeElement?.id).toBe("workspace-content");
  await act(async () => lateRead.resolve(Response.json({ error: "not_found" }, { status: 404 })));
  noFalseNotice();
});

test("a rejection needs a comment, which goes to the editor with the version reviewed", async () => {
  const { server, router } = await render("review");
  await shown();
  const noFalseNotice = watchDecisionNotices();
  const lateRead = Promise.withResolvers<Response>();
  server.revisionRead(() => lateRead.promise);
  server.answer(() => {
    server.replace(rejected);

    return Response.json(rejected);
  });

  await press("Reject");
  await until(() => expect(dialog()).not.toBeNull());
  const comment = dialog()!.querySelector("textarea")!;
  // The dialog opens on its one field, so the keyboard can start typing
  await until(() => expect(document.activeElement).toBe(comment));

  await act(async () => {
    const send = dialog()!.querySelector<HTMLButtonElement>('button[type="submit"]')!;

    send.focus();
    send.click();
  });
  expect(dialog()?.textContent).toContain("Enter why you're rejecting this change");
  // Back on the field, which the error describes
  expect(document.activeElement).toBe(comment);
  expect(
    comment
      .getAttribute("aria-describedby")
      ?.split(" ")
      .map((id) => document.getElementById(id)?.textContent),
  ).toContain("Enter why you're rejecting this change");
  expect(server.sent).toEqual([]);

  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      comment,
      "Check the fees.",
    );
    comment.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    dialog()!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
  );

  await until(() => expect(server.sent).toHaveLength(1));
  expect(server.sent[0]).toEqual({
    method: "POST",
    path: `/pages/${PAGE}/revision/reject`,
    body: { comment: "Check the fees.", expected_version: revision.version },
  });
  await until(() => expect(router.state.location.pathname).toBe("/reviews"));
  expect(text()).toContain("Change rejected");
  expect(client.getQueryData<ReviewQueueEntry[]>(["content", "review-queue"])).toEqual([]);
  expect(document.activeElement?.id).toBe("workspace-content");
  await act(async () => lateRead.resolve(Response.json(rejected)));
  noFalseNotice();
});

test("Escape closes a decision unmade and gives the focus back to the button that opened it", async () => {
  const { server } = await render("review");
  await shown();

  const reject = button("Reject")!;
  reject.focus();
  await act(async () => reject.click());
  await until(() => expect(dialog()).not.toBeNull());
  await act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });

  await until(() => expect(dialog()).toBeNull());
  await until(() => expect(document.activeElement).toBe(button("Reject")));
  expect(server.sent).toEqual([]);
});

test("a publish refused (403) says why and reads the change again", async () => {
  const message =
    "You can't approve or reject a change you made or submitted. Ask another approver.";

  const { server } = await render("review");
  await shown();
  const before = server.reads().length;
  server.answer(() => Response.json({ error: "forbidden", message }, { status: 403 }));

  await press("Approve and publish");
  await until(() => expect(dialog()).not.toBeNull());
  await act(async () => [...dialog()!.querySelectorAll("button")].at(-1)!.click());

  await until(() => expect(dialog()).toBeNull());
  await until(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain(message));
  await until(() => expect(server.reads().length).toBeGreaterThan(before));
});

test("a page with nothing waiting, such as one whose change was discarded, says so and leads back to the queue", async () => {
  const { server } = await render("review");
  server.replace(null);
  await act(async () => client.invalidateQueries());

  await until(() => expect(text()).toContain("Nothing is waiting for review on this page"));
  expect(
    [...host.querySelectorAll("a")].find((item) => item.textContent === "Back to the review queue"),
  ).toBeDefined();
});

test.each([
  ["submitted", { submitted_by: "me" }],
  ["saved to", { contributors: ["editor-1", "me"] }],
])("an approver who %s the change isn't offered a decision on it", async (_how, own) => {
  const { server } = await render("review");
  server.replace({ ...revision, ...own });
  await act(async () => client.invalidateQueries());

  await until(() =>
    expect(text()).toContain(
      "You worked on this change, so another approver must publish or reject it.",
    ),
  );
  expect(button("Approve and publish")).toBeUndefined();
  expect(button("Reject")).toBeUndefined();
});

test("a publish refused because the change was decided elsewhere says so where the screen was, and takes the focus there", async () => {
  const { server } = await render("review");
  await shown();
  server.answer(() => {
    server.replace(null);

    return Response.json({ error: "not_found", message: "Gone." }, { status: 404 });
  });

  await press("Approve and publish");
  await until(() => expect(dialog()).not.toBeNull());
  await act(async () => [...dialog()!.querySelectorAll("button")].at(-1)!.click());

  await until(() => expect(text()).toContain("Nothing is waiting for review on this page"));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("This change");
  await until(() => expect(document.activeElement?.textContent).toContain("Nothing is waiting"));
});

test("a publish refused as out of date because the editor discarded the change says it's no longer available", async () => {
  const { server } = await render("review");
  await shown();
  // The discard moved the page's version, so the version the approver holds is stale, and the change has gone
  server.answer(() => {
    server.replace(null);

    return Response.json({ error: "version_conflict", message: "Changed." }, { status: 409 });
  });

  await press("Approve and publish");
  await until(() => expect(dialog()).not.toBeNull());
  await act(async () => [...dialog()!.querySelectorAll("button")].at(-1)!.click());

  await until(() => expect(text()).toContain("Nothing is waiting for review on this page"));
  await until(() =>
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "This change is no longer available.",
    ),
  );
  expect(text()).not.toContain("Review the latest version below");
});

test("a change decided elsewhere while the approver writes a rejection says so, rather than losing the dialog unexplained", async () => {
  const { server } = await render("review");
  await shown();
  await press("Reject");
  await until(() => expect(dialog()).not.toBeNull());

  server.replace(null);
  await act(async () => client.invalidateQueries());

  await until(() => expect(dialog()).toBeNull());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "This change was published, rejected or discarded while you were reviewing it.",
  );
  expect(server.sent).toEqual([]);
});

test("a rejection refused (403) says why and reads the change and the roles again", async () => {
  const { server } = await render("review");
  await shown();
  const reads = server.reads().length;

  const roleReads = server.fetch.mock.calls.filter(([url]) =>
    String(url).endsWith("/editor/me"),
  ).length;

  // One read answers both the roles and the id the screen needs
  expect(roleReads).toBe(1);

  server.answer(() =>
    Response.json(
      {
        error: "forbidden",
        message:
          "You don't have permission to publish or reject a change. Ask an admin for the approver role.",
      },
      { status: 403 },
    ),
  );

  await press("Reject");
  await until(() => expect(dialog()).not.toBeNull());
  const comment = dialog()!.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      comment,
      "No.",
    );
    comment.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    dialog()!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
  );

  await until(() => expect(dialog()).toBeNull());
  await until(() =>
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "You don't have permission to publish or reject a change. Ask an admin for the approver role.",
    ),
  );
  await until(() => expect(server.reads().length).toBeGreaterThan(reads));
  await until(() =>
    expect(
      server.fetch.mock.calls.filter(([url]) => String(url).endsWith("/editor/me")).length,
    ).toBeGreaterThan(roleReads),
  );
});

test("a change that can't be published as it stands keeps the dialog open, naming the field", async () => {
  const { server } = await render("review");
  await shown();
  server.answer(() =>
    Response.json(
      {
        error: "validation_failed",
        errors: [{ field: "parent_id", message: "No page with that id." }],
      },
      { status: 422 },
    ),
  );

  await press("Approve and publish");
  await until(() => expect(dialog()).not.toBeNull());
  await act(async () => [...dialog()!.querySelectorAll("button")].at(-1)!.click());

  await until(() => expect(dialog()?.textContent).toContain("Parent page: No page with that id."));
});

const OLD = "See [the old page](/gone).";

test("publishing a change with a broken link says which one", async () => {
  await render("review", ["editor", "approver"], OLD);
  await shown();
  await press("Approve and publish");
  await until(() => expect(dialog()?.textContent).toContain("“the old page”"));
});

test("publishing a change whose links all exist adds no warning", async () => {
  await render("review", ["editor", "approver"], "See [home](/money/severance-pay).");
  await shown();
  await press("Approve and publish");
  await until(() => expect(dialog()).not.toBeNull());
  expect(dialog()?.textContent).not.toContain("exist");
});

test("the publish dialog can't be confirmed until the page list has been read", async () => {
  let release: () => void = () => {};

  const gate = new Promise<void>((resolve) => (release = resolve));

  const { server } = await render("review", ["editor", "approver"], OLD, async () => {
    await gate;

    return Response.json(["/money/severance-pay"]);
  });

  await shown();
  await press("Approve and publish");
  await until(() => expect(dialog()?.textContent).toContain("Checking its links"));

  const confirm = () =>
    [...dialog()!.querySelectorAll("button")].find(
      (item) => item.textContent?.startsWith("Approve and publish") ?? false,
    )!;

  expect(confirm().disabled).toBe(true);
  expect(server.sent).toHaveLength(0);

  await act(async () => release());
  await until(() => expect(dialog()?.textContent).toContain("“the old page”"));
  expect(confirm().disabled).toBe(false);
});

test("a failed page list after an earlier good one says the links weren't checked, not that they're fine", async () => {
  let fail = false;

  await render("review", ["editor", "approver"], OLD, async () =>
    fail
      ? Response.json({ error: "down" }, { status: 500 })
      : Response.json(["/money/severance-pay", "/gone"]),
  );
  await shown();
  await press("Approve and publish");
  await until(() => expect(dialog()?.textContent).not.toContain("Checking"));
  expect(dialog()?.textContent).not.toContain("exist");
  await act(async () => dialog()!.querySelector<HTMLButtonElement>("button")!.click());
  await until(() => expect(dialog()).toBeNull());

  fail = true;
  await press("Approve and publish");
  await until(() => expect(dialog()?.textContent).toContain("could not check"));
  expect(dialog()?.textContent).not.toContain("doesn’t exist");
});

test("a change whose content can't be read as a page says its links weren't checked", async () => {
  await render("review", ["editor", "approver"], "<div>raw html</div>");
  await shown();
  await press("Approve and publish");
  await until(() => expect(dialog()?.textContent).toContain("could not check"));
});

test("a lost publish confirms the live content without a transient decided-elsewhere notice", async () => {
  const { server, router } = await render("review");
  await shown();
  const noFalseNotice = watchDecisionNotices();
  const readBack = Promise.withResolvers<Response>();
  server.pageRead(() => readBack.promise);
  server.answer(() => {
    server.replace(null);
    throw new TypeError("Lost answer");
  });
  await press("Approve and publish");
  await until(() => expect(dialog()).not.toBeNull());
  await confirmDecision();

  try {
    await until(() =>
      expect(client.getQueryState(["content", "revision", PAGE])?.status).toBe("error"),
    );
    noFalseNotice();
    expect(dialog()?.textContent).toContain("Publish this change?");
    expect(router.state.location.pathname).toBe(`/reviews/${PAGE}`);
    expect(server.sent).toHaveLength(1);
    noFalseNotice();
  } finally {
    await act(async () => readBack.resolve(Response.json(publishedPage)));
  }

  await until(() => expect(router.state.location.pathname).toBe("/reviews"));
  expect(text()).toContain("Change published");
  expect(document.activeElement?.id).toBe("workspace-content");
  expect(client.getQueryData<ReviewQueueEntry[]>(["content", "review-queue"])).toEqual([]);
  expect(server.sent).toHaveLength(1);
  noFalseNotice();
});

test("a lost rejection keeps its comment while the shared read runs ahead of confirmation", async () => {
  const { server, router } = await render("review");
  await shown();
  const noFalseNotice = watchDecisionNotices();
  const readBack = Promise.withResolvers<void>();
  let reads = 0;
  server.revisionRead(async () => {
    reads += 1;

    if (reads > 1) await readBack.promise;

    return Response.json(rejected);
  });
  server.answer(() => {
    server.replace(rejected);
    throw new TypeError("Lost answer");
  });
  await press("Reject");
  await until(() => expect(dialog()).not.toBeNull());
  await enterComment("  Check the fees.  ");
  await confirmDecision();

  try {
    await until(() =>
      expect(client.getQueryData<ApiRevision>(["content", "revision", PAGE])?.status).toBe(
        "rejected",
      ),
    );
    expect(dialog()).not.toBeNull();
    expect(dialog()?.querySelector("textarea")?.value).toBe("  Check the fees.  ");
    expect(dialog()?.querySelector("textarea")?.readOnly).toBe(true);
    expect(router.state.location.pathname).toBe(`/reviews/${PAGE}`);
    expect(server.sent).toHaveLength(1);
    noFalseNotice();
  } finally {
    await act(async () => readBack.resolve());
  }

  await until(() => expect(router.state.location.pathname).toBe("/reviews"));
  expect(text()).toContain("Change rejected");
  expect(server.sent[0]?.body).toEqual({ expected_version: 1, comment: "Check the fees." });
  expect(document.activeElement?.id).toBe("workspace-content");
  expect(client.getQueryData<ReviewQueueEntry[]>(["content", "review-queue"])).toEqual([]);
  expect(server.sent).toHaveLength(1);
  noFalseNotice();
});

test.each(["publish", "reject"] as const)(
  "%s uses the version opened in the dialog, not the refreshed comparison",
  async (decision) => {
    const { server, rerender } = await render("review");
    await shown();
    await press(decision === "publish" ? "Approve and publish" : "Reject");
    await until(() => expect(dialog()).not.toBeNull());

    if (decision === "reject") await enterComment("Check the fees.");
    server.replace({ ...revision, version: 2, fields: { ...revision.fields, title: "New title" } });
    await act(async () => client.invalidateQueries({ queryKey: ["content"] }));
    await until(() =>
      expect(client.getQueryData<ApiRevision>(["content", "revision", PAGE])?.version).toBe(2),
    );
    await rerender();
    expect(host.querySelector("h1")?.textContent).toBe("Severance pay");
    server.answer(() =>
      Response.json({ error: "version_conflict", message: "Changed." }, { status: 409 }),
    );
    await confirmDecision();
    await until(() => expect(dialog()).toBeNull());
    expect(server.sent[0]?.body).toEqual(
      decision === "publish"
        ? { expected_version: 1 }
        : { expected_version: 1, comment: "Check the fees." },
    );
    expect(text()).toContain("This change was edited after you opened it, so nothing was decided.");
    expect(host.querySelector("h1")?.textContent).toBe("New title");
  },
);

test("an unanswered rejection retries the original comment and version after a refresh", async () => {
  const { server, rerender } = await render("review");
  await shown();
  server.answer(() => {
    throw new TypeError("Lost answer");
  });
  await press("Reject");
  await until(() => expect(dialog()).not.toBeNull());
  await enterComment("  Check the fees.  ");
  await confirmDecision();
  await until(() => expect(dialog()?.textContent).toContain("We didn't get an answer"));
  const field = dialog()!.querySelector("textarea")!;
  expect(field.readOnly).toBe(true);

  server.replace({
    ...revision,
    id: "other-revision",
    version: 9,
    fields: { ...revision.fields, title: "New title" },
  });
  await act(async () => client.invalidateQueries({ queryKey: ["content"] }));
  await until(() =>
    expect(client.getQueryData<ApiRevision>(["content", "revision", PAGE])?.version).toBe(9),
  );
  await rerender();
  expect(host.querySelector("h1")?.textContent).toBe("Severance pay");
  expect(field.value).toBe("  Check the fees.  ");
  server.answer(() =>
    Response.json({ error: "version_conflict", message: "Changed." }, { status: 409 }),
  );
  await confirmDecision();
  await until(() => expect(dialog()).toBeNull());
  expect(server.sent).toHaveLength(2);
  expect(server.sent[1]?.body).toEqual(server.sent[0]?.body);
  expect(server.sent[1]?.body).toEqual({ expected_version: 1, comment: "Check the fees." });
  expect(text()).toContain("We still can't confirm your earlier attempt.");
  expect(text()).not.toContain("so nothing was decided");
});

test("an unconfirmed publish keeps the dialog through absence and preserves the later refusal", async () => {
  const { server, router } = await render("review");
  await shown();
  const noFalseNotice = watchDecisionNotices();
  server.pageRead(() => Response.json({ ...publishedPage, title: "Different content" }));
  server.answer(() => {
    server.replace(null);
    throw new TypeError("Lost answer");
  });
  await press("Approve and publish");
  await until(() => expect(dialog()).not.toBeNull());
  await confirmDecision();
  await until(() => expect(dialog()?.textContent).toContain("We didn't get an answer"));
  expect(router.state.location.pathname).toBe(`/reviews/${PAGE}`);
  expect(server.sent).toHaveLength(1);
  noFalseNotice();

  server.answer(() => Response.json({ error: "not_found" }, { status: 404 }));
  await confirmDecision();
  await until(() => expect(dialog()).toBeNull());
  expect(server.sent[1]?.body).toEqual(server.sent[0]?.body);
  expect(text()).toContain("We still can't confirm your earlier attempt.");
  expect(text()).toContain("Nothing is waiting for review on this page");
  expect(document.activeElement?.textContent).toContain("Nothing is waiting");
  noFalseNotice();
});

test("a non-version 409 without a reason from the API still says what happened", async () => {
  const { server } = await render("review");
  await shown();
  server.answer(() => new Response(null, { status: 409 }));
  await press("Approve and publish");
  await until(() => expect(dialog()).not.toBeNull());
  await confirmDecision();
  await until(() => expect(dialog()).toBeNull());
  expect(text()).toContain("This change is not in the state required for that decision.");
});

test.each([400, 409])(
  "a non-version %s keeps the existing refusal wording and reload behaviour",
  async (status) => {
    const { server } = await render("review");
    await shown();
    const reads = server.reads().length;
    server.answer(() =>
      Response.json({ error: "not_submitted", message: "Submit this first." }, { status }),
    );
    await press("Approve and publish");
    await until(() => expect(dialog()).not.toBeNull());
    await confirmDecision();

    if (status === 409) {
      await until(() => expect(dialog()).toBeNull());
      expect(text()).toContain("Submit this first.");
      await until(() => expect(server.reads().length).toBeGreaterThan(reads));
    } else {
      expect(dialog()?.textContent).toContain("We could not publish this change. Try again.");
      expect(server.reads()).toHaveLength(reads);
    }
  },
);

const DISCARD = "Discard change…";

/** The change as its own submitter sees it: "me" submitted it. */
const mine: ApiRevision = { ...revision, submitted_by: "me", contributors: ["me"] };

/** The page while its change waits: the version a discard must send. */
const waitingPage: ApiPage = {
  ...publishedPage,
  version: 4,
  pending_revision: { status: "submitted", comment: null },
};

/** The page once its change has gone: back at its live values. */
const livePage: ApiPage = {
  ...publishedPage,
  title: "Calculate severance pay",
  body_markdown: "Intro\n\n## Fees",
  version: 5,
};

/** The queue's row, or the review screen's, action that discards the change. */
const discardButton = () =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) =>
    item.textContent?.startsWith(DISCARD),
  );

/**
 * Opens the discard dialog. The screen offers the discard only once the change and the signed-in employee it read
 * again have rendered, and the dialog's buttons render after the click, so each is waited for before it's used.
 */
async function openDiscard() {
  await until(() => expect(discardButton()).toBeDefined());
  await act(async () => discardButton()!.click());
  await until(() => expect(button("Discard change")).toBeDefined());
}

/**
 * Opens `screen` with `change` waiting on a page at `waitingPage`. A discard lands by default; `land` makes the page
 * read back as discarded, for answers a test sets itself.
 */
async function renderChange(
  screen: "queue" | "review",
  change: ApiRevision = mine,
  roles = ["editor"],
) {
  const rendered = await render(screen, roles);
  const { server } = rendered;
  let page = waitingPage;

  const land = () => {
    server.replace(null);
    page = livePage;
  };

  server.replace(change);
  server.pageRead(() => Response.json(page));
  server.answer(() => {
    land();

    return Response.json(livePage);
  });
  await act(async () => client.invalidateQueries());
  // Who may discard is known once the change and the signed-in employee have both been read
  await until(() => expect(client.getQueryData(["me"])).toBeDefined());
  await until(() =>
    expect(text()).toContain(screen === "queue" ? "Submitted by Ada Editor" : "What changes"),
  );

  return { ...rendered, land };
}

const discards = (sent: Sent[]) => sent.filter((item) => item.path.endsWith("/revision/discard"));

test.each([
  { name: "its submitter", change: mine, roles: ["editor"], offered: true },
  { name: "another editor", change: revision, roles: ["editor"], offered: false },
  {
    name: "its submitter without the editor role",
    change: mine,
    roles: ["reader"],
    offered: false,
  },
])(
  "the queue offers to discard a change to $name: $offered",
  async ({ change, roles, offered }) => {
    await renderChange("queue", change, roles);

    await until(() => expect(!!discardButton()).toBe(offered));
  },
);

test("the submitter discards a change from the queue after confirming, at the page's version, and its row goes", async () => {
  const { server } = await renderChange("queue");

  await openDiscard();
  await until(() => expect(dialog()?.textContent).toContain("Discard this change?"));
  expect(dialog()?.textContent).toContain("removed from the review queue");
  await press("Discard change");

  await until(() => expect(text()).toContain("Change discarded"));
  await until(() => expect(text()).toContain("Nothing is waiting for review"));
  expect(discards(server.sent)).toEqual([
    {
      method: "POST",
      path: `/pages/${PAGE}/revision/discard`,
      body: { expected_version: waitingPage.version },
    },
  ]);
  // Its row has gone, so the focus goes to the screen
  await until(() => expect(document.activeElement?.id).toBe("workspace-content"));
});

test("cancelling a discard from the queue changes nothing", async () => {
  const { server } = await renderChange("queue");

  await openDiscard();
  await press("Cancel");
  await until(() => expect(dialog()).toBeNull());

  expect(server.sent).toEqual([]);
  expect(host.querySelector(`a[href="/reviews/${PAGE}"]`)?.textContent).toBe("Severance pay");
});

test.each([
  {
    name: "a version saved since",
    status: 409,
    body: { error: "version_conflict", message: "Changed elsewhere." },
    says: "Changed elsewhere.",
  },
  {
    name: "a refusal",
    status: 403,
    body: { error: "forbidden", message: "Only whoever worked on this change can discard it." },
    says: "Only whoever worked on this change can discard it.",
  },
])("a discard from the queue refused for $name says why in the dialog", async (refused) => {
  const { server } = await renderChange("queue");
  server.answer(() => Response.json(refused.body, { status: refused.status }));

  await openDiscard();
  await press("Discard change");

  await until(() => expect(dialog()?.textContent).toContain(refused.says));
  expect(host.querySelector(`a[href="/reviews/${PAGE}"]`)?.textContent).toBe("Severance pay");
});

test("a discard from the queue whose answer was lost is confirmed by reading the page back", async () => {
  const { server, land } = await renderChange("queue");
  server.answer(() => {
    land();
    throw new TypeError("Lost response");
  });

  await openDiscard();
  await press("Discard change");

  await until(() => expect(text()).toContain("Nothing is waiting for review"));
  expect(text()).toContain("Change discarded");
  expect(discards(server.sent)).toHaveLength(1);
});

test("a discard from the queue that can't be confirmed sends the same request when checked again", async () => {
  const { server, land } = await renderChange("queue");
  let lost = true;

  server.answer(() => {
    if (lost) throw new TypeError("Lost response");
    land();

    return Response.json(livePage);
  });

  await openDiscard();
  await press("Discard change");
  await until(() => expect(button("Check again")).toBeDefined());
  expect(dialog()?.textContent).toContain("We couldn’t tell whether that went through.");

  lost = false;
  await press("Check again");

  await until(() => expect(text()).toContain("Nothing is waiting for review"));
  expect(discards(server.sent).map((item) => item.body)).toEqual([
    { expected_version: waitingPage.version },
    { expected_version: waitingPage.version },
  ]);
});

test.each([
  { name: "its submitter", change: mine, roles: ["editor"], offered: true },
  {
    name: "its submitter, who also approves",
    change: mine,
    roles: ["editor", "approver"],
    offered: true,
  },
  {
    name: "someone who saved to it",
    change: { ...revision, contributors: ["editor-1", "me"] },
    roles: ["editor"],
    offered: true,
  },
  {
    name: "whoever is writing a draft of it",
    change: { ...revision, status: "draft" as const, submitted_by: null, contributors: ["me"] },
    roles: ["editor"],
    offered: true,
  },
  { name: "another editor", change: revision, roles: ["editor"], offered: false },
  {
    name: "an approver who didn't work on it",
    change: revision,
    roles: ["editor", "approver"],
    offered: false,
  },
  {
    name: "its submitter without the editor role",
    change: mine,
    roles: ["reader"],
    offered: false,
  },
  {
    name: "its submitter, once it's rejected",
    change: { ...mine, status: "rejected" as const },
    roles: ["editor"],
    offered: false,
  },
])(
  "the review screen offers to discard a change to $name: $offered",
  async ({ change, roles, offered }) => {
    await renderChange("review", change, roles);

    await until(() => expect(!!discardButton()).toBe(offered));
  },
);

test("the submitter discards a change from the review screen, which then says so and leads back", async () => {
  const { server } = await renderChange("review");

  await openDiscard();
  await until(() => expect(dialog()?.textContent).toContain("Discard this change?"));
  await press("Discard change");

  await until(() => expect(text()).toContain("The page is back to its live content."));
  // The version of the change on screen, not the page's newer one: edits saved since are refused, not discarded unseen
  expect(mine.version).not.toBe(waitingPage.version);
  expect(discards(server.sent)).toEqual([
    {
      method: "POST",
      path: `/pages/${PAGE}/revision/discard`,
      body: { expected_version: mine.version },
    },
  ]);
  expect(text()).not.toContain("Nothing is waiting for review on this page");
  expect(host.querySelector('a[href="/reviews"]')?.textContent).toBe("Back to the review queue");
  // A site page: no category and no parent
  expect(host.querySelector(`a[href="/site-pages/${PAGE}"]`)?.textContent).toBe("Open the page");
  expect(
    client
      .getQueryData<ReviewQueueEntry[]>(["content", "review-queue"])
      ?.map((item) => item.page_id),
  ).toEqual([]);
  await until(() => expect(document.activeElement?.textContent).toContain("Change discarded"));
});

test("a page in a service leads back to it in its service after a discard", async () => {
  const SERVICE = "66666666-6666-4666-8666-666666666666";

  const service = (id: string, url: string): ServiceSummary => ({
    id,
    url,
    title: url,
    category: { slug: "money", title: "Money" },
    visibility: "public",
    form_id: null,
    has_start_page: false,
    page_count: 2,
    updated_at: VERSION,
  });

  const inService: ApiPage = {
    ...livePage,
    category_id: "77777777-7777-4777-8777-777777777777",
    parent_id: SERVICE,
  };

  const { server } = await renderChange("review");
  // Listed first, and its url starts the page's but isn't a parent of it
  server.services([
    service("88888888-8888-4888-8888-888888888888", "/money/severance"),
    service(SERVICE, "/money"),
  ]);
  server.answer(() => {
    server.replace(null);

    return Response.json(inService);
  });

  await openDiscard();
  await press("Discard change");

  await until(() =>
    expect(host.querySelector(`a[href="/services/${SERVICE}/${PAGE}"]`)?.textContent).toBe(
      "Open the page",
    ),
  );
  expect(host.querySelector(`a[href="/site-pages/${PAGE}"]`)).toBeNull();
});

test("cancelling a discard from the review screen changes nothing", async () => {
  const { server } = await renderChange("review");

  await openDiscard();
  await press("Cancel");
  await until(() => expect(dialog()).toBeNull());

  expect(server.sent).toEqual([]);
  expect(text()).toContain("Waiting for review");
  expect(discardButton()).toBeDefined();
});

test.each([
  {
    name: "a version saved since",
    status: 409,
    body: { error: "version_conflict", message: "Changed elsewhere." },
  },
  {
    name: "a refusal",
    status: 403,
    body: { error: "forbidden", message: "Changed elsewhere." },
  },
])("a discard from the review screen refused for $name says why in the dialog", async (refused) => {
  const { server } = await renderChange("review");
  server.answer(() => Response.json(refused.body, { status: refused.status }));

  await openDiscard();
  await press("Discard change");

  await until(() => expect(dialog()?.textContent).toContain("Changed elsewhere."));
  expect(text()).toContain("Waiting for review");
});

test("a change that went from the queue before its discard was sent sends nothing, and its row goes", async () => {
  const { server } = await renderChange("queue");
  // Published, rejected or discarded elsewhere since the queue was read
  server.replace(null);

  await openDiscard();
  await press("Discard change");

  await until(() =>
    expect(dialog()?.textContent).toContain("The change could not be discarded. Try again."),
  );
  await until(() => expect(text()).toContain("Nothing is waiting for review"));
  expect(server.sent).toEqual([]);
});

test("a discard from the review screen whose answer was lost is confirmed by reading the page back", async () => {
  const { server, land } = await renderChange("review");
  server.answer(() => {
    land();
    throw new TypeError("Lost response");
  });

  await openDiscard();
  await press("Discard change");

  await until(() => expect(text()).toContain("The page is back to its live content."));
  expect(discards(server.sent)).toHaveLength(1);
});

const renderRemoval = (screen: "queue" | "review", roles?: string[]) =>
  render(screen, roles, undefined, undefined, removal);

test("the queue marks a request that removes a page, and says the deploy import submitted it", async () => {
  await renderRemoval("queue");

  await until(() => expect(text()).toContain("Submitted by the deploy import on"));
  expect(host.querySelector("li")?.textContent).toContain("Removes the page");
});

test("the queue doesn't mark a change that keeps the page", async () => {
  await render("queue");

  await until(() => expect(text()).toContain("Submitted by Ada Editor"));
  expect(text()).not.toContain("Removes the page");
});

test.each([
  { who: "an approver", roles: ["approver"] },
  { who: "an editor", roles: ["editor"] },
])("a removal's review screen tells $who which page approving deletes", async ({ roles }) => {
  await renderRemoval("review", roles);
  await shown();

  await until(() => expect(text()).toContain("Submitted by the deploy import on"));
  expect(text()).toContain("Approving this deletes “Severance pay” (/money/severance-pay)");
  expect(text()).not.toContain("matches the live page");
  expect(button("Approve and publish")).toBeUndefined();
});

type Visibility = ApiPage["visibility"];

/** The deploy import's request to change who can see the page (#4570). */
const visibilityRequest = (live: Visibility, proposed: Visibility): ApiRevision => ({
  ...removal,
  kind: "visibility",
  fields: { ...revision.fields, visibility: proposed },
  changes: [{ field: "visibility", live, proposed }],
});

const SEES_PAGE = /citizens (will|now) see/i;

test.each([
  {
    live: "public",
    proposed: "preview",
    approve: "Approve and hide page",
    asks: "Citizens will no longer see it at /money/severance-pay",
    says: "Citizens no longer see it on the site.",
    seen: false,
  },
  {
    live: "public",
    proposed: "draft",
    approve: "Approve and hide page",
    asks: "Citizens will no longer see it at /money/severance-pay",
    says: "Citizens no longer see it on the site.",
    seen: false,
  },
  {
    live: "preview",
    proposed: "draft",
    approve: "Approve change",
    asks: "Citizens can't see the page at /money/severance-pay now",
    says: "Citizens still can't see the page.",
    seen: false,
  },
  {
    live: "draft",
    proposed: "preview",
    approve: "Approve change",
    asks: "Citizens can't see the page at /money/severance-pay now",
    says: "Citizens still can't see the page.",
    seen: false,
  },
  {
    live: "preview",
    proposed: "public",
    approve: "Approve and publish",
    asks: "Citizens will see it at /money/severance-pay",
    says: "Citizens now see it on the live page.",
    seen: true,
  },
] as const)(
  "approving a $live page becoming $proposed says what citizens see, even when the answer is lost",
  async ({ live, proposed, approve, asks, says, seen }) => {
    const request = visibilityRequest(live, proposed);
    const { server, router } = await render("review", undefined, undefined, undefined, request);
    await shown();
    await until(() => expect(text()).toContain("Submitted by the deploy import on"));
    server.pageRead(() => Response.json({ ...publishedPage, visibility: proposed }));
    server.answer(() => {
      server.replace(null);
      throw new TypeError("Lost answer");
    });

    await press(approve);
    await until(() => expect(dialog()?.textContent).toContain(asks));
    expect(SEES_PAGE.test(text())).toBe(seen);
    await until(() =>
      expect([...dialog()!.querySelectorAll("button")].at(-1)!.disabled).toBe(false),
    );
    await confirmDecision();

    await until(() => expect(router.state.location.pathname).toBe("/reviews"));
    await until(() => expect(text()).toContain(says));
    expect(server.sent).toHaveLength(1);
  },
);

test.each([
  {
    live: "draft",
    proposed: "public",
    approve: "Approve and publish",
    asks: "Citizens will see it at /money/severance-pay straight away if every page above it is public.",
    says: "Citizens can see it on the live page if every page above it is public.",
  },
  {
    live: "public",
    proposed: "preview",
    approve: "Approve and hide page",
    asks: "Citizens won't see it at /money/severance-pay, even if every page above it is public.",
    says: "Citizens can't see it on the site.",
  },
] as const)(
  "approving a $live sub-page becoming $proposed doesn't promise a change that a hidden page above it prevents",
  async ({ live, proposed, approve, asks, says }) => {
    const parent_id = "66666666-6666-4666-8666-666666666666";
    const request = visibilityRequest(live, proposed);

    const { server } = await render("review", undefined, undefined, undefined, {
      ...request,
      fields: { ...request.fields, parent_id },
    });

    await shown();
    server.answer(() => {
      server.replace(null);

      return Response.json({ ...publishedPage, visibility: proposed, parent_id });
    });

    await press(approve);
    await until(() => expect(dialog()?.textContent).toContain(asks));
    await until(() =>
      expect([...dialog()!.querySelectorAll("button")].at(-1)!.disabled).toBe(false),
    );
    await confirmDecision();

    await until(() => expect(text()).toContain(says));
  },
);

test("hiding a page doesn't wait for its links to be checked", async () => {
  await render(
    "review",
    undefined,
    "[Apply](/money/apply)",
    () => new Promise<Response>(() => {}),
    visibilityRequest("public", "preview"),
  );
  await shown();
  await press("Approve and hide page");
  await until(() => expect(dialog()).not.toBeNull());

  expect(dialog()?.textContent).not.toContain("Checking its links");
  expect([...dialog()!.querySelectorAll("button")].at(-1)!.disabled).toBe(false);
});

test("hiding a page whose answer was lost, with the page still public, says we don't know if it was hidden", async () => {
  const { server, router } = await render(
    "review",
    undefined,
    undefined,
    undefined,
    visibilityRequest("public", "preview"),
  );

  await shown();
  server.pageRead(() => Response.json(publishedPage));
  server.answer(() => {
    server.replace(null);
    throw new TypeError("Lost answer");
  });

  await press("Approve and hide page");
  await until(() => expect(dialog()).not.toBeNull());
  await confirmDecision();

  await until(() =>
    expect(dialog()?.textContent).toContain("we don't know if the page was hidden"),
  );
  expect(router.state.location.pathname).toBe(`/reviews/${PAGE}`);
});

test("approving a removal deletes the page at the version reviewed, and returns to the queue", async () => {
  const { server, router } = await renderRemoval("review");
  await shown();
  server.answer(() => {
    server.replace(null);

    return new Response(null, { status: 204 });
  });

  await press("Approve and delete page");
  await until(() => expect(dialog()?.textContent).toContain("Delete this page?"));
  expect(dialog()?.textContent).toContain("“Severance pay” (/money/severance-pay)");
  await confirmDecision();

  await until(() => expect(router.state.location.pathname).toBe("/reviews"));
  expect(server.sent).toEqual([
    {
      method: "POST",
      path: `/pages/${PAGE}/revision/publish`,
      body: { expected_version: removal.version },
    },
  ]);
  expect(text()).toContain("Page deleted");
  expect(text()).not.toContain("Citizens now see it");
  expect(client.getQueryData<ReviewQueueEntry[]>(["content", "review-queue"])).toEqual([]);
  expect(document.activeElement?.id).toBe("workspace-content");
});

test("a removal whose answer was lost is confirmed by the page having gone", async () => {
  const { server, router } = await renderRemoval("review");
  await shown();
  server.answer(() => {
    server.replace(null);
    throw new TypeError("Lost answer");
  });

  await press("Approve and delete page");
  await until(() => expect(dialog()).not.toBeNull());
  await confirmDecision();

  await until(() => expect(router.state.location.pathname).toBe("/reviews"));
  expect(text()).toContain("Page deleted");
  expect(server.sent).toHaveLength(1);
});

test("a removal whose answer was lost, with the page still there, says we don't know if it was deleted", async () => {
  const { server, router } = await renderRemoval("review");
  await shown();
  server.pageRead(() => Response.json(publishedPage));
  server.answer(() => {
    throw new TypeError("Lost answer");
  });

  await press("Approve and delete page");
  await until(() => expect(dialog()).not.toBeNull());
  await confirmDecision();

  await until(() =>
    expect(dialog()?.textContent).toContain("we don't know if the page was deleted"),
  );
  expect(router.state.location.pathname).toBe(`/reviews/${PAGE}`);
});

test("a page that can't be removed yet because it has sub-pages says why, and stays under review", async () => {
  const { server, router } = await renderRemoval("review");
  await shown();
  const why = "This page has sub-pages. Move or delete them before deleting it.";
  server.answer(() =>
    Response.json(
      { error: "validation_failed", errors: [{ field: "id", message: why }] },
      { status: 422 },
    ),
  );

  await press("Approve and delete page");
  await until(() => expect(dialog()).not.toBeNull());
  await confirmDecision();

  await until(() => expect(dialog()?.textContent).toContain(why));
  expect(router.state.location.pathname).toBe(`/reviews/${PAGE}`);
});

test("rejecting a removal keeps the page, and doesn't promise its comment to an editor", async () => {
  const { server, router } = await renderRemoval("review");
  await shown();
  server.answer(() => {
    const kept: ApiRevision = { ...rejected, ...removal, version: 2, status: "rejected" };
    server.replace(kept);

    return Response.json(kept);
  });

  await press("Reject");
  await until(() => expect(dialog()?.textContent).toContain("The page stays as it is."));
  expect(dialog()?.textContent).not.toContain("editor");
  await enterComment("Still needed.");
  await confirmDecision();

  await until(() => expect(router.state.location.pathname).toBe("/reviews"));
  expect(text()).toContain("Request rejected");
  expect(text()).not.toContain("The editor sees your comment");
});
