import { createFileRoute } from "@tanstack/react-router";
import { primeForms } from "../workspace/preload";

/** The forms people fill in, as api_v2 holds them. */
export const Route = createFileRoute("/_workspace/forms")({
  loader: ({ context: { queryClient, api } }) => primeForms(queryClient, api),
});
