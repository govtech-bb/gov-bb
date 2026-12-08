import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import type { EditorApi } from "../api/client";
import { meQuery, tourDueQuery } from "../api/queries";
import { TourProvider, useTour } from "./tour";

/**
 * The tour that plays by itself: waiting for the first answer about the person, playing, or over, whether it played or
 * wasn't to. It plays at most once, and only it records the person finished.
 */
type FirstTourState = "waiting" | "playing" | "over";

/**
 * Plays the tour once for someone the API says hasn't finished it. That comes in the read their permissions come in,
 * so the workspace is showing what they may use, People included, as the tour reads which steps to show.
 */
function FirstTour({
  api,
  state,
}: {
  api: Pick<EditorApi, "me">;
  state: RefObject<FirstTourState>;
}) {
  const { isPending, data: due } = useQuery(tourDueQuery(api));
  const { startTour } = useTour();

  useEffect(() => {
    if (isPending || state.current !== "waiting") return;
    // Decided on the first answer: a read that failed doesn't start it later, in the middle of the person's work
    state.current = due ? "playing" : "over";

    if (due) startTour();
  }, [isPending, due, startTour, state]);

  return null;
}

/**
 * The workspace's tour, which plays by itself on a person's first visit and records when they finish that one, so it
 * doesn't play by itself again on any browser. Played from Help, it records nothing.
 */
export function FirstTourProvider({
  api,
  children,
}: {
  api: Pick<EditorApi, "me" | "finishTour">;
  children: ReactNode;
}) {
  const client = useQueryClient();
  const state = useRef<FirstTourState>("waiting");

  return (
    <TourProvider
      onFinish={() => {
        if (state.current !== "playing") return;
        state.current = "over";
        // So entering the workspace again in this tab, which reads the person from the cache, doesn't play it again
        client.setQueryData(meQuery(api).queryKey, (me) => me && { ...me, tourDue: false });
        // If it isn't recorded, the tour plays again at their next sign-in, which is better than interrupting them
        api.finishTour().catch(() => {});
      }}
    >
      {children}
      <FirstTour api={api} state={state} />
    </TourProvider>
  );
}
