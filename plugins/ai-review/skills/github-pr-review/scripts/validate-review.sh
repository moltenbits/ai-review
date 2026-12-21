#!/usr/bin/env bash
# Validate a GitHub PR review JSON payload against the PR diff using line/side.
#
# Usage:
#   ./validate-review.sh <pr_number> <json_file> [--diff <diff_file>]
#   ./validate-review.sh --diff <diff_file> <json_file>
#
# Exit codes:
#   0  Valid review payload
#   1  Validation or usage error

set -euo pipefail

PR_NUMBER=""
JSON_FILE=""
DIFF_FILE=""

usage() {
  cat <<EOF
Usage:
  $0 <pr_number> <json_file> [--diff <diff_file>]
  $0 --diff <diff_file> <json_file>

Examples:
  $0 123 /tmp/pr-review-123.json
  $0 123 /tmp/pr-review-123.json --diff /tmp/pr-123.diff
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --diff)
      [ $# -ge 2 ] || { echo "Error: --diff requires a file path" >&2; exit 1; }
      DIFF_FILE="$2"
      shift 2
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
      if [ -z "$PR_NUMBER" ] && [ -z "$DIFF_FILE" ] && [[ "$1" =~ ^[0-9]+$ ]]; then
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

if [ -z "$JSON_FILE" ]; then
  usage >&2
  exit 1
fi

if [ -z "$PR_NUMBER" ] && [ -z "$DIFF_FILE" ]; then
  echo "Error: Provide either <pr_number> or --diff <diff_file>" >&2
  usage >&2
  exit 1
fi

if [ ! -f "$JSON_FILE" ]; then
  echo "Error: JSON file not found: $JSON_FILE" >&2
  exit 1
fi

if [ -n "$DIFF_FILE" ] && [ ! -f "$DIFF_FILE" ]; then
  echo "Error: Diff file not found: $DIFF_FILE" >&2
  exit 1
fi

if ! command -v jq >/dev/null 2>&1; then
  echo "Error: jq is required for review validation (macOS: brew install jq, Linux: apt install jq)" >&2
  exit 1
fi

TMP_DIFF=""
cleanup() {
  [ -n "$TMP_DIFF" ] && rm -f "$TMP_DIFF"
}
trap cleanup EXIT

LABEL="review"
[ -n "$PR_NUMBER" ] && LABEL="PR #$PR_NUMBER"
echo "Validating review for $LABEL ($JSON_FILE)"
echo "============================================"

# 1. JSON syntax
if ! jq empty "$JSON_FILE" 2>/dev/null; then
  echo "✗ Invalid JSON syntax in $JSON_FILE" >&2
  exit 1
fi
echo "✓ Valid JSON syntax"

# 2. Top-level fields
COMMIT_ID=$(jq -r 'if (.commit_id | type) == "string" then .commit_id else "" end' "$JSON_FILE")
if [ -z "$COMMIT_ID" ]; then
  echo "✗ Missing or empty 'commit_id' string" >&2
  exit 1
fi
echo "✓ commit_id: $COMMIT_ID"

if ! jq -e '(.comments | type) == "array"' "$JSON_FILE" >/dev/null 2>&1; then
  echo "✗ Missing or invalid 'comments' array" >&2
  exit 1
fi
COMMENT_COUNT=$(jq '.comments | length' "$JSON_FILE")
echo "✓ comments: $COMMENT_COUNT"

if jq -e 'has("event") and .event != null' "$JSON_FILE" >/dev/null 2>&1; then
  EVENT_VAL=$(jq -r '.event' "$JSON_FILE")
  echo "⚠ Note: 'event' field is set ('$EVENT_VAL'). Pending draft reviews should omit 'event'."
fi

# 3. Validate comment schema (line/side; reject deprecated position)
SCHEMA_ERRORS=$(jq -r '
  .comments | to_entries[] |
  .key as $i | .value as $c |
  [
    (if (($c.path | type) != "string") or (($c.path | length) == 0) then "comment[\($i)]: missing non-empty path" else empty end),
    (if ($c | has("position")) then "comment[\($i)] (\($c.path // "?")): deprecated '\''position'\'' field is not allowed; use '\''line'\'' and '\''side'\''" else empty end),
    (if (($c.line | type) != "number") or ($c.line < 1) or (($c.line | floor) != $c.line) then "comment[\($i)] (\($c.path // "?")): '\''line'\'' must be a positive integer" else empty end),
    (if ($c | has("side")) and ($c.side != null) and ($c.side != "RIGHT") and ($c.side != "LEFT") then "comment[\($i)] (\($c.path // "?")): '\''side'\'' must be RIGHT or LEFT" else empty end),
    (if ($c | has("start_line")) and ($c.start_line != null) and ((($c.start_line | type) != "number") or ($c.start_line < 1) or (($c.start_line | floor) != $c.start_line)) then "comment[\($i)] (\($c.path // "?")): '\''start_line'\'' must be a positive integer" else empty end),
    (if ($c | has("start_line")) and ($c.start_line != null) and (($c.line | type) == "number") and ($c.start_line >= $c.line) then "comment[\($i)] (\($c.path // "?")): '\''start_line'\'' (\($c.start_line)) must be less than '\''line'\'' (\($c.line))" else empty end),
    (if ($c | has("start_side")) and ($c.start_side != null) and ($c.start_side != "RIGHT") and ($c.start_side != "LEFT") then "comment[\($i)] (\($c.path // "?")): '\''start_side'\'' must be RIGHT or LEFT" else empty end),
    (if (($c.body | type) != "string") or (($c.body | gsub("^[[:space:]]+|[[:space:]]+$"; "") | length) == 0) then "comment[\($i)] (\($c.path // "?")): missing non-empty body" else empty end)
  ][]
' "$JSON_FILE")

if [ -n "$SCHEMA_ERRORS" ]; then
  echo "✗ Comment schema validation failed:" >&2
  echo "$SCHEMA_ERRORS" | sed 's/^/  - /' >&2
  exit 1
fi
echo "✓ All comment schemas valid (line/side)"

if [ "$COMMENT_COUNT" -eq 0 ]; then
  echo "============================================"
  echo "Validation passed (no inline comments)."
  exit 0
fi

# 4. Acquire diff
if [ -z "$DIFF_FILE" ]; then
  if ! command -v gh >/dev/null 2>&1; then
    echo "Error: gh CLI is required when --diff is not provided" >&2
    exit 1
  fi
  TMP_DIFF=$(mktemp)
  if ! gh pr diff "$PR_NUMBER" > "$TMP_DIFF"; then
    echo "✗ Failed to fetch diff for PR #$PR_NUMBER via gh pr diff" >&2
    exit 1
  fi
  DIFF_FILE="$TMP_DIFF"
fi

# 5. Parse diff hunks and validate each comment's path, side, line, and optional start_line
# Emits tab-separated valid lines: FILE\tSIDE\tLINE\tHUNK_ID
VALID_LINES_FILE=$(mktemp)
COMMENTS_TSV=$(mktemp)
cleanup() {
  [ -n "$TMP_DIFF" ] && rm -f "$TMP_DIFF"
  rm -f "$VALID_LINES_FILE" "$COMMENTS_TSV"
}
trap cleanup EXIT

awk '
  /^diff --git / {
    file = ""
    old_file = ""
    new_file = ""
    in_hunk = 0
    hunk_id = 0
    next
  }
  /^--- / {
    p = substr($0, 5)
    sub(/\t.*$/, "", p)
    if (p == "/dev/null") {
      old_file = ""
    } else {
      sub(/^a\//, "", p)
      old_file = p
    }
    next
  }
  /^\+\+\+ / {
    p = substr($0, 5)
    sub(/\t.*$/, "", p)
    if (p == "/dev/null") {
      new_file = ""
    } else {
      sub(/^b\//, "", p)
      new_file = p
    }
    file = (new_file != "" ? new_file : old_file)
    next
  }
  /^@@ / {
    if (file == "") next
    hunk_id++
    in_hunk = 1
    # Parse @@ -old_start[,old_count] +new_start[,new_count] @@
    header = $0
    sub(/^@@[[:space:]]+/, "", header)
    sub(/[[:space:]]+@@.*/, "", header)
    split(header, parts, /[[:space:]]+/)
    old_spec = parts[1]
    new_spec = parts[2]
    sub(/^-/, "", old_spec)
    sub(/^\+/, "", new_spec)
    split(old_spec, o, ",")
    split(new_spec, n, ",")
    old_line = o[1] + 0
    new_line = n[1] + 0
    next
  }
  in_hunk {
    if (/^\\ No newline at end of file/) next
    ch = substr($0, 1, 1)
    if (ch == "+") {
      printf "%s\tRIGHT\t%d\t%d\n", file, new_line, hunk_id
      new_line++
    } else if (ch == "-") {
      printf "%s\tLEFT\t%d\t%d\n", file, old_line, hunk_id
      old_line++
    } else if (ch == " " || $0 == "") {
      printf "%s\tRIGHT\t%d\t%d\n", file, new_line, hunk_id
      printf "%s\tLEFT\t%d\t%d\n", file, old_line, hunk_id
      old_line++
      new_line++
    }
  }
' "$DIFF_FILE" > "$VALID_LINES_FILE"

jq -r '
  .comments | to_entries[] |
  [
    .key,
    .value.path,
    (.value.side // "RIGHT"),
    .value.line,
    (.value.start_line // ""),
    (.value.start_side // (.value.side // "RIGHT"))
  ] | @tsv
' "$JSON_FILE" > "$COMMENTS_TSV"

if ! awk -F'\t' '
  NR == FNR {
    files[$1] = 1
    key = $1 SUBSEP $2 SUBSEP $3
    valid[key] = $4
    # Track min/max per file+side for helpful error diagnostics
    fs = $1 SUBSEP $2
    ln = $3 + 0
    if (!(fs in minl) || ln < minl[fs]) minl[fs] = ln
    if (!(fs in maxl) || ln > maxl[fs]) maxl[fs] = ln
    next
  }
  {
    idx = $1
    path = $2
    side = $3
    line = $4
    start_line = $5
    start_side = $6

    if (!(path in files)) {
      printf "✗ comment[%s]: file '\''%s'\'' is not in the PR diff\n", idx, path > "/dev/stderr"
      failed = 1
      next
    }

    end_key = path SUBSEP side SUBSEP line
    if (!(end_key in valid)) {
      fs = path SUBSEP side
      range_hint = (fs in minl) ? sprintf(" (diff %s lines span %d..%d)", side, minl[fs], maxl[fs]) : sprintf(" (no %s diff lines)", side)
      printf "✗ comment[%s]: %s:%s (%s) is not inside a diff hunk%s\n", idx, path, line, side, range_hint > "/dev/stderr"
      failed = 1
      next
    }

    if (start_line != "") {
      start_key = path SUBSEP start_side SUBSEP start_line
      if (!(start_key in valid)) {
        printf "✗ comment[%s]: start_line %s:%s (%s) is not inside a diff hunk\n", idx, path, start_line, start_side > "/dev/stderr"
        failed = 1
        next
      }
      if (valid[start_key] != valid[end_key]) {
        printf "✗ comment[%s]: multi-line range %s:%s-%s spans different diff hunks\n", idx, path, start_line, line > "/dev/stderr"
        failed = 1
        next
      }
      printf "✓ %s:%s-%s (%s)\n", path, start_line, line, side
    } else {
      printf "✓ %s:%s (%s)\n", path, line, side
    }
  }
  END {
    if (failed) exit 1
  }
' "$VALID_LINES_FILE" "$COMMENTS_TSV"; then
  echo "============================================" >&2
  echo "Validation failed: move out-of-hunk findings to the top-level 'body' field or fix line/side." >&2
  exit 1
fi

echo "============================================"
echo "Validation passed!"
