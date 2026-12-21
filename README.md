# AI Code Review — Model-Agnostic Skills & Headless CLI

Based on [aidankinzett/claude-git-pr-skill#3](https://github.com/aidankinzett/claude-git-pr-skill/pull/3).

Model-agnostic, multi-agent code review workflows for **GitHub pull requests** and **local code changes** using **5 specialized reviewers** with consistent **P0–P3** severity scoring and an **80%+ confidence threshold**. Ships as both portable **Agent Skills (`skills/`)** and a zero-dependency **headless CLI / CI runner (`ai-review`)**.

## Table of Contents

- [Installation](#installation)
  - [Quick Reference by Harness](#quick-reference-by-harness)
  - [Universal Install (`npx skills`)](#universal-install-npx-skills)
  - [Google Antigravity (Gemini 4 Neon)](#google-antigravity-gemini-4-neon)
  - [Google Gemini CLI](#google-gemini-cli)
  - [OpenAI Codex (GPT-6.3 Astra)](#openai-codex-gpt-63-astra)
  - [Claude Code](#claude-code)
  - [Cursor, GitHub Copilot, Windsurf, and OpenCode](#cursor-github-copilot-windsurf-and-opencode)
  - [Interactive Usage](#interactive-usage)
- [Headless CLI and CI Automation](#headless-cli-and-ci-automation)
  - [Supported Providers](#supported-providers)
  - [CLI Examples](#cli-examples)
  - [GitHub Actions CI](#github-actions-ci)
- [How It Works](#how-it-works)
  - [Severity, Confidence, and Review Modes](#severity-confidence-and-review-modes)
  - [GitHub PR Safety Guarantees](#github-pr-safety-guarantees)
- [Repository Structure](#repository-structure)
- [Development and Testing](#development-and-testing)

---

## Installation

The `skills/` directory follows the open [Agent Skills (`agentskills.io`)](https://agentskills.io) format, so the same skills work across every major AI coding harness.

### Quick Reference by Harness

| Harness / Editor | Global Skills Path | Project Skills Path | Install Command |
|------------------|--------------------|---------------------|-----------------|
| **Universal (`npx skills`)** | Auto-detected | Auto-detected | `npx skills add moltenbits/ai-review` |
| **Shared `.agents/skills`** | `~/.agents/skills/` | `.agents/skills/` | `./scripts/install.sh --target agents` |
| **Google Antigravity** *(Gemini 4 Neon)* | `~/.gemini/config/plugins/` or `~/.gemini/config/skills/` | `.agents/skills/` | `agy plugin install ./plugins/ai-review` or `--target antigravity` |
| **Google Gemini CLI** | `~/.gemini/skills/` | `.gemini/skills/` *(or `.agents/skills/`)* | `./scripts/install.sh --target gemini-cli` |
| **OpenAI Codex** *(GPT-6.3 Astra)* | `~/.agents/skills/` (+ `~/.codex/agents/`) | `.agents/skills/` (+ `.codex/agents/`) | `./scripts/install.sh --target codex --with-codex-agents` |
| **Claude Code** | `~/.claude/skills/` | `.claude/skills/` | `./scripts/install.sh --target claude` |
| **Cursor** | `~/.cursor/skills/` | `.cursor/skills/` *(or `.agents/skills/`)* | `./scripts/install.sh --target cursor` |
| **GitHub Copilot** *(VS Code)* | `~/.copilot/skills/` | `.github/skills/` *(or `.agents/skills/`)* | `./scripts/install.sh --target copilot` |
| **Windsurf** | `~/.codeium/windsurf/skills/` | `.windsurf/skills/` | `./scripts/install.sh --target windsurf` |
| **OpenCode** | `~/.config/opencode/skills/` | `.opencode/skills/` *(or `.agents/skills/`)* | `./scripts/install.sh --target opencode` |

> Tip: `./scripts/install.sh` accepts comma-separated targets (e.g. `--target antigravity,codex,claude,cursor`), `--scope project --dir /path/to/repo`, `--mode copy` (defaults to `symlink`), and `--uninstall`.

### Universal Install (`npx skills`)

Interactive installer supporting Antigravity, Codex, Claude Code, Gemini CLI, Cursor, Copilot, Windsurf, OpenCode, and more:

```bash
npx skills add moltenbits/ai-review
```

### Google Antigravity (Gemini 4 Neon)

Install as a native Antigravity plugin (registers both `github-pr-review` and `local-review`):

```bash
agy plugin install https://github.com/moltenbits/ai-review/tree/main/plugins/ai-review
# Or from a local clone:
agy plugin install ./plugins/ai-review
```

Or install skills directly with the bundled installer:

```bash
./scripts/install.sh --target antigravity                                # Global (~/.gemini/config/skills)
./scripts/install.sh --target agents --scope project --dir /path/to/repo # Project (.agents/skills)
```

### Google Gemini CLI

```bash
./scripts/install.sh --target gemini-cli                                 # Global (~/.gemini/skills)
./scripts/install.sh --target gemini-cli --scope project --dir /path/to/repo
```

### OpenAI Codex (GPT-6.3 Astra)

```bash
# Install skills to ~/.agents/skills AND optional read-only subagents to ~/.codex/agents
./scripts/install.sh --target codex --with-codex-agents

# Or project-scoped (.agents/skills + .codex/agents)
./scripts/install.sh --target codex --scope project --dir /path/to/repo --with-codex-agents
```

Invoke in Codex with `$github-pr-review` / `$local-review` (or natural language like *"Review PR #123"*).

### Claude Code

```bash
./scripts/install.sh --target claude                                     # Global (~/.claude/skills)
./scripts/install.sh --target claude --scope project --dir /path/to/repo # Project (.claude/skills)
```

### Cursor, GitHub Copilot, Windsurf, and OpenCode

```bash
# Pick any combination of targets (global by default; add --scope project --dir <repo> for team sharing)
./scripts/install.sh --target cursor
./scripts/install.sh --target copilot
./scripts/install.sh --target windsurf
./scripts/install.sh --target opencode

# Or install multiple harnesses in one command
./scripts/install.sh --target antigravity,codex,claude,cursor,copilot --with-codex-agents
```

> For team-wide sharing across Antigravity, Codex, Cursor, Copilot, Gemini CLI, and OpenCode from a single folder, commit skills into `.agents/skills/`:
> ```bash
> ./scripts/install.sh --target agents --scope project --dir /path/to/repo --mode copy
> ```

### Interactive Usage

- **PR review (Change-Focused):** `/github-pr-review [PR_NUMBER] [--offline]` (or `$github-pr-review` in Codex)
- **Local diff review (Change-Focused):** `/local-review [path] [--base <branch>]` (or `$local-review` in Codex)
- **Codebase audit (broad, includes pre-existing issues & P3):** `/local-review --all [path]`

---

## Headless CLI and CI Automation

Requires **Node.js >= 20** (zero `npm install` needed), `git`, and `gh` (for PR reviews).

Optional global command link (so you can run `ai-review` from any repo instead of `node /path/to/bin/ai-review.mjs`):

```bash
npm link
```

### Supported Providers

Check detected API keys and local coding CLIs:

```bash
node bin/ai-review.mjs providers
```

| Provider | Type | Default Model | Auth / Requirement |
|----------|------|---------------|--------------------|
| `gemini` | REST API | `gemini-4-neon` | `GEMINI_API_KEY` or `GOOGLE_API_KEY` |
| `openai` | Responses API | `gpt-6.3-astra` | `OPENAI_API_KEY` |
| `openai-compat` | Chat Completions | `gpt-6.3-astra` | `OPENAI_BASE_URL` (+ optional `OPENAI_API_KEY`) |
| `anthropic` | Messages API | `claude-sonnet-4-6` | `ANTHROPIC_API_KEY` |
| `agy` | Local CLI | `gemini-4-neon-high` | Logged-in `agy` CLI |
| `codex` | Local CLI | `gpt-6.3-astra` | Logged-in `codex` CLI |
| `claude` | Local CLI | `sonnet` | Logged-in `claude` CLI |

### CLI Examples

```bash
# Google Gemini 4 Neon (REST API — creates PENDING draft)
GEMINI_API_KEY=... node bin/ai-review.mjs pr --provider gemini --model gemini-4-neon

# OpenAI GPT-6.3 Astra (Responses API — offline mode)
OPENAI_API_KEY=... node bin/ai-review.mjs pr 123 --provider openai --model gpt-6.3-astra --offline

# Anthropic Claude (Messages API)
ANTHROPIC_API_KEY=... node bin/ai-review.mjs pr 123 --provider anthropic --model claude-sonnet-4-6

# Local coding CLIs (uses your existing interactive login — no API key needed)
node bin/ai-review.mjs pr 123 --provider agy --model gemini-4-neon-xhigh
node bin/ai-review.mjs pr 123 --provider codex --model gpt-6.3-astra
node bin/ai-review.mjs pr 123 --provider claude

# Local diff review (Change-Focused) or full directory audit (--all includes P3 & pre-existing)
node bin/ai-review.mjs local --provider gemini
node bin/ai-review.mjs local ./src/auth --all --provider openai

# OpenAI-compatible endpoints (OpenRouter, Ollama, LiteLLM, vLLM, Azure)
OPENAI_BASE_URL=http://localhost:11434/v1 node bin/ai-review.mjs local \
  --provider openai-compat --model qwen2.5-coder:32b

# Validate any PR review JSON payload against diff hunks
node bin/ai-review.mjs validate 123 /tmp/pr-review-123.json
```

### GitHub Actions CI

Copy [examples/github-actions/ai-review.yml](examples/github-actions/ai-review.yml) into `.github/workflows/ai-review.yml` in your repository and set `GEMINI_API_KEY` or `OPENAI_API_KEY` in Actions secrets.

Useful CI flags:
- `--publish COMMENT` (or `APPROVE`, `REQUEST_CHANGES`, `AUTO`) — publishes the review immediately so humans can see bot comments.
- `--github-step-summary` — appends the consolidated Markdown report to `$GITHUB_STEP_SUMMARY`.
- `--fail-on P0` (or `P1`) — exits with code `2` if findings meet or exceed the severity threshold.

---

## How It Works

Every review dispatches **5 specialized reviewers in parallel**:

| Reviewer | Focus Area |
|----------|------------|
| **SOLID & Architecture** (`solid`) | SRP/OCP/LSP/ISP/DIP violations, coupling, god classes, duplication |
| **Security** (`security`) | OWASP Top 10, SQL/command/XSS/NoSQL injection, auth/IDOR, secrets, SSRF, crypto |
| **Performance** (`performance`) | N+1 queries, missing indexes, O(n²) hotspots, memory leaks, blocking I/O |
| **Error Handling** (`error-handling`) | Swallowed exceptions, unhandled promises, leaked resources, missing transactions |
| **Boundary Conditions** (`boundary`) | Null dereference, falsy bugs, empty collections, off-by-one, numeric/timezone limits |

### Severity, Confidence, and Review Modes

Only findings with **confidence >= 80%** are emitted, scored **P0–P3**, with strict scope differentiation between **Change-Focused** reviews and **Codebase Audits**:

- **Change-Focused Mode** (`github-pr-review` and default `local-review` diff mode): Reads full files strictly as read-only context and enforces the **Revert Test**—drops pre-existing issues, suppresses `P3` nitpicks by default (opt in via `--include-p3`), uses PR title/description or branch commits as intended-outcome context, and only reports defects introduced on changed lines or `P0`/`P1` causal regressions newly broken by the diff.
- **Codebase Audit Mode** (`local-review --all [path]`): Broadly audits all tracked files in scope—pre-existing bugs, architectural/SOLID debt, and `P3` optional improvements ARE included.

| Level | Name | Meaning | Suggested PR Event | Default Modes |
|-------|------|---------|--------------------|---------------|
| **P0** | Critical | Must fix — security vulnerability, data loss/corruption, crash | `REQUEST_CHANGES` | Change-Focused & Audit |
| **P1** | High | Should fix — correctness bug, major performance/error-handling flaw | `REQUEST_CHANGES` | Change-Focused & Audit |
| **P2** | Medium | Consider fixing or track as follow-up | `COMMENT` | Change-Focused & Audit |
| **P3** | Low | Optional improvement / minor polish | `APPROVE` | **Audit (`--all`) only** *(or `--include-p3`)* |

### GitHub PR Safety Guarantees

- **Private PENDING (draft) reviews by default** — omits `event` in JSON payloads so no notifications are sent until you inspect, edit, and submit in the GitHub UI.
- **Deterministic `line`/`side` diff validation** — validates every inline comment against parsed unified diff hunks (never uses deprecated `position`). Qualifying P0/P1 causal regressions outside diff hunks are placed in the top-level review body instead of failing with HTTP 422.
- **JSON payloads via `gh api --input`** — preserves Markdown formatting and one-click GitHub ` ```suggestion ` blocks.
- **Explicit CI publishing (`--publish COMMENT`)** — optional opt-in for GitHub Actions, where bot-owned `PENDING` reviews would otherwise be invisible to humans.

---

## Repository Structure

```text
AGENTS.md                               # Universal agent instructions for this repo
package.json                            # Zero-dependency Node >=20 CLI package
bin/ai-review.mjs                       # Headless multi-agent CLI entrypoint
core/                                   # Single source of truth (model- & harness-neutral)
  rubric.md                             # Shared P0-P3 severity & >=80% confidence rubric
  reviewers/                            # 5 specialized reviewer rubrics
  schemas/reviewer-output.schema.json   # Strict JSON schema shared across all providers
  references/github-api.md              # GitHub PR review API & line/side reference
  assets/review-template.json           # Line/side review JSON template
  scripts/                              # validate-review.sh & post-review.sh
skills/                                 # Portable Agent Skills (agentskills.io standard)
  github-pr-review/                     # Self-contained PR review skill
  local-review/                         # Self-contained local review skill
plugins/
  ai-review/                            # Strict-validated Google Antigravity plugin bundle
adapters/
  codex/agents/*.toml                   # Generated read-only Codex custom subagents
src/                                    # CLI implementation (diff parser, consolidator, providers)
scripts/
  sync.mjs                              # Syncs core/ -> skills/, plugins/, and adapters/
  install.sh                            # One-command installer for Antigravity, Codex, Claude, etc.
examples/github-actions/ai-review.yml   # Drop-in CI workflow
tests/                                  # Built-in node:test suite
```

## Development and Testing

Edit canonical rubrics/scripts under `core/`, then sync and test:

```bash
npm run sync            # Regenerate self-contained skills/, plugins/, & adapters/ from core/
npm run sync:check      # Verify no drift between core/ and synced artifacts
npm test                # Run full automated test suite
agy plugin validate --strict plugins/ai-review  # Validate Antigravity plugin bundle
```
