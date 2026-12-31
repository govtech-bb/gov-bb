/**
 * Re-saves every api_v2 page whose working copy still holds raw HTML, as the
 * editor would save it after a real edit (#4313). A dry run by default: it
 * only reads. The session comes from the environment only and is never
 * printed. The run itself is `legacy-html-resave.ts`.
 *
 * `EDITOR_SESSION=… node scripts/resave-legacy-html.ts --base-url <api_v2> --editor-origin <editor_v2> [--apply]`
 *
 * Exit code: 0 when nothing failed, 1 when a page failed, 2 when the run stopped.
 */
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));

async function main() {
  const { values } = parseArgs({
    options: {
      "base-url": { type: "string" },
      "editor-origin": { type: "string" },
      apply: { type: "boolean", default: false },
    },
  });

  const baseUrl = values["base-url"]?.replace(/\/+$/, "");
  const editorOrigin = values["editor-origin"]?.replace(/\/+$/, "");
  const session = process.env.EDITOR_SESSION;

  if (!baseUrl || !editorOrigin) {
    console.error("--base-url <api_v2 origin> and --editor-origin <editor_v2 origin> are required");

    return 2;
  }

  if (!session) {
    console.error("EDITOR_SESSION is not set in the environment");

    return 2;
  }

  // The editor's modules import CSS, which Node can't load; Vite's SSR loader can.
  const vite = await createServer({
    root,
    configFile: false,
    logLevel: "error",
    appType: "custom",
    resolve: { tsconfigPaths: true },
    server: { middlewareMode: true, hmr: false, ws: false },
  });

  try {
    const run = await vite.ssrLoadModule("/scripts/legacy-html-resave.ts");

    try {
      return await run.resaveLegacyHtml({
        baseUrl,
        editorOrigin,
        session,
        apply: values.apply,
        log: (line: string) => console.log(line),
      });
    } catch (error) {
      if (!(error instanceof run.Stop) || !(error instanceof Error)) throw error;
      console.error(error.message);

      return 2;
    }
  } finally {
    await vite.close();
  }
}

process.exitCode = await main();
