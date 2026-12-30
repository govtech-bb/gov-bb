/** @vitest-environment jsdom */
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { setupServer } from "msw/node";
import { createOpenApiHttp } from "openapi-msw";
import { act } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { createEditorApi, type ApiPage, type ApiRevision } from "../../src/api/client";
import type { paths } from "../../src/api/openapi";
import { FormMaintenance } from "../../src/workspace/form-maintenance";
import type { PageSession } from "../../src/workspace/page-session";
import { RemotePagePane } from "../../src/workspace/remote-page-pane";
import { renderInPage } from "../helpers/page-editor";

const http = createOpenApiHttp<paths>({ baseUrl: "http://localhost:3020" });

const server = setupServer();

// A request no handler expected fails the test, even when the screen catches its error
const unexpected: string[] = [];

beforeAll(() => {
  server.listen({
    onUnhandledRequest: (request) => unexpected.push(`${request.method} ${request.url}`),
  });
  // React Query tells the screen about a read in a later timer by default; in a microtask, act() waits for it, so a
  // test sees the screen after the read, not before it
  notifyManager.setScheduler(queueMicrotask);
});

afterEach(() => {
  server.resetHandlers();
  const seen = unexpected.splice(0);
  expect(seen).toEqual([]);
});

afterAll(() => {
  server.close();
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
});

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});

type Me = paths["/editor/me"]["get"]["responses"][200]["content"]["application/json"];

// How many times the editor read who is signed in
let meReads = 0;

/** The signed-in employee: an approver holds `forms:maintain`, an editor doesn't. */
const signedIn = (permissions: Me["permissions"]) =>
  http.get("/editor/me", ({ response }) => {
    meReads++;

    return response(200).json({
      id: "me",
      email: "me@govtech.bb",
      name: "Me",
      roles: ["reader"],
      permissions,
      tourCompletedAt: null,
      contentCopiedFrom: null,
    });
  });

const form = (underMaintenance: boolean) =>
  http.get("/forms/{formId}", ({ params, response }) =>
    response(200).json({ form_id: params.formId, under_maintenance: underMaintenance }),
  );

async function show() {
  meReads = 0;
  const api = createEditorApi("http://localhost:3020");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });

  await renderInPage(
    <QueryClientProvider client={client}>
      <FormMaintenance api={api} formId="apply-for-a-permit" />
    </QueryClientProvider>,
  );

  return client;
}

const waitFor = (assertion: () => void) =>
  act(async () => {
    await vi.waitFor(assertion);
  });

const text = () => document.body.textContent ?? "";

const button = (label: string) =>
  [...document.querySelectorAll("button")].find((item) => item.textContent === label);

const dialog = () => document.querySelector('[role="alertdialog"]');

test("says whether the page's form is open or under maintenance", async () => {
  server.use(signedIn(["content:read"]), form(false));
  await show();
  await waitFor(() => expect(text()).toContain("Open"));
  expect(text()).not.toContain("Under maintenance");
});

test("an approver confirms taking the form down, and the form shows as under maintenance", async () => {
  const sent: unknown[] = [];

  server.use(
    signedIn(["content:read", "pages:publish", "forms:maintain"]),
    form(false),
    http.put("/forms/{formId}/maintenance", async ({ params, request, response }) => {
      const body = await request.json();
      sent.push({ formId: params.formId, ...body });

      return response(200).json({
        form_id: params.formId,
        under_maintenance: body.under_maintenance,
      });
    }),
  );

  await show();
  await waitFor(() => expect(button("Take form down…")).toBeDefined());
  await act(async () => button("Take form down…")?.click());
  // Nothing is sent until it's confirmed
  expect(sent).toEqual([]);
  await act(async () => button("Take form down")?.click());
  await waitFor(() => expect(text()).toContain("Under maintenance"));
  expect(sent).toEqual([{ formId: "apply-for-a-permit", under_maintenance: true }]);
  expect(button("Bring form back…")).toBeDefined();
  await waitFor(() => expect(dialog()).toBeNull());
});

test("an approver brings a form back from maintenance", async () => {
  const sent: unknown[] = [];

  server.use(
    signedIn(["content:read", "forms:maintain"]),
    form(true),
    http.put("/forms/{formId}/maintenance", async ({ params, request, response }) => {
      const body = await request.json();
      sent.push(body);

      return response(200).json({
        form_id: params.formId,
        under_maintenance: body.under_maintenance,
      });
    }),
  );

  await show();
  await waitFor(() => expect(button("Bring form back…")).toBeDefined());
  await act(async () => button("Bring form back…")?.click());
  await act(async () => button("Bring form back")?.click());
  await waitFor(() => expect(button("Take form down…")).toBeDefined());
  expect(sent).toEqual([{ under_maintenance: false }]);
});

test("someone without forms:maintain sees the state and why they can't change it", async () => {
  server.use(signedIn(["content:read", "pages:edit"]), form(true));
  await show();
  // Once the permissions have been read, not while they load
  await waitFor(() => expect(meReads).toBe(1));
  await waitFor(() => expect(text()).toContain("Under maintenance"));
  expect(text()).toContain("Only approvers can take a form down or bring it back.");
  expect(document.querySelector("button")).toBeNull();
});

test("a form id api_v2 has no form for says so, with no button", async () => {
  server.use(
    signedIn(["content:read", "forms:maintain"]),
    http.get("/forms/{formId}", ({ response }) =>
      response(404).json({ error: "not_found", message: "Form not found" }),
    ),
  );

  await show();
  await waitFor(() => expect(text()).toContain("No form has this ID"));
  expect(document.querySelector("button")).toBeNull();
});

test("a refused change says why in the dialog and keeps the form's state", async () => {
  server.use(
    signedIn(["content:read", "forms:maintain"]),
    form(false),
    http.put("/forms/{formId}/maintenance", ({ response }) =>
      response(403).json({
        error: "forbidden",
        message: "You don't have permission to take a form down for maintenance",
      }),
    ),
  );

  await show();
  await waitFor(() => expect(button("Take form down…")).toBeDefined());
  await act(async () => button("Take form down…")?.click());
  await act(async () => button("Take form down")?.click());
  await waitFor(() =>
    expect(text()).toContain("You don't have permission to take a form down for maintenance"),
  );
  // The dialog stays open to try again or cancel; the form still shows as open
  expect(button("Take form down")).toBeDefined();
  expect(text()).toContain("Open");
  expect(text()).not.toContain("Under maintenance");
  // Asked again, the dialog starts without the last attempt's error
  await act(async () => button("Cancel")?.click());
  await waitFor(() => expect(dialog()).toBeNull());
  await act(async () => button("Take form down…")?.click());
  await waitFor(() => expect(dialog()).not.toBeNull());
  expect(text()).not.toContain("You don't have permission");
});

test("a change to a form that has gone since it was read says so", async () => {
  server.use(
    signedIn(["content:read", "forms:maintain"]),
    form(false),
    http.put("/forms/{formId}/maintenance", ({ response }) =>
      response(404).json({ error: "not_found", message: "No form with id apply-for-a-permit" }),
    ),
  );

  await show();
  await waitFor(() => expect(button("Take form down…")).toBeDefined());
  await act(async () => button("Take form down…")?.click());
  await act(async () => button("Take form down")?.click());
  await waitFor(() => expect(text()).toContain("No form has this ID"));
});

test("while the permissions load, nobody is told the control is only for approvers", async () => {
  const me = Promise.withResolvers<void>();

  server.use(
    http.get("/editor/me", async ({ response }) => {
      await me.promise;

      return response(200).json({
        id: "me",
        email: "me@govtech.bb",
        name: "Me",
        roles: ["approver"],
        permissions: ["content:read", "forms:maintain"],
        tourCompletedAt: null,
        contentCopiedFrom: null,
      });
    }),
    form(false),
  );

  await show();
  await waitFor(() => expect(text()).toContain("Open"));
  expect(text()).not.toContain("Only approvers");
  expect(button("Take form down…")).toBeUndefined();
  await act(async () => me.resolve());
  await waitFor(() => expect(button("Take form down…")).toBeDefined());
});

test("when who is signed in can't be read, it says the permissions couldn't be checked", async () => {
  server.use(
    http.get("/editor/me", ({ response }) =>
      response(503).json({ error: "unavailable", message: "Try again later" }),
    ),
    form(false),
  );

  await show();
  await waitFor(() => expect(text()).toContain("We couldn’t check your permissions"));
  expect(text()).toContain("Open");
  expect(text()).not.toContain("Only approvers");
  expect(button("Take form down…")).toBeUndefined();
});

test("a failed read in the background keeps the status read last", async () => {
  server.use(signedIn(["content:read", "forms:maintain"]), form(true));
  const client = await show();
  await waitFor(() => expect(text()).toContain("Under maintenance"));

  let failed = 0;
  server.use(
    http.get("/forms/{formId}", ({ response }) => {
      failed++;

      return response(500).json({ error: "internal", message: "Storage failed" });
    }),
  );
  await act(() => client.refetchQueries({ queryKey: ["content", "form"] }));

  expect(failed).toBe(1);
  expect(text()).toContain("Under maintenance");
  expect(text()).not.toContain("couldn’t check whether this form is open");
  expect(button("Bring form back…")).toBeDefined();
});

test("a read sent before a change can't bring back the status from before it", async () => {
  server.use(
    signedIn(["content:read", "forms:maintain"]),
    form(false),
    http.put("/forms/{formId}/maintenance", async ({ params, request, response }) =>
      response(200).json({
        form_id: params.formId,
        under_maintenance: (await request.json()).under_maintenance,
      }),
    ),
  );
  const client = await show();
  await waitFor(() => expect(button("Take form down…")).toBeDefined());

  // A read that starts before the change and answers after it, with the form still open
  const late = Promise.withResolvers<void>();
  let reading = false;
  server.use(
    http.get("/forms/{formId}", async ({ params, response }) => {
      reading = true;
      await late.promise;

      return response(200).json({ form_id: params.formId, under_maintenance: false });
    }),
  );
  let refetch: Promise<void> | undefined;
  await act(async () => {
    refetch = client.refetchQueries({ queryKey: ["content", "form"] });
  });
  await waitFor(() => expect(reading).toBe(true));

  await act(async () => button("Take form down…")?.click());
  await act(async () => button("Take form down")?.click());
  await waitFor(() => expect(text()).toContain("Under maintenance"));

  await act(async () => {
    late.resolve();
    await refetch;
  });
  expect(client.isFetching()).toBe(0);
  expect(text()).toContain("Under maintenance");
  expect(button("Bring form back…")).toBeDefined();
});

test.each([
  { name: "taking the form down", from: false, opens: "Take form down…" },
  { name: "bringing the form back", from: true, opens: "Bring form back…" },
])(
  "a read while $name waits for confirmation, showing it already done, closes the dialog and sends nothing",
  async ({ from, opens }) => {
    const sent: unknown[] = [];

    server.use(
      signedIn(["content:read", "forms:maintain"]),
      form(from),
      http.put("/forms/{formId}/maintenance", async ({ params, request, response }) => {
        const body = await request.json();

        sent.push(body);

        return response(200).json({
          form_id: params.formId,
          under_maintenance: body.under_maintenance,
        });
      }),
    );
    const client = await show();

    await waitFor(() => expect(button(opens)).toBeDefined());
    await act(async () => button(opens)?.click());
    await waitFor(() => expect(dialog()).not.toBeNull());

    // Someone else did it meanwhile, and the version poll reads the form again
    server.use(form(!from));
    await act(() => client.invalidateQueries({ queryKey: ["content"] }));

    await waitFor(() => expect(dialog()).toBeNull());
    expect(sent).toEqual([]);
    expect(text()).toContain(from ? "Open" : "Under maintenance");
  },
);

const PAGE_ID = "44444444-4444-4444-8444-444444444444";

/** A public page that starts a form. */
const permitPage: ApiPage = {
  version: 1,
  id: PAGE_ID,
  url: "/business/apply-for-a-permit",
  slug: "apply-for-a-permit",
  category_id: null,
  parent_id: "22222222-2222-4222-8222-222222222222",
  title: "Apply for a permit",
  description: null,
  visibility: "public",
  form_id: "apply-for-a-permit",
  body_markdown: "How to apply.",
  frontmatter: {},
  published_at: "2026-10-07T12:00:00.000Z",
  created_at: "2026-10-07T12:00:00.000Z",
  updated_at: "2026-10-07T12:00:00.000Z",
  pending_revision: null,
  last_edited_by: null,
};

/** A change open on `permitPage` that makes it start `proposed` instead. */
const formChange = (
  status: "draft" | "submitted" | "rejected",
  proposed: string | null,
): ApiRevision => ({
  id: "revision-1",
  page_id: PAGE_ID,
  kind: "edit",
  version: 2,
  status,
  comment: null,
  fields: { ...permitPage, form_id: proposed },
  live_updated_at: permitPage.updated_at,
  updated_at: permitPage.updated_at,
  created_by: "someone",
  submitted_by: status === "draft" ? null : "someone",
  contributors: [],
  submitted_at: null,
  decided_by: null,
  decided_at: null,
  created_at: permitPage.created_at,
  changes: [{ field: "form_id", live: permitPage.form_id, proposed }],
});

/** The forms api_v2 was asked about, in order. */
let formsRead: string[] = [];

/** Every form is open, and each read is noted in `formsRead`. */
const openForms = http.get("/forms/{formId}", ({ params, response }) => {
  formsRead.push(params.formId);

  return response(200).json({ form_id: params.formId, under_maintenance: false });
});

/** Opens `read` in the page pane for an approver, as the workspace does. */
async function showPage(read: ApiPage, ...handlers: Parameters<typeof server.use>) {
  formsRead = [];
  server.use(
    signedIn(["content:read", "pages:edit", "pages:publish", "forms:maintain"]),
    http.get("/pages/{id}", ({ response }) => response(200).json(read)),
    http.get("/editor/categories", ({ response }) => response(200).json({ categories: [] })),
    http.get("/categories", ({ response }) => response(200).json({ categories: [] })),
    http.get("/services", ({ response }) => response(200).json([])),
    openForms,
    ...handlers,
  );
  const api = createEditorApi("http://localhost:3020");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });

  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory({ initialEntries: ["/services"] }),
  });

  let session: PageSession | undefined;

  await renderInPage(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <RemotePagePane
          api={api}
          id={PAGE_ID}
          active
          onSession={(_id, current) => {
            session = current;
          }}
        />
      </QueryClientProvider>
    </RouterContextProvider>,
  );
  await waitFor(() => expect(session).toBeDefined());

  return { session: () => session!, client };
}

/** The page settings' Form section, once it shows. */
const formSection = () =>
  [...document.querySelectorAll("section, [role=group]")].find((item) =>
    item.querySelector("h2, h3, legend")?.textContent?.startsWith("Form"),
  );

test("a page that starts a form shows the form's status in its own section", async () => {
  await showPage(permitPage);
  await waitFor(() => expect(button("Take form down…")).toBeDefined());

  expect(formSection()?.textContent).toContain("Open");
  expect(formsRead).toEqual(["apply-for-a-permit"]);
});

test("a page without a form has no Form section and reads no form", async () => {
  await showPage({ ...permitPage, form_id: null });
  await waitFor(() => expect(text()).toContain("Apply for a permit"));

  expect(formSection()).toBeUndefined();
  expect(button("Take form down…")).toBeUndefined();
  expect(formsRead).toEqual([]);
});

test("a form ID typed but not saved doesn't change which form the section reads", async () => {
  await showPage(permitPage);
  await waitFor(() => expect(button("Take form down…")).toBeDefined());

  const field = [...document.querySelectorAll("label")].find((label) =>
    label.textContent?.startsWith("Form ID"),
  )?.control;

  if (!(field instanceof HTMLInputElement)) throw new Error("Expected the Form ID field");

  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      field,
      "renew-a-permit",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await waitFor(() => expect(field.value).toBe("renew-a-permit"));

  expect(formsRead).toEqual(["apply-for-a-permit"]);
  expect(button("Take form down…")).toBeDefined();
});

test("undo keys in the form's dialog leave the page's edits alone", async () => {
  const { session } = await showPage(permitPage);
  await waitFor(() => expect(button("Take form down…")).toBeDefined());
  await act(async () => {
    session().store.edit(session().store.getSnapshot().source + "\n\nKeep this.");
    expect(session().store.apply()).toBe(true);
  });

  await act(async () => button("Take form down…")?.click());
  await waitFor(() => expect(dialog()).not.toBeNull());

  for (const modifier of [{ metaKey: true }, { ctrlKey: true }])
    await act(async () => {
      button("Take form down")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "z", bubbles: true, cancelable: true, ...modifier }),
      );
    });

  expect(session().store.getSnapshot().source).toContain("Keep this.");
});

test.each(["draft", "submitted", "rejected"] as const)(
  "with a %s change to its form ID, the section acts on the form citizens use now",
  async (status) => {
    const sent: string[] = [];

    await showPage(
      { ...permitPage, form_id: "renew-a-permit", pending_revision: { status, comment: null } },
      http.get("/pages/{id}/revision", ({ response }) =>
        response(200).json(formChange(status, "renew-a-permit")),
      ),
      http.put("/forms/{formId}/maintenance", ({ params, response }) => {
        sent.push(params.formId);

        return response(200).json({ form_id: params.formId, under_maintenance: true });
      }),
    );
    await waitFor(() => expect(button("Take form down…")).toBeDefined());
    await act(async () => button("Take form down…")?.click());
    await act(async () => button("Take form down")?.click());
    await waitFor(() => expect(text()).toContain("Under maintenance"));

    expect(formsRead).toEqual(["apply-for-a-permit"]);
    expect(sent).toEqual(["apply-for-a-permit"]);
  },
);

test("a change that removes the form ID still shows the live form", async () => {
  await showPage(
    { ...permitPage, form_id: null, pending_revision: { status: "submitted", comment: null } },
    http.get("/pages/{id}/revision", ({ response }) =>
      response(200).json(formChange("submitted", null)),
    ),
  );

  await waitFor(() => expect(button("Take form down…")).toBeDefined());
  expect(formsRead).toEqual(["apply-for-a-permit"]);
});

test("with a change open, the section waits for the change before reading any form", async () => {
  const change = Promise.withResolvers<void>();

  await showPage(
    {
      ...permitPage,
      form_id: "renew-a-permit",
      pending_revision: { status: "draft", comment: null },
    },
    http.get("/pages/{id}/revision", async ({ response }) => {
      await change.promise;

      return response(200).json(formChange("draft", "renew-a-permit"));
    }),
  );
  await waitFor(() => expect(formSection()?.textContent).toContain("Checking…"));
  expect(formsRead).toEqual([]);

  await act(async () => change.resolve());
  await waitFor(() => expect(button("Take form down…")).toBeDefined());
  expect(formsRead).toEqual(["apply-for-a-permit"]);
});

test("a change that keeps the form ID uses the page's form", async () => {
  await showPage(
    { ...permitPage, pending_revision: { status: "draft", comment: null } },
    http.get("/pages/{id}/revision", ({ response }) =>
      response(200).json({
        ...formChange("draft", permitPage.form_id),
        changes: [{ field: "title", live: "Apply for a permit", proposed: "Apply for a licence" }],
      }),
    ),
  );

  await waitFor(() => expect(button("Take form down…")).toBeDefined());
  expect(formsRead).toEqual(["apply-for-a-permit"]);
});

/** What api_v2 answers once someone else publishes the change to `renew-a-permit`: the page starts that form now. */
const published = (version: number) =>
  http.get("/pages/{id}", ({ response }) =>
    response(200).json({ ...permitPage, version, form_id: "renew-a-permit" }),
  );

/** Takes the section's form down, and gives the forms the PUT went to. */
async function takeFormDown(sent: string[]) {
  server.use(
    http.put("/forms/{formId}/maintenance", ({ params, response }) => {
      sent.push(params.formId);

      return response(200).json({ form_id: params.formId, under_maintenance: true });
    }),
  );
  await act(async () => button("Take form down…")?.click());
  await act(async () => button("Take form down")?.click());
  await waitFor(() => expect(text()).toContain("Under maintenance"));
}

test("a form ID change published while the page is open moves the section to the new form", async () => {
  const { client } = await showPage(permitPage);
  await waitFor(() => expect(button("Take form down…")).toBeDefined());

  server.use(published(2));
  // The version poll reads the page again
  await act(() => client.refetchQueries({ queryKey: ["content", "page", PAGE_ID] }));
  await waitFor(() => expect(formsRead).toContain("renew-a-permit"));

  const sent: string[] = [];
  await takeFormDown(sent);
  expect(sent).toEqual(["renew-a-permit"]);
});

test("a change published while the page is open, from a change it was opened with, moves the section to its form", async () => {
  const { client } = await showPage(
    {
      ...permitPage,
      version: 2,
      form_id: "renew-a-permit",
      pending_revision: { status: "submitted", comment: null },
    },
    http.get("/pages/{id}/revision", ({ response }) =>
      response(200).json(formChange("submitted", "renew-a-permit")),
    ),
  );

  await waitFor(() => expect(button("Take form down…")).toBeDefined());
  expect(formsRead).toEqual(["apply-for-a-permit"]);

  server.use(
    published(3),
    http.get("/pages/{id}/revision", ({ response }) =>
      response(404).json({
        error: "not_found",
        message: `No pending revision for page ${PAGE_ID}`,
      }),
    ),
  );
  await act(() => client.refetchQueries({ queryKey: ["content"] }));
  await waitFor(() => expect(formsRead).toContain("renew-a-permit"));

  const sent: string[] = [];
  await takeFormDown(sent);
  expect(sent).toEqual(["renew-a-permit"]);
});

test("a change read before the page's latest version isn't used for its form", async () => {
  const { client } = await showPage(
    {
      ...permitPage,
      version: 2,
      form_id: "renew-a-permit",
      pending_revision: { status: "submitted", comment: null },
    },
    http.get("/pages/{id}/revision", ({ response }) =>
      response(200).json(formChange("submitted", "renew-a-permit")),
    ),
  );

  await waitFor(() => expect(button("Take form down…")).toBeDefined());

  // Published, then a new change saved over it; the new change can't be read
  server.use(
    http.get("/pages/{id}", ({ response }) =>
      response(200).json({
        ...permitPage,
        version: 4,
        form_id: "renew-a-permit",
        pending_revision: { status: "draft", comment: null },
      }),
    ),
    http.get("/pages/{id}/revision", ({ response }) =>
      response(500).json({ error: "internal", message: "Storage failed" }),
    ),
  );
  await act(() => client.refetchQueries({ queryKey: ["content"] }));

  await waitFor(() => expect(button("Take form down…")).toBeUndefined());
  expect(formSection()?.textContent).not.toContain("Open");
});
