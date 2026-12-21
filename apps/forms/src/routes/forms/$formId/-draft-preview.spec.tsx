import { QueryClient } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { routeTree } from "../../../routeTree.gen";

it.each(["?draft=old-token", "?draft="])(
  "stops a retired preview link (%s) before loading the live form",
  async (search) => {
    const queryClient = new QueryClient();
    const router = createRouter({
      routeTree,
      context: { queryClient },
      history: createMemoryHistory({
        initialEntries: [`/forms/master${search}`],
      }),
    });
    render(<RouterProvider router={router} />);

    expect(
      await screen.findByRole("heading", {
        name: "This form preview has expired",
      }),
    ).toBeInTheDocument();
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  },
);
