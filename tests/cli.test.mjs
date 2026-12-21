import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ROOT_DIR } from '../src/constants.mjs';
import { execCommand } from '../src/providers/utils.mjs';

const CLI = path.join(ROOT_DIR, 'bin/ai-review.mjs');

const SAMPLE_DIFF = `diff --git a/app.js b/app.js
--- a/app.js
+++ b/app.js
@@ -1,2 +1,4 @@
 export function queryUser(id) {
-  return null;
+  const q = "SELECT * FROM users WHERE id = " + id;
+  return db.exec(q);
 }
`;

function startMockAiServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const payload = JSON.parse(raw);

        // Identify reviewer from system instructions
        const sysText =
          payload.systemInstruction?.parts?.[0]?.text ||
          payload.instructions ||
          payload.messages?.[0]?.content ||
          '';
        const match = /set "reviewer" to "([a-z-]+)"/.exec(sysText);
        const reviewer = match ? match[1] : 'security';

        const findings =
          reviewer === 'security'
            ? [
                {
                  severity: 'P0',
                  confidence: 96,
                  change_relation: 'introduced_in_diff',
                  category: 'SQL Injection',
                  path: 'app.js',
                  line: 2,
                  start_line: 0,
                  side: 'RIGHT',
                  title: 'SQL injection via concatenation',
                  description: 'Untrusted id concatenated into SQL string.',
                  suggestion: '  const q = "SELECT * FROM users WHERE id = $1";',
                },
                {
                  severity: 'P3',
                  confidence: 85,
                  change_relation: 'pre_existing',
                  category: 'Naming',
                  path: 'app.js',
                  line: 1,
                  start_line: 0,
                  side: 'RIGHT',
                  title: 'Pre-existing nitpick on untouched function name',
                  description: 'Should be filtered out in PR mode and kept in --all audit mode.',
                  suggestion: '',
                },
              ]
            : [];

        const modelOutput = JSON.stringify({
          reviewer,
          summary: `${reviewer} checked`,
          findings,
        });

        res.writeHead(200, { 'content-type': 'application/json' });
        if (req.url.includes(':generateContent')) {
          res.end(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: modelOutput }] } }],
            }),
          );
        } else if (req.url.endsWith('/responses')) {
          res.end(JSON.stringify({ output_text: modelOutput }));
        } else {
          res.end(JSON.stringify({ choices: [{ message: { content: modelOutput } }] }));
        }
      });
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test('ai-review pr runs end-to-end against Gemini and OpenAI mock APIs, writes files, and enforces --fail-on', async () => {
  const server = await startMockAiServer();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-review-cli-'));

  try {
    const diffPath = path.join(tmpDir, 'pr.diff');
    const jsonOut = path.join(tmpDir, 'review.json');
    const mdOut = path.join(tmpDir, 'review.md');
    const stepSummary = path.join(tmpDir, 'summary.md');
    fs.writeFileSync(diffPath, SAMPLE_DIFF, 'utf8');

    // 1. Gemini provider (gemini-4-neon) with --fail-on P0 -> exit 2
    const geminiRun = await execCommand(
      process.execPath,
      [
        CLI,
        'pr',
        '42',
        '--diff',
        diffPath,
        '--commit',
        '1234567890abcdef',
        '--provider',
        'gemini',
        '--model',
        'gemini-4-neon',
        '--base-url',
        server.url,
        '--offline',
        '--json-out',
        jsonOut,
        '--md-out',
        mdOut,
        '--github-step-summary',
        '--fail-on',
        'P0',
        '--quiet',
      ],
      {
        cwd: tmpDir,
        env: {
          ...process.env,
          GEMINI_API_KEY: 'test-gemini-key',
          GITHUB_STEP_SUMMARY: stepSummary,
        },
      },
    );

    assert.equal(geminiRun.code, 2, geminiRun.stderr);
    const writtenJson = JSON.parse(fs.readFileSync(jsonOut, 'utf8'));
    assert.equal(Object.prototype.hasOwnProperty.call(writtenJson, 'event'), false);
    assert.equal(writtenJson.commit_id, '1234567890abcdef');
    assert.equal(writtenJson.comments.length, 1);
    assert.equal(writtenJson.comments[0].line, 2);
    assert.equal(writtenJson.comments[0].side, 'RIGHT');

    const writtenMd = fs.readFileSync(mdOut, 'utf8');
    assert.match(writtenMd, /PR #42 Review/);
    assert.match(writtenMd, /gemini-4-neon/);
    assert.match(writtenMd, /SQL injection via concatenation/);
    assert.match(fs.readFileSync(stepSummary, 'utf8'), /PR #42 Review/);

    // 2. Validate generated JSON via `ai-review validate`
    const validateRun = await execCommand(process.execPath, [
      CLI,
      'validate',
      jsonOut,
      '--diff',
      diffPath,
    ]);
    assert.equal(validateRun.code, 0, validateRun.stderr);
    assert.match(validateRun.stdout, /Valid review payload/);

    // 3. OpenAI provider (gpt-6.3-astra) without --fail-on -> exit 0
    const openaiRun = await execCommand(
      process.execPath,
      [
        CLI,
        'pr',
        '43',
        '--diff',
        diffPath,
        '--provider',
        'openai',
        '--model',
        'gpt-6.3-astra',
        '--base-url',
        server.url,
        '--offline',
        '--json-out',
        path.join(tmpDir, 'openai.json'),
        '--md-out',
        path.join(tmpDir, 'openai.md'),
        '--quiet',
      ],
      {
        cwd: tmpDir,
        env: {
          ...process.env,
          OPENAI_API_KEY: 'test-openai-key',
        },
      },
    );
    assert.equal(openaiRun.code, 0, openaiRun.stderr);
    assert.match(fs.readFileSync(path.join(tmpDir, 'openai.md'), 'utf8'), /gpt-6\.3-astra/);

    // 4. Local review (`--all`) in an isolated temp git repo
    const repoDir = path.join(tmpDir, 'repo');
    fs.mkdirSync(repoDir, { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'app.js'), 'export function x() { return 1; }\n');
    await execCommand('git', ['init'], { cwd: repoDir });
    await execCommand('git', ['add', 'app.js'], { cwd: repoDir });

    const localMd = path.join(tmpDir, 'local-review.md');
    const localJson = path.join(tmpDir, 'local-review.json');
    const localRun = await execCommand(
      process.execPath,
      [
        CLI,
        'local',
        '--all',
        '--provider',
        'gemini',
        '--base-url',
        server.url,
        '--md-out',
        localMd,
        '--json-out',
        localJson,
        '--quiet',
      ],
      {
        cwd: repoDir,
        env: {
          ...process.env,
          GEMINI_API_KEY: 'test-gemini-key',
        },
      },
    );
    assert.equal(localRun.code, 0, localRun.stderr);
    assert.match(fs.readFileSync(localMd, 'utf8'), /# Local Review/);
    const localParsed = JSON.parse(fs.readFileSync(localJson, 'utf8'));
    assert.equal(localParsed.counts.P0, 1);
    assert.equal(localParsed.counts.P3, 1); // --all audit mode preserves pre_existing + P3 nitpicks!

    // 5. Providers list command
    const providersRun = await execCommand(process.execPath, [CLI, 'providers']);
    assert.equal(providersRun.code, 0);
    assert.match(providersRun.stdout, /gemini-4-neon/);
    assert.match(providersRun.stdout, /gpt-6\.3-astra/);
  } finally {
    await server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
