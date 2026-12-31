#!/usr/bin/env bash
# api-v2-needs-deploy.sh: does the api_v2 image an environment is running
# differ from this commit in anything api_v2 is built from? Prints `true` or
# `false`, and the reason on stderr.
#
# The last green deploy can't answer that. When a run rolls api_v2 out and then
# goes red, its image keeps serving. Revert the commit, and nothing differs
# from the last green deploy, so api_v2 would be skipped and the import jobs,
# which run the serving image, would write the reverted content back (#4555).
#
# The image's tag is the commit it was built from. If that can't be read, or is
# not an ancestor of this commit, the answer is `true`: a needless deploy is
# safe, a skipped one is not.
#
# Required environment variables:
#   ECS_CLUSTER, ECS_SERVICE, AWS_REGION
#   NX_HEAD   the commit being deployed
#
# Used by the setup job of deploy-sandbox.yml and deploy-staging.yml.

set -euo pipefail

: "${ECS_CLUSTER:?required}"
: "${ECS_SERVICE:?required}"
: "${AWS_REGION:?required}"
: "${NX_HEAD:?required}"

answer() {
  echo "api_v2: $2" >&2
  echo "$1"
  exit 0
}

# shellcheck disable=SC2016 # the backticks are JMESPath's
TASK_DEF=$(aws ecs describe-services \
  --cluster "$ECS_CLUSTER" \
  --services "$ECS_SERVICE" \
  --query 'services[0].deployments[?status==`PRIMARY`].taskDefinition | [0]' \
  --output text) || answer true "could not read the running service"
IMAGE=$(aws ecs describe-task-definition \
  --task-definition "$TASK_DEF" \
  --query 'taskDefinition.containerDefinitions[0].image' \
  --output text) || answer true "could not read the running image"

RUNNING=${IMAGE##*:}
[[ "$RUNNING" =~ ^[0-9a-f]{40}$ ]] || answer true "the running image's tag is not a commit"
[ "$RUNNING" != "$NX_HEAD" ] || answer false "already running $NX_HEAD"
git merge-base --is-ancestor "$RUNNING" "$NX_HEAD" 2>/dev/null ||
  answer true "running $RUNNING, which is not an ancestor of $NX_HEAD"

AFFECTED=$(pnpm exec nx show projects \
  --affected --base="$RUNNING" --head="$NX_HEAD" --type app --json)
if jq -e 'index("api_v2") != null' <<<"$AFFECTED" >/dev/null; then
  answer true "changed since the running image ($RUNNING)"
fi
answer false "unchanged since the running image ($RUNNING)"
