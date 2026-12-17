import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiFailure, type EditorApi } from "../api/client";
import { apiFailureMessages } from "../api/failure-messages";
import { formQuery, permissionsQuery } from "../api/queries";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { FieldText } from "../ui/field";
import { StatusDot } from "../ui/status-dot";
import { toast } from "../ui/toast";
import { ApiProblemText } from "./api-problems";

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
  const [confirming, setConfirming] = useState(false);

  // Setting the flag is idempotent, so trying again after an unanswered request is safe
  const change = useMutation({
    mutationFn: (underMaintenance: boolean) => api.setFormMaintenance(formId, underMaintenance),
    onSuccess: (saved) => {
      client.setQueryData(formQuery(api, formId).queryKey, saved);
      setConfirming(false);
      toast(saved.under_maintenance ? "Form taken down" : "Form brought back", {
        description: "It can take about 2 minutes to change on the site.",
      });
    },
  });

  const missing = form.error instanceof ApiFailure && form.error.status === 404;

  if (form.isPending || missing || form.isError)
    return (
      <FieldText label="Form">
        {form.isPending ? (
          <span className="text-muted">Checking…</span>
        ) : missing ? (
          "No form has this ID, so it can’t be taken down here. Check the form ID."
        ) : (
          "We couldn’t check whether this form is open. Try again later."
        )}
      </FieldText>
    );

  const down = form.data.under_maintenance;

  const messages = apiFailureMessages(
    change.error,
    "The form couldn’t be changed. Try again.",
    (field) => field,
  );

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <FieldText label="Form">
        <span className="flex items-center gap-2">
          <StatusDot tone={down ? "warning" : "success"} />
          {down ? "Under maintenance" : "Open"}
        </span>
        {!maintainer && (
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
            setConfirming(true);
          }}
        >
          {down ? "Bring form back…" : "Take form down…"}
        </Button>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={down ? "Bring this form back?" : "Take this form down?"}
        description={`${
          down
            ? "The page’s Start button shows again and the maintenance notice goes."
            : "The page stays up, but its Start button is hidden and a notice says the form is under maintenance."
        } It can take about 2 minutes to change on the site.`}
        confirmLabel={down ? "Bring form back" : "Take form down"}
        variant="accent"
        pending={change.isPending}
        error={messages.length > 0 && <ApiProblemText messages={messages} />}
        onConfirm={() => change.mutate(!down)}
      />
    </div>
  );
}
