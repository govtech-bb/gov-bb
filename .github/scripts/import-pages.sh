#!/usr/bin/env bash
# import-pages.sh: write this release's merged markdown pages into an
# environment's api_v2 database (#4555).
#
# Runs the image's `import-pages` (#4554) as one-off ECS tasks: a dry run,
# then the import. Each task uses the running service's task definition and
# network, so it has the image that was just rolled out and the API's own
# configuration. Nothing from the task definition is printed.
#
# What the import did goes to the run summary, read from the task's log. If
# the role may not read the log (logs:GetLogEvents), the import still counts
# and the summary says where the log is.
#
# This repository is public, and so is the summary: it names only addresses
# the markdown has. What only the database has, which may be unpublished, is
# counted, not named.
#
# Required environment variables:
#   ECS_CLUSTER, ECS_SERVICE, AWS_REGION
#   GITHUB_STEP_SUMMARY   set by GitHub Actions
#
# Used by deploy-sandbox.yml and deploy-staging.yml.

set -euo pipefail

: "${ECS_CLUSTER:?required}"
: "${ECS_SERVICE:?required}"
: "${AWS_REGION:?required}"
: "${GITHUB_STEP_SUMMARY:?required}"

# shellcheck disable=SC2016 # the backticks are JMESPath's
SERVICE=$(aws ecs describe-services \
  --cluster "$ECS_CLUSTER" \
  --services "$ECS_SERVICE" \
  --query 'services[0].{taskDef: deployments[?status==`PRIMARY`].taskDefinition | [0], network: networkConfiguration}' \
  --output json)
TASK_DEF=$(jq -r .taskDef <<<"$SERVICE")
NETWORK=$(jq -c .network <<<"$SERVICE")
CONTAINER=$(aws ecs describe-task-definition \
  --task-definition "$TASK_DEF" \
  --query 'taskDefinition.containerDefinitions[0].{name: name, log: logConfiguration.options}' \
  --output json)
NAME=$(jq -r .name <<<"$CONTAINER")
LOG_GROUP=$(jq -r '.log."awslogs-group"' <<<"$CONTAINER")
LOG_PREFIX=$(jq -r '.log."awslogs-stream-prefix"' <<<"$CONTAINER")

# Runs `node dist/src/import-pages.js "$@"` to completion and sets LOG_STREAM.
# Fails on a non-zero exit, or on a task that never started its container.
import_pages() {
  local overrides task_arn exit_code
  overrides=$(jq -nc --arg name "$NAME" \
    '{containerOverrides: [{name: $name, command: (["node", "dist/src/import-pages.js"] + $ARGS.positional)}]}' \
    --args -- "$@")
  task_arn=$(aws ecs run-task \
    --cluster "$ECS_CLUSTER" \
    --task-definition "$TASK_DEF" \
    --launch-type FARGATE \
    --network-configuration "$NETWORK" \
    --overrides "$overrides" \
    --query 'tasks[0].taskArn' \
    --output text)
  echo "import-pages $* started: $task_arn"
  LOG_STREAM="$LOG_PREFIX/$NAME/${task_arn##*/}"

  aws ecs wait tasks-stopped --cluster "$ECS_CLUSTER" --tasks "$task_arn"

  exit_code=$(aws ecs describe-tasks \
    --cluster "$ECS_CLUSTER" \
    --tasks "$task_arn" \
    --query "tasks[0].containers[?name=='$NAME'].exitCode | [0]" \
    --output text)
  echo "import-pages $* exit code: $exit_code"
  if [ "$exit_code" != "0" ]; then
    echo "::error::import-pages $* failed (exit $exit_code). It says why in its log: $(log_command)"
    exit 1
  fi
}

log_command() {
  echo "aws logs tail $LOG_GROUP --log-stream-names $LOG_STREAM --since 1h"
}

# Prints the task's report line, or fails if it can't be read. The log can
# reach CloudWatch a few seconds after the task stops.
read_report() {
  local events attempt
  for attempt in 1 2 3 4 5; do
    [ "$attempt" = 1 ] || sleep "${LOG_RETRY_SECONDS:-3}"
    events=$(aws logs get-log-events \
      --log-group-name "$LOG_GROUP" \
      --log-stream-name "$LOG_STREAM" \
      --start-from-head \
      --query 'events[].message' \
      --output json) || continue
    jq -ce 'map(fromjson? | select(type == "object" and has("only_here"))) | last // empty' \
      <<<"$events" && return 0
  done
  return 1
}

summarise() {
  local report
  echo "### Merged pages written to $ECS_SERVICE"
  echo
  if ! report=$(read_report); then
    echo "::warning::import-pages succeeded, but its report could not be read" >&2
    echo "The import succeeded, but this job could not read its report. Read it with:"
    echo
    echo '```sh'
    log_command
    echo '```'
    return
  fi
  jq -r '
    def names($title):
      if length == 0 then empty
      else "", "<details><summary>\($title): \(length)</summary>", "", (.[] | "- `\(.)`"), "", "</details>" end;
    "| | Created | Updated | Unchanged | Only in the database |",
    "| --- | --- | --- | --- | --- |",
    "| Pages | \(.pages.created | length) | \(.pages.updated | length) | \(.pages.unchanged) | \(.only_here.pages | length) |",
    "| Categories | \(.categories.created | length) | \(.categories.updated | length) | \(.categories.unchanged) | \(.only_here.categories | length) |",
    (.pages.created | names("Pages created")),
    (.pages.updated | names("Pages updated")),
    (.categories.created | names("Categories created")),
    (.categories.updated | names("Categories updated")),
    (.edited_here | names("Editor changes replaced")),
    (.pending_changes_removed | names("Pending changes removed")),
    (.visibility_kept | map(.url) | names("Visibility kept, not the markdown'"'"'s"))
  ' <<<"$report"
}

import_pages --dry-run
import_pages
summarise >> "$GITHUB_STEP_SUMMARY"
echo "The full report is in the log: $(log_command)"
