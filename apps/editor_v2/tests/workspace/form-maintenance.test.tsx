/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setupServer } from "msw/node";
import { createOpenApiHttp } from "openapi-msw";
import { act } from "react";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { createEditorApi } from "../../src/api/client";
import type { paths } from "../../src/api/openapi";
import { FormMaintenance } from "../../src/workspace/form-maintenance";
import { renderInPage } from "../helpers/page-editor";

const http = createOpenApiHttp<paths>({ baseUrl: "http://localhost:3020" });

const server = setupServer();

// A request no handler expected fails the test, even when the screen catches its error
const unexpected: string[] = [];

beforeAll(() =>
  server.listen({
    onUnhandledRequest: (request) => unexpected.push(`${request.method} ${request.url}`),
  }),
);

afterEach(() => {
  server.resetHandlers();
  const seen = unexpected.splice(0);
  expect(seen).toEqual([]);
});

afterAll(() => server.close());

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
