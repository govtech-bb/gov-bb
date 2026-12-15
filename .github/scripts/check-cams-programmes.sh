#!/usr/bin/env bash
# check-cams-programmes.sh: read api v1's CaMS programme audit (#3986) and
# fail when a recipe sends a programme code its CaMS cannot take (#3987).
#
# api v1's GET /monitoring/webhook-destinations carries `data.programmes`:
#   checkedAt    when the audit last ran, or null before its first run
#   problems     [{formId, ministryKey, code, kind}], kind one of missing,
#                test_mismatch or team_archived
#   unreachable  [{ministryKey, reason}]: a CaMS the audit could not ask
#
# This writes them to the job summary. Each problem is an error and fails the
# job; an unreachable CaMS is a warning and never fails it. Until the new
# release answers (no `programmes`, or `checkedAt` null, or an error while
# tasks change behind the load balancer) it asks again, for WAIT_SECONDS.
#
# Required environment variables:
#   API_V1_URL            api v1 base, e.g. https://api.staging.alpha.gov.bb
#   ENV_LABEL             environment name for the summary, e.g. staging
#   MONITORING_API_TOKEN  equal to that api v1's MONITORING_API_TOKEN
#
# Optional:
#   REPORT_ONLY    `true`: report everything as warnings and always exit 0
#                  (production). A missing token is then a warning too.
#   WAIT_SECONDS   default 300
#   POLL_SECONDS   default 15 (the endpoint allows 5 requests in 10 s)
#   AUDIT_AFTER    an ISO time: keep asking until the audit ran after it,
#                  so it judges the recipes api v1 has read since then
#
# A request through the load balancer reaches one api v1 task, so this checks
# the task that answered. Never prints the token.

set -euo pipefail

: "${API_V1_URL:?required}"
: "${ENV_LABEL:?required}"
REPORT_ONLY=${REPORT_ONLY:-false}
WAIT_SECONDS=${WAIT_SECONDS:-300}
POLL_SECONDS=${POLL_SECONDS:-15}
SUMMARY=${GITHUB_STEP_SUMMARY:-/dev/stdout}
URL="${API_V1_URL%/}/monitoring/webhook-destinations"

# A problem is an error, except in report-only mode.
if [ "$REPORT_ONLY" = "true" ]; then LEVEL=warning; else LEVEL=error; fi

# Ends the check without an audit: fails it, unless report-only.
give_up() {
  echo "::$LEVEL title=CaMS programme check::$1"
  {
    echo "## CaMS programme codes ($ENV_LABEL)"
    echo ""
    echo "⚠️ Not checked: $1"
  } >> "$SUMMARY"
  [ "$REPORT_ONLY" = "true" ] && exit 0
  exit 1
}

if [ -z "${MONITORING_API_TOKEN:-}" ]; then
  give_up "the monitoring token secret for $ENV_LABEL is not set, so api v1's programme audit could not be read."
fi
echo "::add-mask::$MONITORING_API_TOKEN"

BODY_FILE=$(mktemp)
trap 'rm -f "$BODY_FILE"' EXIT

deadline=$(( $(date +%s) + WAIT_SECONDS ))
while :; do
  # The header goes in on stdin so the token is not in curl's arguments.
  HTTP_CODE=$(printf 'Authorization: Bearer %s\n' "$MONITORING_API_TOKEN" |
    curl -sS -o "$BODY_FILE" -w '%{http_code}' --max-time 20 -H @- "$URL" 2>/dev/null) || HTTP_CODE=000

  case "$HTTP_CODE" in
    200)
      # checkedAt may carry milliseconds, which fromdateiso8601 does not read.
      if jq -e --arg after "${AUDIT_AFTER:-}" '
        .data.programmes.checkedAt
        | type == "string"
          and ($after == "" or (sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601) >= ($after | fromdateiso8601))
      ' "$BODY_FILE" > /dev/null 2>&1; then
        break
      fi
      waiting="api v1 answered without a programme audit${AUDIT_AFTER:+ run after $AUDIT_AFTER} yet (an older release, or the audit has not run)"
      ;;
    401 | 403)
      give_up "api v1 refused the monitoring token (HTTP $HTTP_CODE). Check that the secret equals $ENV_LABEL api v1's MONITORING_API_TOKEN."
      ;;
    *)
      waiting="GET /monitoring/webhook-destinations returned HTTP $HTTP_CODE"
      ;;
  esac

  if [ "$(date +%s)" -ge "$deadline" ]; then
    give_up "no programme audit from api v1 within ${WAIT_SECONDS}s. Last: $waiting."
  fi
  echo "$waiting; asking again in ${POLL_SECONDS}s…"
  sleep "$POLL_SECONDS"
done

# The audit's values come from recipes and from CaMS, so each is made safe for
# a table cell (no `|`, no line break) and for a workflow command (GitHub's
# %, CR and LF escapes) before it is printed.
if ! jq -e '
  .data.programmes
  | (.problems | type == "array" and all(type == "object"))
    and ((.unreachable // []) | type == "array" and all(type == "object"))
' "$BODY_FILE" > /dev/null 2>&1; then
  give_up "api v1's programme audit is not in the expected shape."
fi

JQ_DEFS='
  def text: tostring | gsub("[\r\n]+"; " ") | if . == "" then "(none)" else . end;
  def cell: text | gsub("\\\\"; "\\\\") | gsub("\\|"; "\\|");
  def cmd: text | gsub("%"; "%25");
  def kind_text:
    if . == "missing" then "is not a programme in its CaMS"
    elif . == "test_mismatch" then "has a test flag that does not match its code (E2E_ codes must be test programmes, other codes must not)"
    elif . == "team_archived" then "belongs to a programme whose team is archived"
    else "is reported as \(. | cmd)" end;
'

PROGRAMMES=$(jq -c '.data.programmes' "$BODY_FILE")
PROBLEMS=$(jq '.problems | length' <<< "$PROGRAMMES")
UNREACHABLE=$(jq '(.unreachable // []) | length' <<< "$PROGRAMMES")

{
  echo "## CaMS programme codes ($ENV_LABEL)"
  echo ""
  echo "Audit run at $(jq -r "$JQ_DEFS"'.checkedAt | cell' <<< "$PROGRAMMES")."
  echo ""
  if [ "$PROBLEMS" -eq 0 ]; then
    echo "✅ Every recipe's programme code is in its CaMS."
  else
    echo "❌ $PROBLEMS programme code problem(s):"
    echo ""
    echo "| Form | Ministry | Code | Problem |"
    echo "|------|----------|------|---------|"
    jq -r "$JQ_DEFS"'
      .problems[]
      | "| \(.formId | cell) | \(.ministryKey | cell) | \(.code | cell) | \(.kind | cell) |"
    ' <<< "$PROGRAMMES"
  fi
  if [ "$UNREACHABLE" -gt 0 ]; then
    echo ""
    echo "⚠️ CaMS not reached (reported, does not fail the deploy):"
    echo ""
    echo "| Ministry | Reason |"
    echo "|----------|--------|"
    jq -r "$JQ_DEFS"'
      .unreachable[] | "| \(.ministryKey | cell) | \(.reason | cell) |"
    ' <<< "$PROGRAMMES"
  fi
} >> "$SUMMARY"

jq -r --arg level "$LEVEL" "$JQ_DEFS"'
  (.problems[]
    | "::\($level) title=CaMS programme code::Form \(.formId | cmd) (ministry \(.ministryKey | cmd)): code \(.code | cmd) \(.kind | kind_text)."),
  ((.unreachable // [])[]
    | "::warning title=CaMS not reached::Ministry \(.ministryKey | cmd): \(.reason | cmd). Its forms'"'"' codes were not checked.")
' <<< "$PROGRAMMES"

if [ "$PROBLEMS" -gt 0 ] && [ "$REPORT_ONLY" != "true" ]; then
  exit 1
fi
echo "CaMS programme check for $ENV_LABEL: $PROBLEMS problem(s), $UNREACHABLE CaMS not reached."
