import { compileContentMarkdown, type CompiledContentMarkdown } from "@govtech-bb/govbbmarkd";
import { bakeStartLinkFormId, hideStartLinks } from "@govtech-bb/govbbmarkd/form-links";
import { format } from "date-fns";

/** Display-only page input; the editor owns the source, history and publication. */
export type ProsePageDocument = {
  // eslint-disable-next-line anti-slop/no-unsafe-dictionary-type -- YAML is validated before the template reads display fields.
  frontmatter: Record<string, unknown>;
  body: string;
  path: string;
  breadcrumbs: Array<{ label: string; href: string }>;
  formStatus?: "available" | "unavailable" | "maintenance" | "closed";
  startSubPageVisible?: boolean;
  /** The live site lists About Barbados, so the header links to it. */
  showAboutBarbados?: boolean;
};

type ProseNode = CompiledContentMarkdown["hast"]["children"][number];

// The preview runs beside editor credentials, so check the compiled tree as well as escaping HTML.
function assertProseMarkup(nodes: ProseNode[]) {
  for (const node of nodes) {
    if (node.type !== "element") continue;

    if (
      [
        "script",
        "style",
        "iframe",
        "object",
        "embed",
        "link",
        "meta",
        "base",
        "form",
        "input",
        "button",
        "textarea",
        "select",
        "svg",
        "math",
      ].includes(node.tagName) ||
      Object.keys(node.properties).some(
        (key) => /^on/i.test(key) || ["style", "srcDoc", "srcSet"].includes(key),
      )
    )
      throw new Error("Site preview cannot display executable or embedded HTML.");
    assertProseMarkup(node.children);
  }
}

/** Compile the shared dialect and validate display metadata without changing the working copy. */
export function prepareProsePage(document: ProsePageDocument) {
  const text = (key: string) => {
    const value = document.frontmatter[key];

    // eslint-disable-next-line anti-slop/no-runtime-typeof -- Authored YAML is an untrusted display boundary.
    if (value !== undefined && typeof value !== "string")
      throw new Error(`Site preview metadata must be text: ${key}.`);

    return value;
  };

  const title = text("title") || "Untitled page";
  const lede = text("lede");
  const sourceUrl = text("source_url");
  const formId = text("form_id");

  if (sourceUrl && !/^https?:\/\//i.test(sourceUrl))
    throw new Error("Site preview source URL must use HTTP or HTTPS.");

  const published = document.frontmatter.publish_date;
  let publishDate: string | undefined;

  if (published !== undefined) {
    const date = new Date(String(published));

    if (Number.isNaN(date.getTime())) throw new Error("Site preview publication date is invalid.");
    publishDate = format(
      new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
      "PPP",
    );
  }

  const compiled = compileContentMarkdown(document.body, { frontmatter: false });

  if (!compiled.ok) throw compiled.errors[0];
  const { hast } = compiled.value;
  assertProseMarkup(hast.children);
  bakeStartLinkFormId(hast, formId);
  hideStartLinks({
    hideStartLink:
      document.startSubPageVisible === false ||
      (formId !== undefined && document.formStatus !== "available"),
    linkedFormId: formId ?? null,
  })(hast);

  return {
    title,
    lede,
    sourceUrl,
    publishDate,
    formId,
    hast,
    breadcrumbs: document.breadcrumbs,
    formStatus: document.formStatus,
    showAboutBarbados: document.showAboutBarbados ?? false,
  };
}

/** Prepared prose page data contains no persistence or editor state. */
export type PreparedProsePage = ReturnType<typeof prepareProsePage>;
