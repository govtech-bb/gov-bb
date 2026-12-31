import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { contractQueryOptions } from "@forms/lib";
import type { ClientPrimitive, ClientServiceContract } from "@forms/types";
import { routeTree } from "../routeTree.gen";

function field(fieldId: string): ClientPrimitive {
  return {
    id: `training_${fieldId}`,
    stepId: "training",
    fieldId,
    name: fieldId,
    label: fieldId,
    htmlType: "text",
    disabled: false,
    hidden: false,
  };
}

function openForm(shared = false) {
  const contract: ClientServiceContract = {
    formId: "courses",
    title: "Courses",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    steps: [
      {
        stepId: "training",
        title: "Training",
        fields: shared ? [field("team"), field("course")] : [field("course")],
        behaviours: [
          { type: "repeatable", min: 1, max: shared ? 2 : 3 },
          ...(shared
            ? [{ type: "sharedFields" as const, fieldIds: ["team"] }]
            : []),
        ],
      },
      { stepId: "declaration", title: "Declaration", fields: [] },
    ],
  };
  function mount(url: string) {
    const queryClient = new QueryClient();
    queryClient.setQueryData(
      contractQueryOptions(contract.formId).queryKey,
      contract,
    );
    const history = createMemoryHistory({ initialEntries: [url] });
    const router = createRouter({
      routeTree,
      history,
      context: { queryClient },
    });
    const { unmount } = render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    return { history, unmount };
  }
  let page = mount("/forms/courses?step=training");
  return function reload(url = page.history.location.href) {
    page.unmount();
    page = mount(url);
  };
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

const changeLinks = () =>
  screen.findAllByRole("link", { name: /Change Training/ });
const secondEntry = () =>
  screen.findByRole("heading", { name: "Training — 2" });

async function selectYesFromChange(visitDeclaration = false) {
  const user = userEvent.setup();
  const refresh = openForm();
  await user.type(await screen.findByRole("textbox"), "First aid");
  await user.click(screen.getByRole("radio", { name: "No" }));
  await user.click(screen.getByRole("button", { name: "Continue" }));
  if (visitDeclaration) {
    await changeLinks();
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("button", { name: "Submit" });
    await user.click(screen.getByRole("button", { name: "Previous" }));
  }
  await user.click((await changeLinks())[0]);
  await user.click(await screen.findByRole("radio", { name: "Yes" }));
  return { user, refresh };
}

it.each([false, true])(
  "refresh keeps the blank entry opened from Change (visited declaration: %s)",
  async (visitedDeclaration) => {
    const { user, refresh } = await selectYesFromChange(visitedDeclaration);
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await secondEntry();

    refresh();
    await secondEntry();
    refresh();
    await secondEntry();
    expect(screen.getByRole("textbox")).toHaveValue("");
    await user.type(screen.getByRole("textbox"), "Safety");
    await user.click(screen.getByRole("radio", { name: "No" }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByText("Safety");
    refresh();
    expect(await screen.findByText("First aid")).toBeInTheDocument();
    expect(screen.getByText("Safety")).toBeInTheDocument();
  },
);

it("does not add an entry when Yes was selected on Change without Continue", async () => {
  const { refresh } = await selectYesFromChange();
  refresh("/forms/courses?step=check-your-answers");
  expect(await changeLinks()).toHaveLength(1);
});

it("restores a blank shared-group entry until Previous and No remove it", async () => {
  const user = userEvent.setup();
  const refresh = openForm(true);
  await user.type(await screen.findByRole("textbox"), "Team A");
  await user.click(screen.getByRole("button", { name: "Continue" }));
  await user.click(await screen.findByRole("radio", { name: "Yes" }));
  await user.type(screen.getByRole("textbox"), "First aid");
  await user.click(screen.getByRole("button", { name: "Continue" }));
  await secondEntry();

  refresh();
  await secondEntry();
  expect(screen.getByRole("textbox")).toHaveValue("");
  expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Previous" }));
  await screen.findByDisplayValue("First aid");
  await user.click(screen.getByRole("radio", { name: "No" }));
  await user.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByText("Team A");
  refresh();
  expect(await screen.findByText("Team A")).toBeInTheDocument();
  expect(screen.getByText("First aid")).toBeInTheDocument();
  expect(await changeLinks()).toHaveLength(2);
});
