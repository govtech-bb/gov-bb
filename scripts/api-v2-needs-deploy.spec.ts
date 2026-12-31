import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const SCRIPT = join(__dirname, "../.github/scripts/api-v2-needs-deploy.sh");

// An unset RUNNING_IMAGE is a refused call.
const FAKE_AWS = `#!/usr/bin/env bash
[ -n "$RUNNING_IMAGE" ] || { echo AccessDenied >&2; exit 254; }
case "$1 $2" in
  "ecs describe-services") echo api-v2:7 ;;
  "ecs describe-task-definition") echo "$RUNNING_IMAGE" ;;
  *) exit 2 ;;
esac
`;

// Stands in for `nx show projects --affected`: api_v2 is affected when the
// page differs between --base and --head.
const FAKE_PNPM = `#!/usr/bin/env bash
for arg in "$@"; do
  case "$arg" in --base=*) base=\${arg#*=} ;; --head=*) head=\${arg#*=} ;; esac
done
if git diff --quiet "$base" "$head" -- page.md; then echo '["landing"]'; else echo '["landing","api_v2"]'; fi
`;

describe("api-v2-needs-deploy.sh", () => {
  let dir: string;

  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      { cwd: dir, encoding: "utf8" },
    ).trim();

  function commit(file: string, text: string) {
    writeFileSync(join(dir, file), text);
    git("add", file);
    git("-c", "commit.gpgsign=false", "commit", "-qm", text);
    return git("rev-parse", "HEAD");
  }

  function needsDeploy(head: string, runningImage: string) {
    const { status, stdout } = spawnSync("bash", [SCRIPT], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${dir}${delimiter}${process.env.PATH}`,
        RUNNING_IMAGE: runningImage,
        ECS_CLUSTER: "cluster",
        ECS_SERVICE: "api-v2-test",
        AWS_REGION: "ca-central-1",
        NX_HEAD: head,
      },
    });
    expect(status).toBe(0);
    return stdout.trim();
  }

  const image = (tag: string) => `registry.example/gov-bb-api-v2:${tag}`;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "api-v2-needs-deploy-"));
    writeFileSync(join(dir, "aws"), FAKE_AWS, { mode: 0o755 });
    writeFileSync(join(dir, "pnpm"), FAKE_PNPM, { mode: 0o755 });
    git("init", "-q");
    commit("page.md", "A");
  });
  afterEach(() => rmSync(dir, { recursive: true }));

  it("deploys a revert of the commit that is running", () => {
    const reverted = commit("page.md", "B");
    const head = commit("page.md", "A");
    expect(needsDeploy(head, image(reverted))).toBe("true");
  });

  it("does not deploy when nothing api_v2 uses has changed", () => {
    const running = commit("page.md", "B");
    const head = commit("other.txt", "C");
    expect(needsDeploy(head, image(running))).toBe("false");
    expect(needsDeploy(running, image(running))).toBe("false");
  });

  it("deploys when a commit that is not an ancestor is running", () => {
    const head = commit("page.md", "B");
    const later = commit("other.txt", "C");
    expect(needsDeploy(head, image(later))).toBe("true");
  });

  it.each([
    ["is not tagged with a commit", image("latest")],
    ["can't be read", ""],
  ])("deploys when the running image %s", (_case, running) => {
    expect(needsDeploy(git("rev-parse", "HEAD"), running)).toBe("true");
  });
});
