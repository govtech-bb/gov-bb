import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiFailure, type ApiPage, type EditorApi } from "../api/client";
import { apiFailureMessages } from "../api/failure-messages";
import { formQuery, permissionsQuery, revisionQuery } from "../api/queries";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { FieldText } from "../ui/field";
import { StatusDot } from "../ui/status-dot";
import { toast } from "../ui/toast";
import { ApiProblemText } from "./api-problems";

/**
 * The form citizens use on `page`: `undefined` until it's known, with `error` once reading it has failed. A page's
 * open change lays its fields over the page, `form_id` too, while citizens still use the live page's form. The change
 * says what that is, so the control never acts on a form that is only proposed.
 */
export function useLiveFormId(api: Pick<EditorApi, "revision">, page: ApiPage) {
  const changed = !!page.pending_revision;
  const change = useQuery({ ...revisionQuery(api, page.id), enabled: changed });

  if (!changed) return { formId: page.form_id, error: null };

  // A change read before the page's latest version may be one published since: wait for the change the page has now
  if (!change.data || change.data.version < page.version)
    return { formId: undefined, error: change.error };

  const entry = change.data.changes.find((item) => item.field === "form_id");

  // Not listed: the change keeps the live page's form
  if (!entry) return { formId: change.data.fields.form_id, error: null };

  // A form_id is a string or null
  return { formId: entry.live === null ? null : String(entry.live), error: null };
}

/** The page's Form section: its live form's status, once that form is known. */
export function PageForm({
  api,
  formId,
  error,
}: {
  api: EditorApi;
  formId: string | undefined;
  error?: Error | null;
}) {
  if (formId) return <FormMaintenance key={formId} api={api} formId={formId} />;

  return (
    <FieldText label="Status">
      {error ? (
        apiFailureMessages(
          error,
          "We couldn’t check which form this page uses. Try again later.",
          (field) => field,
        ).join(" ")
      ) : (
        <span className="text-muted">Checking…</span>
      )}
    </FieldText>
  );
}

/**
 * Whether a page's form is open or under maintenance. Someone with `forms:maintain` can take it down or bring it back
 * at once, with no review, because maintenance is often urgent (#4036). The page itself stays as it is.
 */
export function FormMaintenance({ api, formId }: { api: EditorApi; formId: string }) {
  const client = useQueryClient();
  const form = useQuery(formQuery(api, formId));
  const permissionsRead = useQuery(permissionsQuery(api));
  const permissions = permissionsRead.data;
  // Until the permissions load, the control waits rather than offering what the API may refuse
  const maintainer = permissions?.includes("forms:maintain") ?? false;
  // They couldn't be read: say so, rather than that it's only for approvers
  const unchecked = !permissions && permissionsRead.errorUpdateCount > 0;
  // What the open dialog asks for, fixed when it opens: true takes the form down. A later read can't turn it around
  const [target, setTarget] = useState<boolean>();

  // Setting the flag is idempotent, so trying again after an unanswered request is safe
  const change = useMutation({
    mutationFn: (underMaintenance: boolean) => api.setFormMaintenance(formId, underMaintenance),
    onSuccess: async (saved) => {
      const { queryKey } = formQuery(api, formId);
      // A read sent before the change mustn't land after it and show the old state
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, saved);
      setTarget(undefined);
      toast(saved.under_maintenance ? "Form taken down" : "Form brought back", {
        description: "It can take about 2 minutes to change on the site.",
      });
    },
  });

  const missing = form.error instanceof ApiFailure && form.error.status === 404;
  const noForm = "No form has this ID, so it can’t be taken down here. Check the form ID.";

  // A failed refetch keeps the state it read last; only a 404 says the form has gone
  if (!form.data || missing)
    return (
      <FieldText label="Status">
        {missing ? (
          noForm
        ) : form.isPending ? (
          <span className="text-muted">Checking…</span>
        ) : (
          apiFailureMessages(
            form.error,
            "We couldn’t check whether this form is open. Try again later.",
            (field) => field,
          ).join(" ")
        )}
      </FieldText>
    );

  const down = form.data.under_maintenance;

  // A read since the dialog opened shows the form already as asked, so nothing is left to confirm
  if (target === down && !change.isPending) setTarget(undefined);

  // While closed, what the button would ask
  const takingDown = target ?? !down;

  const messages =
    change.error instanceof ApiFailure && change.error.status === 404
      ? [noForm]
      : apiFailureMessages(
          change.error,
          "The form couldn’t be changed. Try again.",
          (field) => field,
        );

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <FieldText label="Status">
        <span className="flex items-center gap-2">
          <StatusDot tone={down ? "warning" : "success"} />
          {down ? "Under maintenance" : "Open"}
        </span>
        {/* Not while the permissions load: an approver would be told it's only for approvers */}
        {!maintainer && (permissions || unchecked) && (
          <span className="block text-muted">
            {unchecked
              ? "We couldn’t check your permissions, so the form can’t be taken down or brought back until we can."
              : "Only approvers can take a form down or bring it back."}
          </span>
        )}
      </FieldText>
      {maintainer && (
        <Button
          variant="secondary"
          className="self-start"
          onClick={() => {
            change.reset();
            setTarget(!down);
          }}
        >
          {down ? "Bring form back…" : "Take form down…"}
        </Button>
      )}
      <ConfirmDialog
        open={target !== undefined}
        onOpenChange={(open) => {
          if (!open) setTarget(undefined);
        }}
        title={takingDown ? "Take this form down?" : "Bring this form back?"}
        description={`${
          takingDown
            ? "The page stays up, but its Start button is hidden and a notice says the form is under maintenance."
            : "The page’s Start button shows again and the maintenance notice goes."
        } It can take about 2 minutes to change on the site.`}
        confirmLabel={takingDown ? "Take form down" : "Bring form back"}
        variant="accent"
        pending={change.isPending}
        error={messages.length > 0 && <ApiProblemText messages={messages} />}
        onConfirm={() => change.mutate(takingDown)}
      />
    </div>
  );
}
