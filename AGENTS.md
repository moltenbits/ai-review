# Repository Guidelines (`AGENTS.md`)

This repository provides model-agnostic multi-agent code review **Agent Skills** (`skills/`) and a zero-dependency **headless CLI / CI runner** (`bin/ai-review.mjs`, `src/`).

## Source of Truth & Sync Workflow

- Edit reviewer rubrics, shared scoring rules, JSON schemas, API docs, and helper shell scripts under **`core/`** — **never** hand-edit synced copies inside `skills/*/references/`, `skills/*/scripts/`, `skills/*/assets/`, `plugins/ai-review/skills/`, or `adapters/codex/agents/`.
- Edit skill workflows directly in `skills/github-pr-review/SKILL.md` and `skills/local-review/SKILL.md`.
- After editing anything under `core/` or `skills/*/SKILL.md`, run:

```bash
npm run sync
```

## Verification Before Committing

Run all checks before committing or releasing:

```bash
npm run sync:check
npm test
# Optional when Antigravity CLI is installed:
agy plugin validate --strict plugins/ai-review
```

## Key Invariants

- **Pending reviews by default**: Interactive skills and local CLI runs must never include `"event"` in PR review JSON payloads (always create private `PENDING` draft reviews). Immediate publishing (`--publish` / `--event`) is strictly opt-in for CI bots.
- **`line`/`side` only**: Never emit or validate GitHub's deprecated `position` field. Always validate inline comments against parsed unified diff hunks.
- **Zero external runtime dependencies**: Keep `src/` and `bin/ai-review.mjs` pure Node.js (`>=20`) ESM so CI workflows run without `npm install`.
- **Harness-neutral core**: Never pin vendor-specific model names or tool names inside `core/` or `skills/*/SKILL.md`.

## Changelog & Versioning

- Document all notable changes in `CHANGELOG.md` under `[Unreleased]` using Keep a Changelog categories (`Added`, `Changed`, `Deprecated`, `Removed`, `Fixed`, `Security`).
- Follow Semantic Versioning (`MAJOR.MINOR.PATCH`).
- When releasing, keep `package.json`, `plugins/ai-review/plugin.json`, `skills/*/SKILL.md` (`metadata.version`), and `CHANGELOG.md` versions aligned and create an annotated git tag (`git tag -a vX.Y.Z -m "Release vX.Y.Z"`).
