---
name: github-pr-review
description: >-
  Review a GitHub pull request with 5 parallel specialized reviewers (SOLID,
  Security, Performance, Error Handling, Boundary Conditions) focused strictly
  on the PR's changes and intended outcome, validate line mappings against the
  diff, and create a private PENDING (draft) review via gh CLI. Use when asked
  to review a GitHub PR or post PR review feedback.
compatibility: Requires git, gh (authenticated GitHub CLI), and jq.
metadata:
  version: "3.0.0"
---

# GitHub PR Review

Run a **change-focused** multi-agent code review on a GitHub pull request and create a **PENDING (draft) review** via `gh api --input`. Pending reviews remain private until the user edits and submits them in the GitHub UI.

All relative paths below (`references/...`, `scripts/...`, `assets/...`) are relative to this skill's directory.

## Inputs

- **`PR_NUMBER`** (optional): numeric PR identifier (e.g. `123`). If omitted, resolve from the current branch.
- **`--offline`** (optional): write `/tmp/pr-review-<PR_NUMBER>.json` and `/tmp/pr-review-<PR_NUMBER>.md` locally without posting to GitHub. Re-running later without `--offline` posts the saved review.

## Workflow

Execute these steps in order without skipping prerequisites, scope filtering, or validation:

### 1. Verify prerequisites

```bash
gh --version && jq --version
```

If `gh` is missing, stop immediately and instruct the user to install it (`https://cli.github.com/`) and run `gh auth login`.

### 2. Resolve the PR number

If no PR number was given:

```bash
gh pr view --json number --jq '.number'
```

If this fails, stop and ask the user for a PR number.

### 3. Check for a pre-existing offline review

If `/tmp/pr-review-<PR_NUMBER>.json` already exists **and `--offline` is not set**, skip steps 4–7 and proceed directly to **step 8 (Validate and Post)**.

### 4. Gather PR intent, metadata, and diff

Fetch the PR's **title and description** alongside its commit SHA and diff so every reviewer judges the changes against the PR's intended outcome rather than expanding scope:

```bash
PR_META=$(gh pr view <PR_NUMBER> --json title,body,headRefOid)
COMMIT_SHA=$(echo "$PR_META" | jq -r '.headRefOid')
gh pr diff <PR_NUMBER> > /tmp/pr-diff-<PR_NUMBER>.patch
gh pr diff <PR_NUMBER> --name-only
```

### 5. Run the 5 specialized reviewers in parallel (Change-Focused Mode)

Read [references/rubric.md](references/rubric.md) and launch **5 parallel read-only subagents** using your platform's native subagent tool (or run all 5 passes sequentially if subagents are unavailable), one per specialty:

| Reviewer | Rubric |
|----------|--------|
| **SOLID & Architecture** | [references/reviewers/solid.md](references/reviewers/solid.md) |
| **Security** | [references/reviewers/security.md](references/reviewers/security.md) |
| **Performance** | [references/reviewers/performance.md](references/reviewers/performance.md) |
| **Error Handling** | [references/reviewers/error-handling.md](references/reviewers/error-handling.md) |
| **Boundary Conditions** | [references/reviewers/boundary.md](references/reviewers/boundary.md) |

Provide every reviewer with:
1. Explicit mode: **Change-Focused Mode (PR Review)**, plus the PR title and description (intended outcome).
2. The contents of `references/rubric.md` and its specialty file from `references/reviewers/`.
3. The PR diff (`/tmp/pr-diff-<PR_NUMBER>.patch`) and changed file list.
4. Strict scope instructions:
   - Read full changed source files and callers as **read-only context** to verify guards/types—**do not audit untouched code for pre-existing issues**.
   - Apply the **Revert Test**: if the issue would still exist unchanged if this PR were reverted, **do not report it**.
   - Only emit `introduced_in_diff` findings (on `+`/`-` changed lines) or **P0/P1** `broken_by_diff` regressions directly caused by the PR.
   - Skip `P3` optional polish/nitpicks; only report **P0–P2** findings with confidence `>= 80`. Returning zero findings is expected and good when the diff is clean in that specialty.

### 6. Consolidate and apply the Scope-Rejection Gate

Audit every candidate finding across all 5 reviewers before keeping it:
- **Revert Test / Pre-existing check**: drop any `pre_existing` finding or anything that is unrelated to the PR's changes and intended outcome.
- **Nitpick check**: drop `P3` findings (unless the user explicitly asked to include nitpicks) and any finding with `confidence < 80`.
- **Untouched-line check**: drop findings targeting untouched context lines (` `) or lines outside diff hunks **unless** they are **P0 or P1** causal regressions directly broken by the diff (`broken_by_diff`).
- Deduplicate overlapping findings on the same file/line (keep highest severity and merge attribution).
- Sort by severity (`P0` → `P1` → `P2`), then descending confidence.
- Compute the **suggested event** for the Markdown summary only:
  - Any P0 or P1 → `REQUEST_CHANGES`
  - Else any P2 → `COMMENT`
  - Else → `APPROVE`

### 7. Build `/tmp/pr-review-<PR_NUMBER>.json` and `/tmp/pr-review-<PR_NUMBER>.md`

Follow [references/github-api.md](references/github-api.md) and [assets/review-template.json](assets/review-template.json):

- **Never include an `event` field** in the JSON payload (ensures a private `PENDING` draft review).
- **Use `line` and `side`** (`RIGHT` for added/context lines in the new file; `LEFT` for deleted lines in the old file; optional `start_line`/`start_side` for multi-line ranges inside the same hunk). **Never use deprecated `position`.**
- Include a GitHub ` ```suggestion ` block in comment bodies whenever a concrete drop-in code fix exists.
- Attribute every comment with severity, reviewer, and confidence (e.g. `**P1 | Security (92% confidence)** ...`).
- If a **P0/P1 `broken_by_diff`** regression targets a line outside any diff hunk, include it in the top-level `body` under `### Additional Findings (Causal Regressions Outside Diff Hunks)` rather than `comments[]` so GitHub does not reject the payload with HTTP 422. Never place pre-existing or P2/P3 findings there.
- Write the human-readable consolidated summary (including PR title, suggested event type, and severity table) to `/tmp/pr-review-<PR_NUMBER>.md`.

### 8. Validate and post (or stop in `--offline` mode)

Always run the validator against the saved diff before posting:

```bash
./scripts/validate-review.sh <PR_NUMBER> /tmp/pr-review-<PR_NUMBER>.json --diff /tmp/pr-diff-<PR_NUMBER>.patch
```

Fix any reported line/hunk errors (or move qualifying P0/P1 causal regressions to `body`) and re-validate until it passes.

- **If `--offline` is set**: stop here. Report the severity breakdown and paths to `/tmp/pr-review-<PR_NUMBER>.md` and `/tmp/pr-review-<PR_NUMBER>.json`, and note that re-running without `--offline` will post the draft.
- **Otherwise (default)**: post as a `PENDING` draft review:

```bash
./scripts/post-review.sh <PR_NUMBER> /tmp/pr-review-<PR_NUMBER>.json --yes --diff /tmp/pr-diff-<PR_NUMBER>.patch
```

Report the severity breakdown, comment count, and remind the user to inspect and submit the pending review on GitHub.

## Non-Negotiable Rules

- Never include `"event"` in the JSON payload or pass `--event` from this interactive skill.
- Never use `gh api -f 'comments[][body]=...'` array syntax—always use JSON files with `--input` via `scripts/post-review.sh`.
- Never use deprecated `position`—always use `line`/`side`.
- Always enforce Change-Focused Mode (Revert Test, no pre-existing nitpicks) and validate with `scripts/validate-review.sh` before posting.
