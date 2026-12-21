#!/usr/bin/env bash
# Post a GitHub PR review from a JSON payload via `gh api --input`.
#
# By default this strips any `event` field so GitHub creates a PENDING (draft)
# review visible only to you until submitted in the GitHub UI.
# Pass `--event COMMENT|APPROVE|REQUEST_CHANGES` ONLY when you intentionally
# want to publish immediately (for example, from a CI bot where pending reviews
# are invisible to human reviewers).
#
# Usage:
#   ./post-review.sh <pr_number> <json_file> [options]
#
# Options:
#   --dry-run             Validate and preview without posting (alias: dry_run)
#   --yes                 Skip interactive confirmation (alias: no_confirm)
#   --event <EVENT>       Publish immediately with COMMENT, APPROVE, or REQUEST_CHANGES
#   --diff <diff_file>    Validate against a local diff file instead of fetching via gh
#   --skip-validate       Skip validate-review.sh pre-check

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

PR_NUMBER=""
JSON_FILE=""
DRY_RUN=0
NO_CONFIRM=0
PUBLISH_EVENT=""
DIFF_FILE=""
SKIP_VALIDATE=0

usage() {
  cat <<EOF
Usage: $0 <pr_number> <json_file> [options]

Options:
  --dry-run, dry_run        Validate and print summary without calling GitHub API
  --yes, no_confirm         Skip confirmation prompt
  --event <EVENT>           Publish immediately (COMMENT | APPROVE | REQUEST_CHANGES).
                            Omit to create a private PENDING draft review (default).
  --diff <diff_file>        Validate against a local unified diff file
  --skip-validate           Skip validate-review.sh pre-check
  -h, --help                Show this help
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run|dry_run)
      DRY_RUN=1
      shift
      ;;
    --yes|no_confirm)
      NO_CONFIRM=1
      shift
      ;;
    --event)
      [ $# -ge 2 ] || { echo "Error: --event requires COMMENT, APPROVE, or REQUEST_CHANGES" >&2; exit 1; }
      PUBLISH_EVENT="$2"
      shift 2
      ;;
    --diff)
      [ $# -ge 2 ] || { echo "Error: --diff requires a file path" >&2; exit 1; }
      DIFF_FILE="$2"
      shift 2
      ;;
    --skip-validate)
      SKIP_VALIDATE=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "Error: Unknown flag: $1" >&2
      usage >&2
      exit 1
      ;;
    *)
      if [ -z "$PR_NUMBER" ]; then
        PR_NUMBER="$1"
      elif [ -z "$JSON_FILE" ]; then
        JSON_FILE="$1"
      else
        echo "Error: Unexpected argument: $1" >&2
        usage >&2
        exit 1
      fi
      shift
      ;;
  esac
done

if [ -z "$PR_NUMBER" ] || [ -z "$JSON_FILE" ]; then
  usage >&2
  exit 1
fi

if [ ! -f "$JSON_FILE" ]; then
  echo "Error: JSON file not found: $JSON_FILE" >&2
  exit 1
fi

if [ -n "$PUBLISH_EVENT" ]; then
  case "$PUBLISH_EVENT" in
    COMMENT|APPROVE|REQUEST_CHANGES) ;;
    *)
      echo "Error: --event must be COMMENT, APPROVE, or REQUEST_CHANGES (got '$PUBLISH_EVENT')" >&2
      exit 1
      ;;
  esac
fi

if ! command -v jq >/dev/null 2>&1; then
  echo "Error: jq is required (macOS: brew install jq, Linux: apt install jq)" >&2
  exit 1
fi

echo "=== GitHub PR Review Poster ==="
echo "PR Number: #$PR_NUMBER"
echo "JSON File: $JSON_FILE"
[ "$DRY_RUN" -eq 1 ] && echo "Mode: DRY RUN (will not post)"
echo ""

# 1. Validate JSON & diff lines
if [ "$SKIP_VALIDATE" -eq 0 ] && [ -x "$SCRIPT_DIR/validate-review.sh" ]; then
  if [ -n "$DIFF_FILE" ]; then
    "$SCRIPT_DIR/validate-review.sh" "$PR_NUMBER" "$JSON_FILE" --diff "$DIFF_FILE"
  else
    "$SCRIPT_DIR/validate-review.sh" "$PR_NUMBER" "$JSON_FILE"
  fi
  echo ""
else
  if ! jq empty "$JSON_FILE" 2>/dev/null; then
    echo "✗ Invalid JSON in $JSON_FILE" >&2
    exit 1
  fi
fi

# 2. Review summary
COMMIT_ID=$(jq -r '.commit_id // "not set"' "$JSON_FILE")
COMMENT_COUNT=$(jq '.comments | length' "$JSON_FILE")
BODY_PREVIEW=$(jq -r '.body // "" | gsub("\n"; " ") | .[0:100]' "$JSON_FILE")

echo "Review Summary:"
echo "  Commit ID: $COMMIT_ID"
echo "  Comments:  $COMMENT_COUNT"
[ -n "$BODY_PREVIEW" ] && echo "  Body:      $BODY_PREVIEW"
echo ""

if [ "$COMMENT_COUNT" -gt 0 ]; then
  echo "Inline Comments:"
  jq -r '
    .comments[] |
    (if .start_line then "\(.start_line)-\(.line)" else "\(.line)" end) as $loc |
    "  \(.path):\($loc) (\(.side // "RIGHT")) — \(.body | gsub("\n"; " ") | .[0:72])"
  ' "$JSON_FILE"
  echo ""
fi

# 3. Mode check
if [ -n "$PUBLISH_EVENT" ]; then
  echo "Publish Mode: IMMEDIATE ($PUBLISH_EVENT)"
else
  echo "Publish Mode: PENDING (private draft — submit from GitHub UI)"
  if jq -e 'has("event") and .event != null' "$JSON_FILE" >/dev/null 2>&1; then
    echo "  Note: 'event' field in JSON will be stripped to enforce a PENDING draft review."
  fi
fi
echo ""

if [ "$DRY_RUN" -eq 1 ]; then
  echo "=== DRY RUN COMPLETE ==="
  exit 0
fi

if ! command -v gh >/dev/null 2>&1; then
  echo "Error: gh CLI is required to post reviews (https://cli.github.com/)" >&2
  exit 1
fi

if [ "$NO_CONFIRM" -eq 0 ]; then
  printf "Post review to PR #%s? Type 'yes' to confirm: " "$PR_NUMBER"
  read -r CONFIRM
  if [ "$CONFIRM" != "yes" ]; then
    echo "Cancelled."
    exit 0
  fi
fi

CLEANED_JSON=$(mktemp)
cleanup() {
  rm -f "$CLEANED_JSON"
}
trap cleanup EXIT

if [ -n "$PUBLISH_EVENT" ]; then
  jq --arg ev "$PUBLISH_EVENT" '.event = $ev' "$JSON_FILE" > "$CLEANED_JSON"
else
  jq 'del(.event)' "$JSON_FILE" > "$CLEANED_JSON"
fi

set +e
RESULT=$(gh api "repos/:owner/:repo/pulls/$PR_NUMBER/reviews" \
  -X POST \
  -H "Accept: application/vnd.github+json" \
  -H "X-GitHub-Api-Version: 2022-11-28" \
  --input "$CLEANED_JSON" 2>&1)
EXIT_CODE=$?
set -e

if [ "$EXIT_CODE" -eq 0 ]; then
  REVIEW_ID=$(echo "$RESULT" | jq -r '.id // empty' 2>/dev/null || true)
  STATE=$(echo "$RESULT" | jq -r '.state // empty' 2>/dev/null || true)
  HTML_URL=$(echo "$RESULT" | jq -r '.html_url // empty' 2>/dev/null || true)

  echo "✓ Review created successfully!"
  [ -n "$REVIEW_ID" ] && echo "  Review ID: $REVIEW_ID"
  [ -n "$STATE" ] && echo "  State:     $STATE"
  [ -n "$HTML_URL" ] && echo "  URL:       $HTML_URL"
  if [ -z "$PUBLISH_EVENT" ]; then
    echo ""
    echo "Next step: Open the PR on GitHub to review your pending comments and submit."
  fi
  exit 0
fi

echo "✗ Failed to post review to PR #$PR_NUMBER" >&2
echo "$RESULT" >&2

if echo "$RESULT" | grep -qi "must be part of the diff"; then
  echo "" >&2
  echo "Hint: One or more comment 'line'/'side' values fall outside a diff hunk." >&2
  echo "Run: $SCRIPT_DIR/validate-review.sh $PR_NUMBER $JSON_FILE" >&2
elif echo "$RESULT" | grep -qi "only have one pending review"; then
  echo "" >&2
  echo "Hint: You already have an unsubmitted pending review on PR #$PR_NUMBER." >&2
  echo "Submit or delete the existing draft on GitHub, then re-run." >&2
fi

exit 1
