/**
 * Re-saves, through the editor API, every page whose working copy still holds
 * raw HTML, as a save after a real edit in the editor would write it (#4313).
 * Landing escapes raw HTML (#3609), so each deployed database must hold none.
 * The command is `resave-legacy-html.ts`; this module is its run, loaded
 * through Vite because the editor's modules import CSS.
 *
 * One row per page that holds raw HTML:
 * - `resave`: its body changes. A PUT saves it with the page's version. A
 *   public page's save is a pending revision, which the run submits, so an
 *   approver other than the operator publishes it (ADR 0134).
 * - `kept`: the editor writes the same HTML back, such as a Start marker in a
 *   quote. Fix it by hand.
 * - `skipped`: its revision is under review. Approve or reject it, then run
 *   again.
 * - `failed`: the page opens only as Markdown source, its fields don't make a
 *   save, or api_v2 refused a request. A public page saved as a draft that
 *   isn't submitted is `failed` too, on this run and every later one, until
 *   someone submits it.
 * With `apply`, `resave` prints as `resaved`.
 */
import type { Root, RootContent } from "mdast";
import { parseContentMarkdown } from "@govtech-bb/govbbmarkd";
import {
  isCategoryList,
  isPage,
  isText,
  type ApiPage,
  type SavePageInput,
} from "../src/api/client";
import { markdownToPageSaveInput, pageToMarkdown } from "../src/api/page-markdown";
import { rewritePageMarkdown } from "../src/pages/converters";
import { govbbPageEditor } from "../src/presets/govbb-page";

export type ResaveOptions = {
  /** api_v2's origin. */
  baseUrl: string;
  /** editor_v2's origin, the API's `EDITOR_ORIGIN`: writes check it. */
  editorOrigin: string;
  /** The editor session cookie, `<name>=<value>`. */
  session: string;
  apply: boolean;
  log: (line: string) => void;
};

/** A run that can't go on: the message says why. */
export class Stop extends Error {}

/** api_v2 answered a request with an error, or not at all. */
class Refused extends Error {}

type Ref = { id: string; url: string };

const isRef = (value: unknown): value is Ref =>
  value instanceof Object &&
  "id" in value &&
  isText(value.id) &&
  "url" in value &&
  isText(value.url);

const isRefList = (value: unknown): value is Ref[] => Array.isArray(value) && value.every(isRef);

const isPageRefs = (value: unknown): value is { pages: Ref[] } =>
  value instanceof Object && "pages" in value && isRefList(value.pages);

const isMe = (value: unknown): value is { email: string; roles: string[] } =>
  value instanceof Object &&
  "email" in value &&
  isText(value.email) &&
  "roles" in value &&
  Array.isArray(value.roles) &&
  value.roles.every(isText);

const isStatus = (value: unknown): value is { status: string } =>
  value instanceof Object && "status" in value && isText(value.status);

/** A pending revision's changes against the live page; only `field` and `live` are read. */
const isChanges = (value: unknown): value is { changes: { field: string; live: unknown }[] } =>
  value instanceof Object &&
  "changes" in value &&
  Array.isArray(value.changes) &&
  value.changes.every(
    (change) => change instanceof Object && "field" in change && isText(change.field),
  );

const hasError = (value: unknown): value is { error: string } =>
  value instanceof Object && "error" in value && isText(value.error);

const hasMessage = (value: unknown): value is { message: string } =>
  value instanceof Object && "message" in value && isText(value.message);

/** How many raw HTML nodes a body holds, as govbbmarkd parses it; code and `<` in text are not HTML. */
export function countRawHtml(body: string) {
  let count = 0;

  const visit = (node: Root | RootContent) => {
    if (node.type === "html") count += 1;

    if ("children" in node) node.children.forEach(visit);
  };

  visit(parseContentMarkdown(body, { frontmatter: false }).root);

  return count;
}

/** Runs the re-save and returns its exit code: 0 when nothing failed, else 1. */
export async function resaveLegacyHtml(options: ResaveOptions) {
  const { baseUrl, editorOrigin, session, apply, log } = options;

  // fetch quotes a header value it refuses in its error, so refuse it first.
  if (!/^[\x20-\x7e]+$/.test(session))
    throw new Stop(
      "EDITOR_SESSION has a character a header can't carry, such as a line break: copy it again",
    );

  /** One editor API call; a 2xx body that passes `check`, else `Refused`. */
  async function call<T>(
    check: (value: unknown) => value is T,
    method: "GET" | "PUT" | "POST",
    path: string,
    body?: SavePageInput | { expected_version: number },
  ): Promise<T> {
    const headers = new Headers({ cookie: session, origin: editorOrigin });

    const init: RequestInit = {
      method,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    };

    if (body) {
      headers.set("content-type", "application/json");
      init.body = JSON.stringify(body);
    }

    let response;

    try {
      response = await fetch(`${baseUrl}${path}`, init);
    } catch (error) {
      throw new Refused(`${method} ${path}: ${error instanceof Error ? error.message : error}`);
    }

    if (response.status === 401)
      throw new Stop(
        `${baseUrl} refused EDITOR_SESSION: sign in to the editor again and copy a fresh session`,
      );
    const json: unknown = await response.json().catch(() => undefined);

    if (!response.ok) {
      // A wrong Origin's 403 carries only `error`, so print whichever part is there.
      const reason = [hasError(json) ? json.error : "", hasMessage(json) ? json.message : ""];

      throw new Refused(
        [`${method} ${path}: ${response.status}`, ...reason].filter(Boolean).join(" "),
      );
    }

    if (!check(json)) throw new Refused(`${method} ${path}: unexpected body`);

    return json;
  }

  /** A read the run can't go on without. */
  async function need<T>(check: (value: unknown) => value is T, path: string) {
    try {
      return await call(check, "GET", path);
    } catch (error) {
      throw error instanceof Refused ? new Stop(error.message) : error;
    }
  }

  const me = await need(isMe, "/editor/me");

  if (!me.roles.includes("editor"))
    throw new Stop(`${me.email} lacks the editor role, which every write needs`);
  log(`${apply ? "Applying" : "Dry run: nothing is written"}. Signed in as ${me.email}.`);

  const { categories } = await need(isCategoryList, "/editor/categories");

  // Every page by id: each service's pages, and the uncategorised root pages, which belong to no service.
  const pages = new Map<string, string>();

  for (const service of await need(isRefList, "/services")) {
    for (const page of (await need(isPageRefs, `/services/${service.id}`)).pages)
      pages.set(page.id, page.url);
  }

  for (const page of (await need(isPageRefs, "/editor/site-pages")).pages)
    pages.set(page.id, page.url);

  const counts = { resaved: 0, kept: 0, skipped: 0, failed: 0 };

  let submitted = 0;

  const row = (status: keyof typeof counts, url: string, detail: string) => {
    counts[status] += 1;
    log(`${status === "resaved" && !apply ? "resave" : status} ${url}: ${detail}`);
  };

  /** Re-saves one page that holds raw HTML, and prints its row. */
  async function resave(id: string, url: string, page: ApiPage, found: number) {
    const revision = page.pending_revision?.status;
    const where = `${page.visibility}${revision ? `, ${revision} revision` : ""}`;

    if (revision === "submitted")
      return row("skipped", url, `${where} is under review: approve or reject it, then run again`);

    const rewritten = rewritePageMarkdown(pageToMarkdown(page, categories), govbbPageEditor);

    if (rewritten === null)
      return row("failed", url, `${where} opens only as Markdown source: fix it in the editor`);

    const input = markdownToPageSaveInput(rewritten, page, categories);

    if (!input.ok) {
      const fields = input.errors.map((error) => `${error.field} (${error.message})`);

      return row("failed", url, `${where}: ${fields.join(", ")}`);
    }

    if (input.value.body_markdown === page.body_markdown)
      return row(
        "kept",
        url,
        `${where}: the editor writes its ${found} HTML nodes back: fix them by hand`,
      );

    const left = countRawHtml(input.value.body_markdown);
    const outcome = `${where}: ${found - left} of ${found} HTML nodes rewritten${left ? `, ${left} left to fix by hand` : ""}`;

    if (!apply) return row("resaved", url, outcome);

    const saved = await call(isPage, "PUT", `/pages/${id}`, {
      ...input.value,
      expected_version: page.version,
    });

    if (saved.pending_revision?.status !== "draft") return row("resaved", url, outcome);

    // A public page's save is a draft revision; send it for review, as the editor's Submit does.
    try {
      await call(isStatus, "POST", `/pages/${id}/revision/submit`, {
        expected_version: saved.version,
      });
    } catch (error) {
      if (!(error instanceof Refused || error instanceof Stop)) throw error;
      row(
        "failed",
        url,
        `${outcome}, saved as a draft revision but not submitted (${error.message}): submit it in the editor`,
      );

      // A refused session stops the run, now that the page has its row.
      if (error instanceof Stop) throw error;

      return;
    }

    submitted += 1;
    row("resaved", url, `${outcome}, submitted for review`);
  }

  /**
   * A clean draft over a live body that still holds HTML: an earlier run saved it and its submit
   * failed, or the save timed out after api_v2 stored it. The page stays as it is until someone
   * submits the draft.
   */
  async function checkDraft(id: string, url: string) {
    const { changes } = await call(isChanges, "GET", `/pages/${id}/revision`);
    const live = changes.find((change) => change.field === "body_markdown")?.live;
    const found = isText(live) ? countRawHtml(live) : 0;

    if (found > 0)
      row(
        "failed",
        url,
        `public, draft revision: the draft has no HTML, but the live page still has ${found} HTML nodes: submit the draft in the editor`,
      );
  }

  for (const [id, url] of [...pages].sort(([, a], [, b]) => a.localeCompare(b))) {
    try {
      // The editor's working copy: the page's open revision, or a rejected one it still offers, else the live page.
      const page = await call(isPage, "GET", `/pages/${id}`);
      const found = countRawHtml(page.body_markdown);

      if (found > 0) await resave(id, url, page, found);
      else if (page.visibility === "public" && page.pending_revision?.status === "draft")
        await checkDraft(id, url);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      row("failed", url, error.message);
    }
  }

  log(
    `${counts.resaved} ${apply ? "resaved" : "to resave"}, ${counts.kept} kept, ${counts.skipped} skipped, ${counts.failed} failed, from ${pages.size} pages read.`,
  );
  log(
    apply
      ? `${submitted} revisions submitted: an approver other than ${me.email} publishes each one.`
      : "Dry run: nothing was written.",
  );

  return counts.failed > 0 ? 1 : 0;
}
