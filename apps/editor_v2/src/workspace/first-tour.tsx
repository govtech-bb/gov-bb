import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import type { EditorApi } from "../api/client";
import { tourDueQuery } from "../api/queries";
import { TourProvider, useTour } from "./tour";

/** Where the tour that plays by itself has got to. It plays once a session, and only it records the person finished. */
type FirstTourState = "unplayed" | "playing" | "played";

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
  const due = useQuery(tourDueQuery(api)).data;
  const { startTour } = useTour();

  useEffect(() => {
    if (!due || state.current !== "unplayed") return;
    state.current = "playing";
    startTour();
  }, [due, startTour, state]);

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
  const state = useRef<FirstTourState>("unplayed");

  return (
    <TourProvider
      onFinish={() => {
        if (state.current !== "playing") return;
        state.current = "played";
        // If it isn't recorded, the tour plays again at their next sign-in, which is better than interrupting them
        api.finishTour().catch(() => {});
      }}
    >
      {children}
      <FirstTour api={api} state={state} />
    </TourProvider>
  );
}
