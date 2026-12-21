---
name: local-review
description: >-
  Review local git branch changes (change-focused diff against the default
  branch or uncommitted changes) or run a broad codebase audit (--all [path])
  using 5 parallel specialized reviewers and write a structured report to
  /tmp/local-review.md. Use when asked to review local changes before a PR or
  audit a codebase/directory.
compatibility: Requires git.
metadata:
  version: "3.0.0"
---

# Local Code Review

Review local code using 5 specialized reviewers in parallel, producing a consolidated Markdown report at `/tmp/local-review.md`.

This skill intentionally operates in **two distinct modes** depending on arguments:
- **Diff mode (default)** → **Change-Focused Mode**: stays strictly focused on the branch/uncommitted changes and their intended outcome (P0–P2 only, Revert Test enforced, no pre-existing nitpicks).
- **`--all [path]`** → **Codebase Audit Mode**: audits every tracked file in scope broadly, including pre-existing tech debt, latent issues, and **P3** optional improvements/nitpicks.

All relative paths below (`references/...`) are relative to this skill's directory.

## Inputs

- **No arguments**: review branch diff against the default branch (falling back to uncommitted `git diff HEAD` if branch diff is empty) in **Change-Focused Mode**.
- **`<path-or-glob>`**: scope the diff review to matching paths (e.g. `src/auth.ts`, `src/**`) in **Change-Focused Mode**.
- **`--all [path]`**: review all tracked files in the repository (or under `path`, e.g. `--all ./src/auth`) in **Codebase Audit Mode**.
- **`--base <branch>`** (optional): override the detected base branch for diff mode.

## Workflow

### 1. Resolve the review scope and intent

**Change-Focused Mode (default — diff mode):**

Determine the base branch (unless `--base` was provided):

```bash
MAIN_BRANCH=$(git symbolic-ref refs/remotes/origin/HEAD 2>/dev/null | sed 's@^refs/remotes/origin/@@')
if [ -z "$MAIN_BRANCH" ]; then
  git rev-parse --verify main >/dev/null 2>&1 && MAIN_BRANCH=main || MAIN_BRANCH=master
fi
```

Collect the diff, changed files, and branch commit intent (append `-- <path>` to diff commands when scoped):

```bash
git log "${MAIN_BRANCH}..HEAD" --oneline -n 20
git diff "${MAIN_BRANCH}...HEAD"
git diff "${MAIN_BRANCH}...HEAD" --name-only
```

If that diff is empty, fall back to `git diff HEAD` (and `git diff HEAD --name-only`). If still empty, report that there are no changes to review and stop. Note relevant untracked files if any exist.

**Codebase Audit Mode (`--all`):**

```bash
git ls-files            # or: git ls-files -- <path>
```

### 2. Run the 5 specialized reviewers in parallel

Read [references/rubric.md](references/rubric.md) and launch **5 parallel read-only subagents** using your platform's native subagent tool (or run all 5 passes sequentially if subagents are unavailable), one per specialty:

| Reviewer | Rubric |
|----------|--------|
| **SOLID & Architecture** | [references/reviewers/solid.md](references/reviewers/solid.md) |
| **Security** | [references/reviewers/security.md](references/reviewers/security.md) |
| **Performance** | [references/reviewers/performance.md](references/reviewers/performance.md) |
| **Error Handling** | [references/reviewers/error-handling.md](references/reviewers/error-handling.md) |
| **Boundary Conditions** | [references/reviewers/boundary.md](references/reviewers/boundary.md) |

Provide each reviewer with:
1. `references/rubric.md` and its specialty file from `references/reviewers/`.
2. The active mode (**Change-Focused Mode** vs **Codebase Audit Mode**), target file list, and—in diff mode—the diff plus commit messages.
3. Mode-specific scope instructions:
   - **In Change-Focused Mode**: read full source files strictly as **read-only context** to verify guards/types; apply the **Revert Test** (drop pre-existing issues); report only `introduced_in_diff` (P0–P2) or `broken_by_diff` (P0/P1) with confidence `>= 80`; skip P3 nitpicks; zero findings is expected when the diff is clean in a specialty.
   - **In Codebase Audit Mode (`--all`)**: audit all target files thoroughly—pre-existing bugs, architectural debt, and **P3** optional improvements/nitpicks with confidence `>= 80` ARE in scope.

### 3. Consolidate and write `/tmp/local-review.md`

- Filter to `confidence >= 80`.
- **In Change-Focused Mode**, apply the **Scope-Rejection Gate**: drop any `pre_existing` findings, unrelated P3 nitpicks, or findings on untouched lines unless they are **P0/P1** `broken_by_diff` regressions directly caused by the diff.
- **In Codebase Audit Mode (`--all`)**, retain all `P0–P3` findings (`>= 80` confidence) across the target files.
- Deduplicate overlapping findings and sort `P0` → `P1` → `P2` → `P3` (then descending confidence).
- Omit severity sections that have zero findings.
- Write the report to `/tmp/local-review.md`:

```markdown
# Local Review

**Branch:** <current branch>
**Mode:** <"Changes from <base> (Change-Focused)" | "Uncommitted changes (Change-Focused)" | "Codebase Audit (--all)" | "Codebase Audit (--all <path>)">
**Files reviewed:** <count>
**Review date:** <YYYY-MM-DD>

## Summary

<1-3 sentence overview of the changeset or audited codebase and overall quality>

| Severity | Count |
|----------|-------|
| P0 Critical | N |
| P1 High | N |
| P2 Medium | N |
| P3 Low | N |

## Critical (P0) — Must Fix

### <file:line> — <title>
**Reviewer:** <specialty> | **Category:** <category> | **Confidence:** <N>%

<concrete description and impact/scenario>

```suggestion
// concrete replacement code when applicable
```
```

### 4. Report back to the user

Print a concise summary showing the path (`/tmp/local-review.md`), active mode, total findings, severity counts, and any P0/P1 highlights. Do not post anything to GitHub from this skill.
