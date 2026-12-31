import { isText, type ApiRevision, type EditorApi } from "../api/client";
import { Button } from "../ui/button";
import { toast } from "../ui/toast";

/** Where citizens see the page now: a change that moves the page is still reviewed at its live address. */
export function liveUrl(revision: {
  fields: Pick<ApiRevision["fields"], "url">;
  changes: ApiRevision["changes"];
}) {
  const moved = revision.changes.find((change) => change.field === "url")?.live;

  return isText(moved) ? moved : revision.fields.url;
}

/**
 * The page's live address on the site with the preview token, which shows a reviewer without an account its open
 * change. None without a token, or without the site's address.
 */
export function reviewLink(
  api: Pick<EditorApi, "landingUrl">,
  url: string,
  token: string | undefined,
) {
  const live = token && api.landingUrl(url);

  return live && `${live}?preview=${encodeURIComponent(token)}`;
}

/** Copies a review link, saying what it lets anyone who has it see. */
export function CopyReviewLink({ href, size }: { href: string; size?: "md" }) {
  return (
    <Button
      variant="secondary"
      size={size}
      onClick={() =>
        void navigator.clipboard.writeText(href).then(
          () =>
            toast("Review link copied", {
              description:
                "Anyone with the link can see changes that aren't published yet, without signing in.",
            }),
          () => toast("The review link couldn't be copied", { tone: "error" }),
        )
      }
    >
      Copy review link
    </Button>
  );
}
