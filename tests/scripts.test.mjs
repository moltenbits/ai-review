import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ROOT_DIR } from '../src/constants.mjs';
import { execCommand } from '../src/providers/utils.mjs';
import { runSync } from '../scripts/sync.mjs';

const VALIDATE_SH = path.join(ROOT_DIR, 'core/scripts/validate-review.sh');
const POST_SH = path.join(ROOT_DIR, 'core/scripts/post-review.sh');
const INSTALL_SH = path.join(ROOT_DIR, 'scripts/install.sh');

const DIFF_TEXT = `diff --git a/src/service.ts b/src/service.ts
--- a/src/service.ts
+++ b/src/service.ts
@@ -5,3 +5,5 @@ export function fetchUser(id: string) {
   const trimmed = id.trim();
-  return db.raw("SELECT * FROM u WHERE id=" + trimmed);
+  const sql = "SELECT * FROM u WHERE id = $1";
+  return db.query(sql, [trimmed]);
+  // done
 }
`;

test('sync --check verifies all skill bundles, Antigravity plugin, and Codex TOML adapters match core/', () => {
  const { drifted, total } = runSync({ check: true });
  assert.equal(total, 39);
  assert.deepEqual(drifted, []);
  assert.ok(fs.existsSync(path.join(ROOT_DIR, 'plugins/ai-review/plugin.json')));
  assert.ok(fs.existsSync(path.join(ROOT_DIR, 'plugins/ai-review/skills/github-pr-review/SKILL.md')));
  assert.ok(fs.existsSync(path.join(ROOT_DIR, 'plugins/ai-review/skills/local-review/SKILL.md')));

  for (const agent of [
    'solid-reviewer',
    'security-reviewer',
    'performance-reviewer',
    'error-handling-reviewer',
    'boundary-reviewer',
  ]) {
    const toml = fs.readFileSync(
      path.join(ROOT_DIR, 'adapters/codex/agents', `${agent}.toml`),
      'utf8',
    );
    assert.match(toml, new RegExp(`name = "${agent}"`));
    assert.match(toml, /sandbox_mode = "read-only"/);
    assert.match(toml, /developer_instructions = """/);
  }
});

test('validate-review.sh validates line/side comments and rejects out-of-hunk or position payloads', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-review-sh-'));
  try {
    const diffPath = path.join(tmpDir, 'pr.diff');
    fs.writeFileSync(diffPath, DIFF_TEXT, 'utf8');

    const validJson = path.join(tmpDir, 'valid.json');
    fs.writeFileSync(
      validJson,
      JSON.stringify({
        commit_id: 'abc1234',
        body: 'Review summary',
        comments: [
          { path: 'src/service.ts', line: 6, side: 'RIGHT', body: 'Good parameterized query.' },
          { path: 'src/service.ts', line: 6, side: 'LEFT', body: 'Deleted unsafe line.' },
          {
            path: 'src/service.ts',
            start_line: 6,
            line: 7,
            side: 'RIGHT',
            body: 'Multi-line range inside hunk.',
          },
        ],
      }),
    );

    const ok = await execCommand(VALIDATE_SH, ['99', validJson, '--diff', diffPath]);
    assert.equal(ok.code, 0, ok.stderr);
    assert.match(ok.stdout, /Validation passed!/);

    const outOfHunkJson = path.join(tmpDir, 'out-of-hunk.json');
    fs.writeFileSync(
      outOfHunkJson,
      JSON.stringify({
        commit_id: 'abc1234',
        comments: [{ path: 'src/service.ts', line: 50, side: 'RIGHT', body: 'Way outside hunk.' }],
      }),
    );
    const badHunk = await execCommand(VALIDATE_SH, ['99', outOfHunkJson, '--diff', diffPath]);
    assert.equal(badHunk.code, 1);
    assert.match(badHunk.stderr, /not inside a diff hunk/);

    const deprecatedPosJson = path.join(tmpDir, 'position.json');
    fs.writeFileSync(
      deprecatedPosJson,
      JSON.stringify({
        commit_id: 'abc1234',
        comments: [{ path: 'src/service.ts', position: 2, body: 'Deprecated position field.' }],
      }),
    );
    const badPos = await execCommand(VALIDATE_SH, ['99', deprecatedPosJson, '--diff', diffPath]);
    assert.equal(badPos.code, 1);
    assert.match(badPos.stderr, /deprecated 'position'/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('post-review.sh --dry-run displays line/side accurately and notes event stripping', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-review-postsh-'));
  try {
    const diffPath = path.join(tmpDir, 'pr.diff');
    const jsonPath = path.join(tmpDir, 'review.json');
    fs.writeFileSync(diffPath, DIFF_TEXT, 'utf8');
    fs.writeFileSync(
      jsonPath,
      JSON.stringify({
        commit_id: 'abc1234',
        event: 'COMMENT',
        body: 'Summary',
        comments: [{ path: 'src/service.ts', line: 7, side: 'RIGHT', body: 'Check return value.' }],
      }),
    );

    const res = await execCommand(POST_SH, ['99', jsonPath, '--dry-run', '--diff', diffPath]);
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /src\/service\.ts:7 \(RIGHT\)/);
    assert.doesNotMatch(res.stdout, /src\/service\.ts:null/);
    assert.match(res.stdout, /'event' field in JSON will be stripped/);
    assert.match(res.stdout, /DRY RUN COMPLETE/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('install.sh installs and uninstalls skills and Codex agents into an isolated home directory', async () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-review-home-'));
  try {
    const install = await execCommand(INSTALL_SH, [
      '--target',
      'all',
      '--with-codex-agents',
      '--home',
      fakeHome,
    ]);
    assert.equal(install.code, 0, install.stderr);

    assert.ok(fs.existsSync(path.join(fakeHome, '.agents/skills/github-pr-review/SKILL.md')));
    assert.ok(fs.existsSync(path.join(fakeHome, '.agents/skills/local-review/SKILL.md')));
    assert.ok(fs.existsSync(path.join(fakeHome, '.gemini/config/skills/github-pr-review/SKILL.md')));
    assert.ok(fs.existsSync(path.join(fakeHome, '.claude/skills/github-pr-review/SKILL.md')));
    assert.ok(fs.existsSync(path.join(fakeHome, '.codex/agents/security-reviewer.toml')));

    const uninstall = await execCommand(INSTALL_SH, [
      '--target',
      'all',
      '--with-codex-agents',
      '--uninstall',
      '--home',
      fakeHome,
    ]);
    assert.equal(uninstall.code, 0, uninstall.stderr);
    assert.equal(fs.existsSync(path.join(fakeHome, '.agents/skills/github-pr-review')), false);
    assert.equal(fs.existsSync(path.join(fakeHome, '.codex/agents/security-reviewer.toml')), false);

    // Comma-separated editor/CLI targets (global + project scope)
    const multi = await execCommand(INSTALL_SH, [
      '--target',
      'gemini-cli,cursor,copilot,windsurf,opencode',
      '--home',
      fakeHome,
    ]);
    assert.equal(multi.code, 0, multi.stderr);
    assert.ok(fs.existsSync(path.join(fakeHome, '.gemini/skills/github-pr-review/SKILL.md')));
    assert.ok(fs.existsSync(path.join(fakeHome, '.cursor/skills/github-pr-review/SKILL.md')));
    assert.ok(fs.existsSync(path.join(fakeHome, '.copilot/skills/github-pr-review/SKILL.md')));
    assert.ok(
      fs.existsSync(path.join(fakeHome, '.codeium/windsurf/skills/github-pr-review/SKILL.md')),
    );
    assert.ok(
      fs.existsSync(path.join(fakeHome, '.config/opencode/skills/github-pr-review/SKILL.md')),
    );

    const fakeRepo = path.join(fakeHome, 'sample-repo');
    const proj = await execCommand(INSTALL_SH, [
      '--target',
      'copilot,cursor',
      '--scope',
      'project',
      '--dir',
      fakeRepo,
      '--mode',
      'copy',
    ]);
    assert.equal(proj.code, 0, proj.stderr);
    assert.ok(fs.existsSync(path.join(fakeRepo, '.github/skills/github-pr-review/SKILL.md')));
    assert.ok(fs.existsSync(path.join(fakeRepo, '.cursor/skills/local-review/SKILL.md')));
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});
