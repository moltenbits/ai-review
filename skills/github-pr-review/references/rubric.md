# Shared Code Review Rubric

All 5 specialized reviewers follow this rubric to keep findings consistent, high-signal, and strictly aligned with the active review mode across every AI model and harness.

## Review Modes (Critical Distinction)

Every review runs in one of two explicit modes. **Check the mode before reporting any finding:**

### 1. Change-Focused Mode *(PR Reviews & Local Branch Diff Reviews)*

Focus **exclusively on the work at hand and its intended outcome** (PR title/description or branch commits):

- **Read-Only Context Boundary**: Full source files, callers, middleware, and untouched context lines (` `) inside diff hunks are **read-only context** used to verify guards, types, and contracts—**never** targets to audit for pre-existing issues.
- **The Revert Test**: Ask *"If this diff were reverted, would this issue still exist in the same form?"* If **yes**, **do not report it**—even if it is real and high-confidence.
- **Only two finding relations are allowed in Change-Focused Mode:**
  1. **`introduced_in_diff`**: A defect directly on lines added (`+`) or modified by the change, or caused by deleting (`-`) a required guard, check, or cleanup.
  2. **`broken_by_diff`** *(P0/P1 only)*: An untouched caller or surrounding line that is **newly broken** because the diff changed a function signature, return type, nullability, side effect, or shared contract.
- **No P3 Nitpicks by Default**: Suppress `P3` (Low / optional style, naming, or minor polish) findings in Change-Focused Mode unless explicitly requested. Focus on **P0–P2** issues that materially affect correctness, security, performance, reliability, or newly introduced architectural regressions.
- **Zero Findings Is a Great Outcome**: Most PRs have zero issues in 2–4 of the 5 specialties. Never invent nitpicks or pre-existing critiques just to produce output—returning no findings is expected and preferred when the diff is clean in your specialty.

#### Scope Calibration Examples (Change-Focused Mode)

- **DON'T**: A PR adds 4 lines to an existing 180-line `UserService` class → flagging pre-existing "God class / SRP violation" or an untouched `SELECT *` query 60 lines below.
- **DON'T**: Flagging formatting, naming preferences, untouched context lines near a hunk, or requesting unrelated refactors outside the PR's stated goal.
- **DO**: Flagging a new DB query added inside an existing loop (newly introduced N+1), an unparameterized SQL query introduced by the PR, or a deleted null check that breaks an existing caller (`broken_by_diff`).

### 2. Codebase Audit Mode *(`local-review --all [path]`)*

When auditing the full repository or a target directory (`--all`), there is no diff scope restriction:

- **Pre-existing issues (`pre_existing`) ARE in scope**: Report latent security, performance, error-handling, boundary, and architectural/SOLID debt across all target files.
- **P3 improvements ARE in scope**: Optional clarity, naming, cohesion, and maintainability improvements with confidence `>= 80` may be reported as `P3`.

---

## Severity Levels (P0–P3)

| Level | Name | Criteria | Suggested PR Event | Default Modes |
|-------|------|----------|--------------------|---------------|
| **P0** | Critical | Must fix — exploitable security vulnerability, data loss/corruption, crash, or broken core invariant | `REQUEST_CHANGES` | Change-Focused & Audit |
| **P1** | High | Should fix — correctness bug, major performance bottleneck, broken error handling, or significant maintainability hazard | `REQUEST_CHANGES` | Change-Focused & Audit |
| **P2** | Medium | Consider fixing or track as follow-up — moderate code smell, minor performance/edge-case issue, suboptimal error handling | `COMMENT` | Change-Focused & Audit |
| **P3** | Low | Optional improvement — minor clarity, naming, cohesion, or low-impact refinement | `APPROVE` | **Audit (`--all`) only** *(or opt-in `--include-p3`)* |

### Suggested Event Type Rule

- Any **P0** or **P1** finding → `REQUEST_CHANGES`
- Else if any **P2** finding → `COMMENT`
- Else (only **P3** or no findings) → `APPROVE`

## Confidence Threshold (`>= 80`)

Score every candidate finding from `0` to `100`:

| Score | Meaning | Report? |
|-------|---------|---------|
| `0–49` | Speculative, false positive, or out-of-scope pre-existing code in diff mode | No |
| `50–79` | Stylistic preference, low-certainty theoretical edge case, or weak signal | No |
| `80–89` | Real, verifiable issue supported by the code in context | Yes |
| `90–100` | High-certainty defect or critical vulnerability | Yes |

**Hard rule:** Only emit findings with `confidence >= 80`. Read full surrounding source files (not just isolated diff lines) before reporting an issue so you do not miss existing guards, validation, or abstractions.

## Finding Requirements

Every reported finding must include:

- **Reviewer**: `solid`, `security`, `performance`, `error-handling`, or `boundary`
- **Severity**: `P0`, `P1`, `P2` (plus `P3` in Codebase Audit Mode or when opted in)
- **Confidence**: integer `80–100`
- **Change Relation**: `introduced_in_diff`, `broken_by_diff`, or `pre_existing` (`pre_existing` is only valid in Codebase Audit Mode)
- **Category**: concise defect type (e.g., `SQL Injection`, `N+1 Query`, `Null Dereference`, `SRP Violation`)
- **File & Line**: repository-relative path and exact line number (`side`: `RIGHT` for added/context lines in the new file; `LEFT` only for deleted lines in the old file; optional `start_line` for multi-line ranges)
- **Title**: short one-line summary
- **Description**: concrete explanation referencing exact symbols/lines and the failure, exploit, or impact scenario (and causal link to the diff when `broken_by_diff`)
- **Suggestion** (optional): exact drop-in replacement code formatted as a GitHub `suggestion` block whenever a concrete single- or multi-line code fix exists. Do **not** include prose or diff markers (`+`/`-`) inside a `suggestion` block.

## Markdown Finding Format (Interactive Subagent Output)

```markdown
## <Reviewer Title> Review

### Critical (P0) — Must Fix
- **[path/to/file.ts:42]** Short title
  - Category: <issue type>
  - Confidence: 95
  - Relation: introduced_in_diff
  - Side: RIGHT
  - Details: <concrete explanation and impact/scenario>
  - Fix:
    ```suggestion
    // exact replacement code for line 42
    ```

### High (P1) — Should Fix
...
```

Omit severity headings that have no findings. If a reviewer finds no in-scope issues with confidence `>= 80`, explicitly state: `No findings with confidence >= 80.`
