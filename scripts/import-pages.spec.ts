import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const SCRIPT = join(__dirname, "../.github/scripts/import-pages.sh");

// Stands in for the AWS CLI. DRY_RUN_EXIT and IMPORT_EXIT are what
// describe-tasks reports for each task: "None" is a container that never
// started.
const FAKE_AWS = `#!/usr/bin/env bash
case "$1 $2" in
  "ecs describe-services")
    echo '{"taskDef": "api-v2:7", "network": {"awsvpcConfiguration": {"subnets": ["subnet-1"]}}}' ;;
  "ecs describe-task-definition")
    echo '{"name": "api", "log": {"awslogs-group": "/ecs/api-v2", "awslogs-stream-prefix": "ecs"}}' ;;
  "ecs run-task")
    while [ "$1" != "--overrides" ]; do shift; done
    jq -c '.containerOverrides[0].command' <<<"$2" >> "$FAKE_DIR/run-task"
    if grep -q -- --dry-run <<<"$2"; then echo task/dry-run; else echo task/import; fi ;;
  "ecs wait") ;;
  "ecs describe-tasks")
    case "$*" in
      *task/dry-run*) echo "$DRY_RUN_EXIT" ;;
      *) echo "$IMPORT_EXIT" ;;
    esac ;;
  "logs get-log-events")
    [ -f "$FAKE_DIR/log.json" ] || { echo AccessDenied >&2; exit 254; }
    cat "$FAKE_DIR/log.json" ;;
  *) echo "unexpected: aws $*" >&2; exit 2 ;;
esac
`;

const REPORT = {
  mode: "import",
  pages: { created: ["/money/new"], updated: ["/money/tax"], unchanged: 5 },
  categories: { created: [], updated: [], unchanged: 2 },
  edited_here: ["/money/tax"],
  pending_changes_removed: [],
  visibility_kept: [
    { url: "/money/kept", here: "public", markdown: "preview" },
  ],
  only_here: {
    pages: ["/secret/unpublished-page"],
    categories: ["secret-category"],
  },
};

const DRY_RUN = ["node", "dist/src/import-pages.js", "--dry-run"];
const IMPORT = ["node", "dist/src/import-pages.js"];

describe("import-pages.sh", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "import-pages-"));
    writeFileSync(join(dir, "aws"), FAKE_AWS, { mode: 0o755 });
  });
  afterEach(() => rmSync(dir, { recursive: true }));

  function run({
    dryRunExit = "0",
    importExit = "0",
    logReadable = true,
  } = {}) {
    if (logReadable) {
      const messages = ["database: api host: local", JSON.stringify(REPORT)];
      writeFileSync(join(dir, "log.json"), JSON.stringify(messages));
    }
    const summaryFile = join(dir, "summary.md");
    const { status, stdout, stderr } = spawnSync("bash", [SCRIPT], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${dir}${delimiter}${process.env.PATH}`,
        FAKE_DIR: dir,
        DRY_RUN_EXIT: dryRunExit,
        IMPORT_EXIT: importExit,
        ECS_CLUSTER: "cluster",
        ECS_SERVICE: "api-v2-test",
        AWS_REGION: "ca-central-1",
        GITHUB_STEP_SUMMARY: summaryFile,
        LOG_RETRY_SECONDS: "0",
      },
    });
    return {
      status,
      output: stdout + stderr,
      commands: readFileSync(join(dir, "run-task"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as string[]),
      summary: existsSync(summaryFile) ? readFileSync(summaryFile, "utf8") : "",
    };
  }

  it("does a dry run, then the import, and summarises what it wrote", () => {
    const { status, commands, summary } = run();
    expect(status).toBe(0);
    expect(commands).toEqual([DRY_RUN, IMPORT]);
    expect(summary).toContain("| Pages | 1 | 1 | 5 | 1 |");
    expect(summary).toContain("- `/money/new`");
  });

  it("counts what only the database has, and never names it", () => {
    const { summary, output } = run();
    expect(summary).toContain("| Categories | 0 | 0 | 2 | 1 |");
    expect(summary + output).not.toContain("secret");
  });

  it("does not import after a failed dry run", () => {
    const { status, commands } = run({ dryRunExit: "1" });
    expect(status).toBe(1);
    expect(commands).toEqual([DRY_RUN]);
  });

  it.each([
    ["exits non-zero", "1"],
    ["never starts its container", "None"],
  ])("fails when the import %s", (_case, importExit) => {
    const { status, commands, summary } = run({ importExit });
    expect(status).toBe(1);
    expect(commands).toEqual([DRY_RUN, IMPORT]);
    expect(summary).toBe("");
  });

  it("succeeds when the log can't be read, and says where it is", () => {
    const { status, summary } = run({ logReadable: false });
    expect(status).toBe(0);
    expect(summary).toContain(
      "aws logs tail /ecs/api-v2 --log-stream-names ecs/api/import",
    );
  });
});
