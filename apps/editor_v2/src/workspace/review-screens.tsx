import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { categoryLabel } from "../api/categories";
import { ApiFailure, isText, type ApiPage, type ApiRevision, type EditorApi } from "../api/client";
import type { Outcome } from "../api/write-attempt";
import { writes } from "../api/writes";
import { useWrite } from "./use-write";
import { pageLinkTargetsQuery } from "../api/page-link-targets";
import { pageFieldLabel } from "../api/page-fields";
import {
  categoriesQuery,
  employeeIdQuery,
  reviewQueueQuery,
  revisionQuery,
  permissionsQuery,
  servicesQuery,
} from "../api/queries";
import { Badge } from "../ui/badge";
import { Banner } from "../ui/banner";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { EmptyState } from "../ui/empty-state";
import { Field } from "../ui/field";
import { FormDialog } from "../ui/form-dialog";
import { LoadingState } from "../ui/loading-state";
import { ScreenHeader } from "../ui/screen-header";
import { TextLink } from "../ui/text-link";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toast";
import { lineDiff } from "./line-diff";
import { listLoadView } from "./list-load-view";
import { LoadFailure } from "./load-failure";
import { brokenLinks, linkConfirmation, linksInMarkdown } from "./broken-links";
import { useDiscardChange } from "./discard-change";
import { CopyReviewLink, liveUrl, reviewLink } from "./review-link";
import { serviceOf } from "./service-pages";

const when = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });

/** A time the API stamped, as the author reads it. */
const At = ({ value }: { value: string }) => (
  <time dateTime={value} className="tabular-nums">
    {when.format(new Date(value))}
  </time>
);

/** Who submitted it: the deploy import for its own requests, whose account is no person's (#4570). */
const submitterOf = (kind: ApiRevision["kind"], name: string | null) =>
  kind === "edit" ? (name ?? "a former employee") : "the deploy import";

/** Every change waiting for an approver, the longest-waiting first, each linking to its comparison. */
export function ReviewQueueScreen({ api }: { api: EditorApi }) {
  const queue = useQuery(reviewQueueQuery(api));
  const load = listLoadView(queue, "the review queue");
  const permissions = useQuery(permissionsQuery(api)).data;
  const approver = permissions?.includes("pages:publish") ?? false;
  const editor = permissions?.includes("pages:edit") ?? false;
  const me = useQuery(employeeIdQuery(api)).data;

  // The row has gone, so the focus goes to the screen
  const discard = useDiscardChange(
    api,
    () => toast("Change discarded", { description: "The page is back to its live content." }),
    () => document.getElementById("workspace-content"),
  );

  return (
    <>
      <ScreenHeader
        title="Review queue"
        lead={
          approver
            ? "Changes to live pages waiting for an approver. Open one to compare it with the live page, then publish or reject it."
            : "Changes to live pages waiting for an approver. Citizens see them once an approver publishes them."
        }
      />
      {load.notices}
      {load.state.kind === "blocked" ? (
        load.failure
      ) : !queue.data ? (
        <LoadingState label={load.loadingLabel} />
      ) : queue.data.length === 0 ? (
        <EmptyState
          title="Nothing is waiting for review"
          description="Changes submitted for review show here."
        />
      ) : (
        <ul className="divide-y divide-line rounded-sm border border-line bg-white">
          {queue.data.map((entry) => (
            <li key={entry.id} className="flex flex-col gap-1 px-4 py-3">
              <TextLink
                className="w-fit font-semibold"
                render={<Link to="/reviews/$pageId" params={{ pageId: entry.page_id }} />}
              >
                {entry.title}
              </TextLink>
              <span className="font-mono text-12 wrap-anywhere text-muted">{entry.url}</span>
              {entry.kind === "removal" && (
                <Badge tone="error" className="w-fit">
                  Removes the page
                </Badge>
              )}
              <span className="text-14 text-muted">
                Submitted by {submitterOf(entry.kind, entry.submitted_by_name)} on{" "}
                <At value={entry.submitted_at} />
              </span>
              {/* A queue entry doesn't list who saved to it: they discard it from the change or the page */}
              {editor && !!me && entry.submitted_by === me && (
                <Button
                  variant="secondary"
                  className="mt-1 w-fit"
                  onClick={() => discard.offer({ pageId: entry.page_id, submitted: true })}
                >
                  Discard change…<span className="sr-only"> {entry.title}</span>
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {discard.dialog}
    </>
  );
}

/** A field's value as the API compares it: whatever the page field holds. */
type FieldValue = ApiRevision["changes"][number]["live"];

/** A field's value as text an approver can read: a category by its name, nothing as “None”. */
function valueText(
  field: string,
  value: FieldValue,
  categoryName: (id: string) => string | undefined,
) {
  if (value === null || value === undefined || value === "") return "None";

  if (field === "category_id" && isText(value)) return categoryName(value) ?? value;

  return isText(value) ? value : JSON.stringify(value, null, 2);
}

/** The page's content, line by line: what the change removes struck through, what it adds marked, in words too. */
export function ContentDiff({ live, proposed }: { live: string; proposed: string }) {
  // Not again on each keystroke in a dialog over it: it is quadratic in the lines
  const lines = useMemo(() => lineDiff(live, proposed), [live, proposed]);

  return (
    <pre className="overflow-x-auto rounded-sm border border-line bg-white py-2 font-mono text-12 leading-5 whitespace-pre-wrap wrap-anywhere">
      {lines.map((line, index) =>
        line.kind === "same" ? (
          <div key={index} className="px-3">
            <span aria-hidden="true">{"  "}</span>
            {line.text || " "}
          </div>
        ) : line.kind === "removed" ? (
          <del key={index} className="block bg-red-10 px-3 text-red-80">
            <span className="sr-only">Removed: </span>
            <span aria-hidden="true">- </span>
            {line.text || " "}
          </del>
        ) : (
          <ins key={index} className="block bg-green-10 px-3 text-green-80 no-underline">
            <span className="sr-only">Added: </span>
            <span aria-hidden="true">+ </span>
            {line.text || " "}
          </ins>
        ),
      )}
    </pre>
  );
}

/** What the change does to each field it touches, against the live page. */
function Changes({ api, revision }: { api: EditorApi; revision: ApiRevision }) {
  const categories = useQuery(categoriesQuery(api)).data;

  const categoryName = (id: string) => {
    const category = categories?.find((item) => item.id === id);

    return category && categoryLabel(category, categories ?? []);
  };

  if (revision.changes.length === 0)
    return <p className="text-14 text-muted">This change matches the live page.</p>;

  return (
    <ul className="flex flex-col gap-6">
      {revision.changes.map((change) => (
        <li key={change.field}>
          <h3 className="mb-2 text-16 font-semibold">{pageFieldLabel(change.field)}</h3>
          {change.field === "body_markdown" ? (
            <ContentDiff
              live={String(change.live ?? "")}
              proposed={String(change.proposed ?? "")}
            />
          ) : (
            <dl className="grid gap-x-4 gap-y-1 text-14 sm:grid-cols-[auto_1fr]">
              <dt className="font-semibold">Live</dt>
              <dd className="whitespace-pre-wrap wrap-anywhere">
                <del className="no-underline">
                  {valueText(change.field, change.live, categoryName)}
                </del>
              </dd>
              <dt className="font-semibold">Proposed</dt>
              <dd className="whitespace-pre-wrap wrap-anywhere">
                <ins className="no-underline">
                  {valueText(change.field, change.proposed, categoryName)}
                </ins>
              </dd>
            </dl>
          )}
        </li>
      ))}
    </ul>
  );
}

const STATUS = {
  draft: { label: "Not submitted", tone: "neutral" },
  submitted: { label: "Waiting for review", tone: "info" },
  rejected: { label: "Rejected", tone: "error" },
  published: { label: "Published", tone: "success" },
  discarded: { label: "Discarded", tone: "neutral" },
} as const;

type Decision = "publish" | "reject";

/** What approving a change does to the page, by whether citizens can see it now and would then. */
type Effect = "publish" | "hide" | "keep-hidden" | "remove";

function effectOf({ kind, fields, changes }: ApiRevision): Effect {
  if (kind === "removal") return "remove";

  if (fields.visibility === "public") return "publish";
  const change = changes.find(({ field }) => field === "visibility");

  return change?.live === "public" ? "hide" : "keep-hidden";
}

/**
 * How the screen words each approval: its button, its dialog, what it says once done, and why it failed.
 * `nested` when the page is under another: it is as hidden as any page above it, which this screen doesn't read,
 * so those words don't promise a change in what citizens see.
 */
const APPROVAL = {
  publish: {
    button: "Approve and publish",
    title: "Publish this change?",
    asks: (url: string, nested: boolean) =>
      `Citizens will see it at ${url} straight away${nested ? " if every page above it is public" : ""}.`,
    pending: "Publishing…",
    toast: "Change published",
    toastDescription: (nested: boolean) =>
      nested
        ? "Citizens can see it on the live page if every page above it is public."
        : "Citizens now see it on the live page.",
    done: "the change was published",
    action: "publish this change",
  },
  hide: {
    button: "Approve and hide page",
    title: "Hide this page?",
    asks: (url: string, nested: boolean) =>
      nested
        ? `Citizens won't see it at ${url}, even if every page above it is public. This applies straight away.`
        : `Citizens will no longer see it at ${url}. This happens straight away.`,
    pending: "Hiding page…",
    toast: "Page hidden",
    toastDescription: (nested: boolean) =>
      nested ? "Citizens can't see it on the site." : "Citizens no longer see it on the site.",
    done: "the page was hidden",
    action: "hide this page",
  },
  "keep-hidden": {
    button: "Approve change",
    title: "Approve this change?",
    asks: (url: string) =>
      `Citizens can't see the page at ${url} now, and approving this doesn't change that.`,
    pending: "Approving…",
    // Not "approved": after a lost answer, someone else may have made the same change
    toast: "Visibility updated",
    toastDescription: () => "Citizens still can't see the page.",
    done: "the change was approved",
    action: "approve this change",
  },
  remove: {
    button: "Approve and delete page",
    title: "Delete this page?",
    asks: (page: string) =>
      `${page} is deleted and, if it is public, removed from the site straight away.`,
    pending: "Deleting page…",
    toast: "Page deleted",
    toastDescription: () => undefined,
    done: "the page was deleted",
    action: "delete this page",
  },
} as const;

const isNested = ({ fields }: ApiRevision) => fields.parent_id !== null;

/** Why a decision was refused, and whether the change must be read again before deciding. */
type Refusal = { message: string; reload: boolean };

/**
 * Why a decision was refused, in words the approver can act on; `reload` when the change must be read again first.
 * `afterUnknown` when an earlier attempt got no answer: that attempt may be what moved the change on. `effect` is
 * what approving the change does to the page.
 */
function refusal(
  outcome: Outcome<unknown>,
  decision: Decision,
  afterUnknown = false,
  effect: Effect = "publish",
): Refusal {
  const { done, action } =
    decision === "publish"
      ? APPROVAL[effect]
      : { done: "the change was rejected", action: "reject this change" };

  if (outcome.kind === "unknown")
    return {
      message: `We didn't get an answer, so we don't know if ${done}. Try again to send the same decision. If the first one went through, it won't be applied twice.`,
      reload: false,
    };

  if (afterUnknown && (outcome.kind === "missing" || outcome.kind === "conflict"))
    return {
      message: `We still can't confirm your earlier attempt. The change has moved on since you opened it, either from that attempt or from someone else. Check where it stands before deciding again.`,
      reload: true,
    };

  switch (outcome.kind) {
    case "forbidden":
      return { message: outcome.message ?? `You can't ${action}.`, reload: true };
    case "conflict":
      return {
        message:
          "This change was edited after you opened it, so nothing was decided. Review the latest version below before deciding.",
        reload: true,
      };
    case "missing":
      return {
        message: "This change is no longer available. Check the review queue before deciding.",
        reload: true,
      };
    case "signed-out":
      return { message: "Your session has ended. Sign in again, then try again.", reload: false };
    case "invalid":
      return {
        message:
          outcome.errors
            .map((item) => `${pageFieldLabel(item.field)}: ${item.message}`)
            .join(" ") || `You can't ${action} as it stands.`,
        reload: false,
      };
    case "refused":
      return outcome.code === "review_state_conflict"
        ? {
            message:
              outcome.message ?? "This change is not in the state required for that decision.",
            reload: true,
          }
        : {
            message: `We could not ${action}. Try again.`,
            reload: false,
          };
    case "landed":
      return { message: "", reload: false };
  }
}

const MAX_COMMENT = 2000;

/**
 * One page's change against its live page. An approver publishes or rejects it at the version shown; anyone else
 * reads it only.
 */
export function ReviewScreen({ api, pageId }: { api: EditorApi; pageId: string }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const revision = useQuery(revisionQuery(api, pageId));
  const permissions = useQuery(permissionsQuery(api)).data;
  const approver = permissions?.includes("pages:publish") ?? false;
  const editor = permissions?.includes("pages:edit") ?? false;
  const me = useQuery(employeeIdQuery(api)).data;

  const queued = useQuery(reviewQueueQuery(api)).data?.find((entry) => entry.page_id === pageId);

  // The version the approver opened the decision on, so a change that moves underneath it is refused, not decided
  const [deciding, setDeciding] = useState<{
    decision: Decision;
    snapshot: ApiRevision;
  }>();

  const [comment, setComment] = useState("");
  const [commentError, setCommentError] = useState("");
  const commentField = useRef<HTMLTextAreaElement>(null);
  const [refusals, setRefusals] = useState(0);

  // Once the error shows, the focus goes to the field it describes, so a screen reader reads them together
  useEffect(() => {
    if (refusals) commentField.current?.focus();
  }, [refusals]);
  const [screenError, setScreenError] = useState("");

  const publish = useWrite(api, writes.publishRevision);
  const reject = useWrite(api, writes.rejectRevision);
  const decide = deciding?.decision === "reject" ? reject : publish;
  const pending = decide.state === "sending" || decide.state === "checking";
  // Only presentation history: a refusal after uncertainty must not claim nothing was decided.
  const unanswered = useRef(false);

  const protectingDecision =
    pending ||
    publish.state === "unsettled" ||
    reject.state === "unsettled" ||
    publish.outcome?.kind === "landed" ||
    reject.outcome?.kind === "landed";

  const decided = useEffectEvent(async (result: Outcome<unknown>, decision: Decision) => {
    const kind = deciding?.snapshot.kind;
    const effect = deciding && effectOf(deciding.snapshot);

    if (result.kind === "landed") {
      if (decision === "publish") {
        const approved = APPROVAL[effect ?? "publish"];
        toast(approved.toast, {
          description: approved.toastDescription(!!deciding && isNested(deciding.snapshot)),
        });
      } else if (kind === "edit")
        toast("Change rejected", { description: "The editor sees your comment with the change." });
      else toast("Request rejected", { description: "The page stays as it is." });
      setDeciding(undefined);
      // Off the queue before it shows, and not read again by this screen as it goes
      client.setQueryData(reviewQueueQuery(api).queryKey, (queue) =>
        queue?.filter((entry) => entry.page_id !== pageId),
      );
      client.removeQueries({ queryKey: revisionQuery(api, pageId).queryKey, exact: true });
      await navigate({ to: "/reviews" });
      document.getElementById("workspace-content")?.focus();
      void client.invalidateQueries({ queryKey: ["content"] });

      return;
    }

    const afterUnknown = unanswered.current;

    if (result.kind === "unknown") unanswered.current = true;
    const refused = refusal(result, decision, afterUnknown, effect);

    if (!refused.reload) return;
    // Closed, so nothing is decided on a version the approver hasn't seen
    setDeciding(undefined);
    setScreenError(refused.message);
    void client.invalidateQueries({ queryKey: ["content"] });

    if (result.kind === "forbidden") void client.invalidateQueries({ queryKey: ["me"] });
  });

  useLayoutEffect(() => {
    if (publish.outcome) void decided(publish.outcome, "publish");
  }, [publish.outcome]);

  useLayoutEffect(() => {
    if (reject.outcome) void decided(reject.outcome, "reject");
  }, [reject.outcome]);

  // What the publish dialog says about the change's links: looked up again each time it opens, and until that
  // settles it can't be confirmed. A page list that couldn't be read says so; it never counts as clear.
  const [linkCheck, setLinkCheck] = useState<
    { status: "checking" } | { status: "done"; note?: string }
  >();

  const checkLinks = async (body: string, url: string) => {
    setLinkCheck({ status: "checking" });
    const links = linksInMarkdown(body, url);
    let note: string | undefined;

    if (!links) note = linkConfirmation([], true)?.message;
    else if (links.length)
      try {
        const listed = await client.fetchQuery({
          ...pageLinkTargetsQuery(api),
          staleTime: 0,
        });

        note = linkConfirmation(brokenLinks(links, listed, url), false)?.message;
      } catch {
        note = linkConfirmation([], true)?.message;
      }

    setLinkCheck({ status: "done", note });
  };

  const gone = useRef<HTMLDivElement>(null);
  // The live page the editor's discard left, for the way back to it
  const [discarded, setDiscarded] = useState<ApiPage>();
  const discard = useDiscardChange(api, setDiscarded, () => gone.current);

  const services = useQuery({
    ...servicesQuery(api),
    enabled: discarded?.id === pageId,
  }).data;

  const missing = revision.error instanceof ApiFailure && revision.error.status === 404;
  // A failed read keeps the last data, so with it the change was on screen and has gone since
  const vanished = missing && !!revision.data && !protectingDecision;

  useEffect(() => {
    if (!vanished) return;

    // Decided elsewhere while open: say so, rather than drop the dialog and the comment in it unexplained
    if (deciding && !decide.outcome)
      setScreenError(
        "This change was published, rejected or discarded while you were reviewing it.",
      );
    // A decision refused as out of date, such as on a change its editor discarded, has nothing newer to review
    else if (
      !unanswered.current &&
      (publish.outcome?.kind === "conflict" || reject.outcome?.kind === "conflict")
    )
      setScreenError(refusal({ kind: "missing" }, "publish").message);
    setDeciding(undefined);
    // Its controls have gone, so the focus goes to what says why
    gone.current?.focus();
  }, [vanished]);

  const open = (decision: Decision) => {
    if (!revision.data || pending) return;
    publish.forget();
    reject.forget();
    setScreenError("");
    unanswered.current = false;
    setCommentError("");
    setDeciding({
      decision,
      snapshot: structuredClone(revision.data),
    });

    // Broken links only matter on a page citizens will see
    if (decision === "publish" && effectOf(revision.data) === "publish")
      void checkLinks(revision.data.fields.body_markdown, revision.data.fields.url);
  };

  const sendDecision = () => {
    if (!deciding || pending) return;

    if (deciding.decision === "publish") void publish.press(() => deciding.snapshot);
    else void reject.press(() => ({ reviewed: deciding.snapshot, comment: comment.trim() }));
  };

  const close = () => {
    if (pending) return;
    publish.forget();
    reject.forget();
    setDeciding(undefined);
  };

  const refused =
    decide.outcome && deciding
      ? refusal(decide.outcome, deciding.decision, unanswered.current, effectOf(deciding.snapshot))
      : undefined;

  const dialogError = refused && !refused.reload ? refused.message : undefined;
  const resending = decide.outcome?.kind === "unknown";

  const back = (
    <TextLink render={<Link to="/reviews" />} className="text-14">
      Back to the review queue
    </TextLink>
  );

  if (discarded?.id === pageId) {
    const service = serviceOf(services, discarded);

    const page = service ? (
      <Link
        to="/services/$serviceId/$documentId"
        params={{ serviceId: service.id, documentId: pageId }}
      />
    ) : discarded.parent_id === null && discarded.category_id === null ? (
      <Link to="/site-pages/$pageId" params={{ pageId }} />
    ) : undefined;

    return (
      <div ref={gone} tabIndex={-1} className="outline-none">
        <EmptyState
          title="Change discarded"
          description="The page is back to its live content."
          actions={
            <>
              {back}
              {page && (
                <TextLink render={page} className="text-14">
                  Open the page
                </TextLink>
              )}
            </>
          }
        />
        {discard.dialog}
      </div>
    );
  }

  if (missing && !protectingDecision && !discard.busy)
    return (
      <div ref={gone} tabIndex={-1} className="outline-none">
        {screenError && <Banner tone="error">{screenError}</Banner>}
        <EmptyState
          kind="not-found"
          title="Nothing is waiting for review on this page"
          description="It may have been published, rejected or discarded."
          actions={back}
        />
        {discard.dialog}
      </div>
    );

  if (revision.isError && !revision.data)
    return (
      <LoadFailure
        noun="this change"
        error={revision.error}
        retrying={revision.isFetching}
        retry={() => void revision.refetch()}
      />
    );

  if (!revision.data) return <LoadingState label="Loading the change…" />;

  const change = deciding?.snapshot ?? revision.data;
  const status = STATUS[change.status];
  const removal = change.kind === "removal";
  const effect = effectOf(change);
  const approval = APPROVAL[effect];
  const pageName = `“${change.fields.title}” (${change.fields.url})`;

  // An edit's submitter goes unnamed until the queue names them
  const submitter =
    change.kind === "edit" ? queued?.submitted_by_name : submitterOf(change.kind, null);

  // The API refuses anyone who worked on the change
  const own = !!me && (change.submitted_by === me || change.contributors.includes(me));

  const decidable = approver && !own && change.status === "submitted";

  // The API discards only a draft or a change waiting for review, for whoever worked on it
  const discardable = editor && own && (change.status === "draft" || change.status === "submitted");

  const reviewHref = reviewLink(api, liveUrl(revision.data), revision.data.preview_token);

  return (
    <>
      <div className="mb-4">{back}</div>
      <ScreenHeader
        title={change.fields.title}
        lead={
          <>
            <span className="font-mono wrap-anywhere">{change.fields.url}</span>
            {change.submitted_at && (
              <>
                <br />
                Submitted {submitter ? `by ${submitter} ` : ""}on <At value={change.submitted_at} />
              </>
            )}
          </>
        }
        action={
          <div className="flex flex-wrap items-center gap-3">
            <Badge tone={status.tone}>{status.label}</Badge>
            {reviewHref && <CopyReviewLink href={reviewHref} size="md" />}
          </div>
        }
      />
      {screenError && (
        <Banner tone="error" className="mb-6">
          {screenError}
        </Banner>
      )}
      {change.status === "rejected" && (
        <Banner tone="warning" title="An approver rejected this change" className="mb-6">
          {change.comment}
        </Banner>
      )}
      {change.status === "draft" && (
        <Banner tone="info" className="mb-6">
          This change hasn't been submitted for review yet.
        </Banner>
      )}
      <section aria-labelledby="review-changes" className="mb-8">
        <h2 id="review-changes" className="mb-4 text-20 font-semibold">
          What changes on the live page
        </h2>
        {removal ? (
          <Banner tone="warning" title="This request removes the page">
            Approving this deletes {pageName}. A merged content change took it out of the site's
            content.
          </Banner>
        ) : (
          <Changes api={api} revision={change} />
        )}
      </section>
      {decidable ? (
        <div className="flex flex-wrap gap-2">
          <Button size="md" variant={removal ? "danger" : "accent"} onClick={() => open("publish")}>
            {approval.button}
          </Button>
          <Button size="md" variant="secondary" onClick={() => open("reject")}>
            Reject
          </Button>
        </div>
      ) : (
        change.status === "submitted" && (
          <p className="text-14 text-muted">
            {approver
              ? "You worked on this change, so another approver must publish or reject it."
              : "An approver will publish or reject this change."}
          </p>
        )
      )}
      {discardable && (
        <Button
          size="md"
          variant="secondary"
          className="mt-4"
          onClick={() =>
            discard.offer({
              pageId,
              submitted: change.status === "submitted",
              revision: revision.data,
            })
          }
        >
          Discard change…
        </Button>
      )}
      {discard.dialog}
      <ConfirmDialog
        open={deciding?.decision === "publish"}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        title={approval.title}
        description={
          <>
            {approval.asks(removal ? pageName : change.fields.url, isNested(change))}
            {effect === "publish" && linkCheck?.status === "checking" && " Checking its links…"}
            {effect === "publish" &&
              linkCheck?.status === "done" &&
              linkCheck.note &&
              ` ${linkCheck.note}`}
          </>
        }
        confirmDisabled={effect === "publish" && linkCheck?.status !== "done"}
        confirmLabel={approval.button}
        pendingLabel={approval.pending}
        pending={pending}
        variant={removal ? "danger" : "accent"}
        error={dialogError}
        onConfirm={sendDecision}
      />
      <FormDialog
        open={deciding?.decision === "reject"}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        title="Reject this change"
        description={
          change.kind === "edit"
            ? "The live page stays as it is. The editor sees your comment with their change."
            : "The page stays as it is. The deploy import doesn't ask again unless the merged content changes again."
        }
        pending={pending}
        onSubmit={() => {
          if (resending) return sendDecision();
          const trimmed = comment.trim();

          const problem = !trimmed
            ? "Enter why you're rejecting this change"
            : trimmed.length > MAX_COMMENT
              ? `Use ${MAX_COMMENT} characters or fewer`
              : "";

          setCommentError(problem);

          if (problem) return setRefusals((count) => count + 1);

          sendDecision();
        }}
        actions={
          <Button
            size="md"
            type="submit"
            variant="danger"
            pending={pending}
            pendingLabel="Rejecting…"
          >
            Reject change
          </Button>
        }
      >
        <Field
          label="Why are you rejecting it?"
          hint={
            resending
              ? "Trying again sends this comment as you first sent it."
              : change.kind === "edit"
                ? "Say what the editor needs to change."
                : undefined
          }
          error={commentError}
        >
          <Textarea
            ref={commentField}
            rows={5}
            readOnly={pending || resending}
            value={comment}
            onChange={(event) => setComment(event.target.value)}
          />
        </Field>
        {dialogError && <Banner tone="error">{dialogError}</Banner>}
      </FormDialog>
    </>
  );
}
