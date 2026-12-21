# GitHub PR Review API Reference

Reference for creating pending (draft) or published pull request reviews safely with `gh api`.

## Always Use JSON Payloads (`--input`)

Never pass comments with `-f 'comments[][body]=...'` array flags—shell escaping and `gh` flag parsing corrupt markdown code blocks and ` ```suggestion ` fences, and `--raw-field` stringifies integers. Always write a JSON file and pass `--input <file>`.

## Payload Schema

```json
{
  "commit_id": "<latest PR head commit SHA>",
  "body": "Overall review summary",
  "comments": [
    {
      "path": "src/auth.ts",
      "line": 45,
      "side": "RIGHT",
      "body": "**P0 | Security (95% confidence)** Hardcoded secret.\n\n```suggestion\nconst apiKey = process.env.API_KEY;\n```"
    }
  ]
}
```

### Field Rules

| Field | Required | Rules |
|-------|----------|-------|
| `commit_id` | Yes | Latest commit SHA: `gh pr view <PR> --json headRefOid --jq '.headRefOid'` (or `.commits[-1].oid`). |
| `body` | Recommended | Top-level review summary (also holds any findings outside diff hunks). |
| `event` | **Omit for pending** | **Never include `event`** for draft reviews. Omitting `event` creates a `PENDING` review visible only to the authenticated user until submitted in the GitHub UI. Only set `COMMENT`, `APPROVE`, or `REQUEST_CHANGES` when explicitly publishing (e.g., CI bots). |
| `comments[].path` | Yes | Repository-relative file path present in the PR diff. |
| `comments[].line` | Yes | Positive integer line number **inside a diff hunk** (new-file line for `RIGHT`, old-file line for `LEFT`). Never use the deprecated `position` parameter. |
| `comments[].side` | Optional | `"RIGHT"` (default, added or context lines) or `"LEFT"` (deleted lines only). |
| `comments[].start_line` | Optional | First line of a multi-line comment/suggestion (`start_line < line`, within the same diff hunk). |
| `comments[].start_side` | Optional | Side of `start_line` (`"RIGHT"` or `"LEFT"`). |
| `comments[].body` | Yes | Non-empty Markdown body. Use ` ```suggestion ` fences for exact line replacements. |

## Determining Valid `line` and `side` From a Diff

Given a hunk header `@@ -20,9 +22,13 @@`:
- Old-file line counter starts at `20`; new-file line counter starts at `22`.
- Context line (` `): exists on both sides; increment both counters. Comment using the new-file line with `"side": "RIGHT"`.
- Added line (`+`): increment new-file counter only. Comment using the new-file line with `"side": "RIGHT"`.
- Deleted line (`-`): increment old-file counter only. Comment using the old-file line with `"side": "LEFT"`.
- Lines outside any `@@` hunk **cannot** receive inline review comments—place those findings in the top-level `body` instead.

## Pending Review Limitations

- **Pending reviews cannot be edited to add more comments** via the REST API. Include all comments in the single `POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews` call.
- **GitHub Actions note**: A `PENDING` review created by `github-actions[bot]` is private to the bot account and invisible to human reviewers. In CI, explicitly publish a `COMMENT` review (or write to `$GITHUB_STEP_SUMMARY` / artifacts) instead of creating a pending review.

## Common API Errors & Fixes

| Error | Cause | Fix |
|-------|-------|-----|
| `Pull request review thread line must be part of the diff` / HTTP 422 | `line` or `start_line` is outside changed hunks, or wrong `side` | Run `validate-review.sh <PR> <json>`; move out-of-hunk findings into top-level `body`. |
| `Expected value to not be null` | Empty/missing `path`, `line`, or `body` | Ensure every comment has non-empty `path`, integer `line >= 1`, and non-empty `body`. |
| `User can only have one pending review per pull request` | You already have an unsubmitted pending review on this PR | Submit or delete the existing draft review in the GitHub UI, then re-run `post-review.sh`. |
| `"comments", "commit_id" are not permitted keys` | Attempted to `PUT` comments onto an existing review | Delete the draft and recreate with all comments in one `POST`. |
| `Could not comment pull request review` | Called `/events` on an already-submitted review | Do not include `event` when creating a pending review. |

## Fallback: Individual Comments

If a batch review `POST` fails for reasons other than invalid lines and you need to fall back to individual comments (note: individual comments publish immediately, not as a draft):

```bash
gh api "repos/:owner/:repo/pulls/<PR_NUMBER>/comments" \
  -X POST \
  -H "Accept: application/vnd.github+json" \
  -H "X-GitHub-Api-Version: 2022-11-28" \
  --input /tmp/single-comment.json
```
