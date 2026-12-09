/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { expect, test, vi } from "vitest";
import { createEditorApi, type FormSummary } from "../../src/api/client";
import { FormsScreen } from "../../src/workspace/forms-screen";
import { renderInPage } from "../helpers/page-editor";

const forms: FormSummary[] = [
  { form_id: "apply-for-a-permit", title: "Apply for a permit" },
  { form_id: "renew-a-licence", title: "Renew a licence" },
];

async function show(reply: () => Promise<Response>) {
  const fetch = vi.fn(reply);
  vi.stubGlobal("fetch", fetch);
  const api = createEditorApi("http://localhost:3020");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });

  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory({ initialEntries: ["/forms"] }),
  });

  await renderInPage(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <main id="workspace-content" tabIndex={-1}>
          <FormsScreen api={api} />
        </main>
      </QueryClientProvider>
    </RouterContextProvider>,
  );

  return { fetch };
}

const waitFor = (assertion: () => void) =>
  act(async () => {
    await vi.waitFor(assertion);
  });

test("shows a loading state, then each form's title and id", async () => {
  let answer: (response: Response) => void = () => {};

  const response = new Promise<Response>((resolve) => {
    answer = resolve;
  });

  const h = await show(() => response);
  expect(document.body.textContent).toContain("Loading forms");
  await act(async () => answer(Response.json({ forms })));
  await waitFor(() =>
    expect(
      [...document.querySelectorAll('ul[aria-label="Forms"] > li')].map((row) =>
        [...row.children].map((line) => line.textContent),
      ),
    ).toEqual([
      ["Apply for a permit", "apply-for-a-permit"],
      ["Renew a licence", "renew-a-licence"],
    ]),
  );
  expect(h.fetch).toHaveBeenCalledWith("http://localhost:3020/editor/forms", expect.anything());
});

test("distinguishes no forms from a failed read, and lets a failed read retry", async () => {
  let status = 503;
  const h = await show(async () => Response.json({ forms: [] }, { status }));
  await waitFor(() => expect(document.body.textContent).toContain("We could not load forms"));
  expect(document.body.textContent).not.toContain("No forms");
  status = 200;

  const retry = [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "Try again",
  );

  expect(retry).toBeDefined();
  await act(async () => retry?.click());
  await waitFor(() => expect(document.body.textContent).toContain("No forms yet"));
  expect(h.fetch).toHaveBeenCalledTimes(2);
});
