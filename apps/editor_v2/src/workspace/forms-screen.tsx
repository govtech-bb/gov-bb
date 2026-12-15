import { useQuery } from "@tanstack/react-query";
import type { EditorApi } from "../api/client";
import { formsQuery } from "../api/queries";
import { EmptyState } from "../ui/empty-state";
import { ListScreen } from "../ui/list-screen";
import { LoadingState } from "../ui/loading-state";
import { listLoadView } from "./list-load-view";

/** The forms api_v2 holds, by title with each form's id; nothing opens from here yet. */
export function FormsScreen({ api }: { api: EditorApi }) {
  const forms = useQuery(formsQuery(api));
  const load = listLoadView(forms, "forms");

  return (
    <ListScreen
      title="Forms"
      lead="The forms people fill in on GOV.BB. You can't open or change them here yet."
      notices={load.notices}
      failure={load.failure}
    >
      {!forms.data ? (
        <LoadingState label={load.loadingLabel} />
      ) : forms.data.length === 0 ? (
        <EmptyState
          title="No forms yet"
          description="Forms show here once they're added to the content API."
        />
      ) : (
        <ul aria-label="Forms" className="divide-y divide-line">
          {forms.data.map((form) => (
            <li key={form.form_id} className="px-4 py-3 sm:px-6">
              <div className="py-1 font-semibold wrap-anywhere">{form.title}</div>
              <div className="py-1 font-mono text-12 wrap-anywhere text-muted">{form.form_id}</div>
            </li>
          ))}
        </ul>
      )}
    </ListScreen>
  );
}
