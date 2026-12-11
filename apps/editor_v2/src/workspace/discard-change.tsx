import { useQueryClient } from "@tanstack/react-query";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { ApiFailure, type ApiPage, type ApiRevision, type EditorApi } from "../api/client";
import { pageToMarkdown } from "../api/page-markdown";
import { pageQuery, reviewQueueQuery, revisionQuery } from "../api/queries";
import type { Outcome } from "../api/write-attempt";
import { writes, type RevisionDiscard } from "../api/writes";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { ApiProblemText } from "./api-problems";
import { pageAttemptMessages } from "./remote-page-dialogs";
import { useWrite } from "./use-write";

type DiscardChangeDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The change waits in the review queue, rather than being a draft. */
  submitted: boolean;
  /** The last attempt's outcome, which says why it failed. */
  outcome: Outcome<unknown> | undefined;
  /** The last attempt got no answer: confirming checks it, and sends the same request again if need be. */
  unsettled: boolean;
  pending: boolean;
  finalFocus: Parameters<typeof ConfirmDialog>[0]["finalFocus"];
  onConfirm: () => void;
};

/** Asks before a page's open change is discarded, and says why a discard failed. Every screen that offers it uses this. */
export function DiscardChangeDialog(props: DiscardChangeDialogProps) {
  const messages = pageAttemptMessages(
    props.outcome,
    "The change could not be discarded. Try again.",
  );

  return (
    <ConfirmDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="Discard this change?"
      description={`Its edits will be deleted${
        props.submitted ? " and it will be removed from the review queue" : ""
      }. The page will go back to its live content.`}
      confirmLabel={props.unsettled ? "Check again" : "Discard change"}
      pending={props.pending}
      error={messages.length > 0 && <ApiProblemText messages={messages} />}
      finalFocus={props.finalFocus}
      onConfirm={props.onConfirm}
    />
  );
}

/** A change offered for discarding outside its page: its page, and the change when the screen has read it. */
type Offered = { pageId: string; submitted: boolean; revision?: ApiRevision };

/**
 * Discards a page's open change from a screen that doesn't hold the page, such as the review queue: on confirming,
 * the page is read for the version the discard sends. `discarded` gets the live page it leaves; `focus` is where the
 * focus goes once the change has gone.
 */
export function useDiscardChange(
  api: EditorApi,
  discarded: (page: ApiPage) => void,
  focus: () => HTMLElement | null,
) {
  const client = useQueryClient();
  const discard = useWrite(api, writes.discardRevision);
  const [offered, setOffered] = useState<Offered>();
  const [open, setOpen] = useState(false);
  const [reading, setReading] = useState(false);
  // Why the page or the change couldn't be read, so nothing was sent
  const [unread, setUnread] = useState<Outcome<never>>();
  const pending = reading || discard.state === "sending" || discard.state === "checking";
  const unsettled = discard.state === "unsettled";

  const settled = useEffectEvent((outcome: Outcome<{ page: ApiPage }>) => {
    if (!offered) return;

    if (outcome.kind === "landed") {
      // Off the queue before it shows again
      client.setQueryData(reviewQueueQuery(api).queryKey, (queue) =>
        queue?.filter((entry) => entry.page_id !== offered.pageId),
      );
      setOpen(false);
      discarded(outcome.answer.page);
    } else if (outcome.kind !== "unknown") {
      // The dialog says why; the change and the queue are read again
      void client.invalidateQueries({ queryKey: revisionQuery(api, offered.pageId).queryKey });
      void client.invalidateQueries({ queryKey: reviewQueueQuery(api).queryKey });
    }
  });

  useLayoutEffect(() => {
    if (discard.outcome) settled(discard.outcome);
  }, [discard.outcome]);

  // A lost answer is resent as it was first sent, never read again over it
  const sent = useRef<RevisionDiscard>(undefined);

  const confirm = async () => {
    if (!offered || pending) return;

    if (unsettled && sent.current) {
      const same = sent.current;

      return void discard.press(() => same);
    }

    discard.forget();
    setUnread(undefined);
    setReading(true);

    try {
      const [page, revision] = await Promise.all([
        client.fetchQuery({ ...pageQuery(api, offered.pageId), staleTime: 0 }),
        offered.revision ??
          client.fetchQuery({ ...revisionQuery(api, offered.pageId), staleTime: 0 }),
      ]);

      // Only the page's id and version are sent; categories only word the answer, which isn't shown here
      sent.current = {
        base: { page, markdown: pageToMarkdown(page, []) },
        categories: [],
        revision,
      };
    } catch (error) {
      setUnread({
        kind: error instanceof ApiFailure && error.status === 401 ? "signed-out" : "missing",
      });

      return;
    } finally {
      setReading(false);
    }

    const next = sent.current;
    void discard.press(() => next);
  };

  return {
    /** Something is being discarded, or its answer was lost: the change on screen stays until that settles. */
    busy: pending || unsettled,
    /** Asks before discarding `next`. A lost answer for the same change is checked again, never forgotten. */
    offer(next: Offered) {
      if (pending) return;

      if (!unsettled || next.pageId !== offered?.pageId) {
        discard.forget();
        setUnread(undefined);
      }

      setOffered(next);
      setOpen(true);
    },
    dialog: (
      <DiscardChangeDialog
        open={open}
        onOpenChange={setOpen}
        submitted={offered?.submitted ?? false}
        outcome={unread ?? discard.outcome}
        unsettled={unsettled}
        pending={pending}
        finalFocus={() => (discard.outcome?.kind === "landed" ? (focus() ?? true) : true)}
        onConfirm={() => void confirm()}
      />
    ),
  };
}
