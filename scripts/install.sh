#!/usr/bin/env bash
# Install (or uninstall) portable ai-review skills and optional Codex subagents.
#
# Usage:
#   ./scripts/install.sh [options]
#
# Options:
#   --target <names>      Comma-separated target(s):
#                         agents | antigravity | gemini-cli | codex | claude |
#                         cursor | copilot | windsurf | opencode | all
#                         (default: agents)
#   --scope <scope>       global | project (default: global)
#   --dir <path>          Project root when --scope project (default: current directory)
#   --mode <mode>         symlink | copy (default: symlink)
#   --with-codex-agents   Also install generated read-only .toml subagents for Codex
#   --uninstall           Remove installed skills (and Codex agents if --with-codex-agents)
#   --home <path>         Override $HOME for global installs (useful for testing)
#   -h, --help            Show this help

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

TARGET="agents"
SCOPE="global"
PROJECT_DIR="$(pwd)"
MODE="symlink"
WITH_CODEX_AGENTS=0
UNINSTALL=0
USER_HOME="$HOME"

SKILLS=("github-pr-review" "local-review")

usage() {
  cat <<EOF
Usage: $0 [options]

Options:
  --target <names>      Comma-separated target(s) (default: agents):
                          agents      Shared .agents/skills (~/.agents/skills)
                          antigravity Google Antigravity (~/.gemini/config/skills | .agents/skills)
                          gemini-cli  Google Gemini CLI (~/.gemini/skills | .gemini/skills)
                          codex       OpenAI Codex (~/.agents/skills | .agents/skills)
                          claude      Claude Code (~/.claude/skills | .claude/skills)
                          cursor      Cursor (~/.cursor/skills | .cursor/skills)
                          copilot     GitHub Copilot (~/.copilot/skills | .github/skills)
                          windsurf    Windsurf (~/.codeium/windsurf/skills | .windsurf/skills)
                          opencode    OpenCode (~/.config/opencode/skills | .opencode/skills)
                          all         agents + antigravity + claude
  --scope <scope>       global | project (default: global)
  --dir <path>          Target project directory for --scope project (default: pwd)
  --mode <mode>         symlink | copy (default: symlink)
  --with-codex-agents   Also install read-only Codex subagent .toml files
  --uninstall           Remove installed skills from the target location(s)
  --home <path>         Override home directory for global installs
  -h, --help            Show this help

Examples:
  # Install globally for Antigravity, Codex, and Claude Code
  $0 --target all --with-codex-agents

  # Install globally for specific tools (comma-separated)
  $0 --target antigravity,codex,cursor,copilot --with-codex-agents

  # Install into a project's shared .agents/skills/ directory
  $0 --target agents --scope project --dir /path/to/repo --mode copy
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --target)
      [ $# -ge 2 ] || { echo "Error: --target requires a value" >&2; exit 1; }
      TARGET="$2"
      shift 2
      ;;
    --scope)
      [ $# -ge 2 ] || { echo "Error: --scope requires global or project" >&2; exit 1; }
      SCOPE="$2"
      shift 2
      ;;
    --dir)
      [ $# -ge 2 ] || { echo "Error: --dir requires a path" >&2; exit 1; }
      PROJECT_DIR="$2"
      shift 2
      ;;
    --mode)
      [ $# -ge 2 ] || { echo "Error: --mode requires symlink or copy" >&2; exit 1; }
      MODE="$2"
      shift 2
      ;;
    --with-codex-agents)
      WITH_CODEX_AGENTS=1
      shift
      ;;
    --uninstall)
      UNINSTALL=1
      shift
      ;;
    --home)
      [ $# -ge 2 ] || { echo "Error: --home requires a path" >&2; exit 1; }
      USER_HOME="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: Unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

case "$SCOPE" in
  global|project) ;;
  *) echo "Error: --scope must be 'global' or 'project' (got '$SCOPE')" >&2; exit 1 ;;
esac

case "$MODE" in
  symlink|copy) ;;
  *) echo "Error: --mode must be 'symlink' or 'copy' (got '$MODE')" >&2; exit 1 ;;
esac

SKILL_DESTS=()
if [ "$SCOPE" = "global" ]; then
  CODEX_AGENT_DEST="$USER_HOME/.codex/agents"
else
  CODEX_AGENT_DEST="$PROJECT_DIR/.codex/agents"
fi

add_dest_unique() {
  local dir="$1"
  for existing in "${SKILL_DESTS[@]+"${SKILL_DESTS[@]}"}"; do
    if [ "$existing" = "$dir" ]; then
      return 0
    fi
  done
  SKILL_DESTS+=("$dir")
}

resolve_single_target() {
  local t="$1"
  if [ "$SCOPE" = "global" ]; then
    case "$t" in
      antigravity) add_dest_unique "$USER_HOME/.gemini/config/skills" ;;
      gemini-cli)  add_dest_unique "$USER_HOME/.gemini/skills" ;;
      codex|agents) add_dest_unique "$USER_HOME/.agents/skills" ;;
      claude)      add_dest_unique "$USER_HOME/.claude/skills" ;;
      cursor)      add_dest_unique "$USER_HOME/.cursor/skills" ;;
      copilot)     add_dest_unique "$USER_HOME/.copilot/skills" ;;
      windsurf)    add_dest_unique "$USER_HOME/.codeium/windsurf/skills" ;;
      opencode)    add_dest_unique "$USER_HOME/.config/opencode/skills" ;;
      all)
        add_dest_unique "$USER_HOME/.agents/skills"
        add_dest_unique "$USER_HOME/.gemini/config/skills"
        add_dest_unique "$USER_HOME/.claude/skills"
        ;;
      *)
        echo "Error: Unknown target '$t' (expected agents, antigravity, gemini-cli, codex, claude, cursor, copilot, windsurf, opencode, or all)" >&2
        exit 1
        ;;
    esac
  else
    case "$t" in
      antigravity|codex|agents) add_dest_unique "$PROJECT_DIR/.agents/skills" ;;
      gemini-cli)  add_dest_unique "$PROJECT_DIR/.gemini/skills" ;;
      claude)      add_dest_unique "$PROJECT_DIR/.claude/skills" ;;
      cursor)      add_dest_unique "$PROJECT_DIR/.cursor/skills" ;;
      copilot)     add_dest_unique "$PROJECT_DIR/.github/skills" ;;
      windsurf)    add_dest_unique "$PROJECT_DIR/.windsurf/skills" ;;
      opencode)    add_dest_unique "$PROJECT_DIR/.opencode/skills" ;;
      all)
        add_dest_unique "$PROJECT_DIR/.agents/skills"
        add_dest_unique "$PROJECT_DIR/.claude/skills"
        ;;
      *)
        echo "Error: Unknown target '$t' (expected agents, antigravity, gemini-cli, codex, claude, cursor, copilot, windsurf, opencode, or all)" >&2
        exit 1
        ;;
    esac
  fi
}

IFS=',' read -ra TARGET_LIST <<< "$TARGET"
for item in "${TARGET_LIST[@]}"; do
  trimmed="${item#"${item%%[![:space:]]*}"}"
  trimmed="${trimmed%"${trimmed##*[![:space:]]}"}"
  [ -n "$trimmed" ] && resolve_single_target "$trimmed"
done

install_entry() {
  local src="$1"
  local dest="$2"
  mkdir -p "$(dirname "$dest")"
  rm -rf "$dest"
  if [ "$MODE" = "symlink" ]; then
    ln -s "$src" "$dest"
    echo "  linked  $dest -> $src"
  else
    cp -R "$src" "$dest"
    echo "  copied  $dest"
  fi
}

remove_entry() {
  local dest="$1"
  if [ -e "$dest" ] || [ -L "$dest" ]; then
    rm -rf "$dest"
    echo "  removed $dest"
  else
    echo "  absent  $dest"
  fi
}

for dest_root in "${SKILL_DESTS[@]}"; do
  echo "Skills directory: $dest_root"
  for skill in "${SKILLS[@]}"; do
    src="$REPO_ROOT/skills/$skill"
    dest="$dest_root/$skill"
    if [ "$UNINSTALL" -eq 1 ]; then
      remove_entry "$dest"
    else
      if [ ! -d "$src" ]; then
        echo "Error: Skill source not found: $src" >&2
        exit 1
      fi
      install_entry "$src" "$dest"
    fi
  done
done

if [ "$WITH_CODEX_AGENTS" -eq 1 ]; then
  echo "Codex agents directory: $CODEX_AGENT_DEST"
  for toml in "$REPO_ROOT"/adapters/codex/agents/*.toml; do
    [ -e "$toml" ] || continue
    base="$(basename "$toml")"
    dest="$CODEX_AGENT_DEST/$base"
    if [ "$UNINSTALL" -eq 1 ]; then
      remove_entry "$dest"
    else
      install_entry "$toml" "$dest"
    fi
  done
fi

echo ""
if [ "$UNINSTALL" -eq 1 ]; then
  echo "Uninstall complete."
else
  echo "Install complete."
fi
