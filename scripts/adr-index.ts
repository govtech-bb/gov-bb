#!/usr/bin/env node
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { type Adr, parseAdr, renderIndex } from "./adr-guards";

// Writes docs/decisions/README.md from the ADRs' titles and status lines.
// With --check it writes nothing and fails if an ADR has no valid status or
// the README is out of date (CI: Validate Content).
//
// Resolved from this file, not process.cwd(): a root resolved against the
// wrong cwd finds nothing, and a guard that finds nothing passes (#504).
const DECISIONS_ROOT = path.resolve(__dirname, "../docs/decisions");
const README = path.join(DECISIONS_ROOT, "README.md");

async function main(): Promise<void> {
  const check = process.argv.includes("--check");
  const files = (await fs.readdir(DECISIONS_ROOT))
    .filter((f) => f.endsWith(".md") && f !== "README.md")
    .sort();

  const adrs: Adr[] = [];
  const errors: string[] = [];
  for (const file of files) {
    const text = await fs.readFile(path.join(DECISIONS_ROOT, file), "utf8");
    const result = parseAdr(file, text);
    if (typeof result === "string") errors.push(result);
    else adrs.push(result);
  }
  if (adrs.length === 0 && errors.length === 0) {
    errors.push(
      `no ADRs found under ${DECISIONS_ROOT}: the guard inspected nothing`,
    );
  }

  const index = renderIndex(adrs);
  if (errors.length === 0) {
    if (check) {
      const current = await fs.readFile(README, "utf8").catch(() => "");
      if (current !== index) {
        errors.push(
          "docs/decisions/README.md is out of date. Run `pnpm adr-index` and commit it",
        );
      }
    } else {
      await fs.writeFile(README, index);
    }
  }

  if (errors.length > 0) {
    console.error(`Found ${errors.length} ADR error(s):`);
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(`${check ? "Checked" : "Indexed"} ${adrs.length} ADR(s). OK.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
