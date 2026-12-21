import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildContextBundle,
  isOnChangedLine,
  parseUnifiedDiff,
  validateCommentLocation,
  validateReviewPayload,
} from '../src/diff.mjs';

const SAMPLE_DIFF = `diff --git a/src/auth.ts b/src/auth.ts
index 1111111..2222222 100644
--- a/src/auth.ts
+++ b/src/auth.ts
@@ -10,4 +10,6 @@ export function login(user: string) {
   const normalized = user.trim();
-  const query = "SELECT * FROM users WHERE name = '" + normalized + "'";
+  const query = \`SELECT * FROM users WHERE name = '\${normalized}'\`;
+  console.log("login", normalized);
   return db.raw(query);
 }
@@ -40,2 +42,3 @@ export function logout() {
   clearSession();
+  return true;
 }
diff --git a/src/new-file.ts b/src/new-file.ts
new file mode 100644
--- /dev/null
+++ b/src/new-file.ts
@@ -0,0 +1,2 @@
+export const VERSION = 1;
+export const FLAG = true;
\\ No newline at end of file
`;

test('parseUnifiedDiff tracks RIGHT and LEFT lines per hunk accurately', () => {
  const parsed = parseUnifiedDiff(SAMPLE_DIFF);
  assert.equal(parsed.files.size, 2);

  const auth = parsed.files.get('src/auth.ts');
  assert.ok(auth);
  assert.equal(auth.hunks.length, 2);
  // Hunk 1: RIGHT lines 10, 11, 12, 13, 14; LEFT lines 10, 11 (deleted), 12, 13
  assert.equal(auth.rightLineToHunk.get(10), 1);
  assert.equal(auth.rightLineToHunk.get(11), 1);
  assert.equal(auth.rightLineToHunk.get(12), 1);
  assert.equal(auth.rightLineToHunk.get(14), 1);
  assert.equal(auth.leftLineToHunk.get(11), 1);
  // Outside hunks
  assert.equal(auth.rightLineToHunk.get(25), undefined);
  // Hunk 2: RIGHT lines 42, 43, 44
  assert.equal(auth.rightLineToHunk.get(43), 2);

  const newFile = parsed.files.get('src/new-file.ts');
  assert.ok(newFile);
  assert.equal(newFile.rightLineToHunk.get(1), 1);
  assert.equal(newFile.rightLineToHunk.get(2), 1);
  assert.equal(newFile.leftLineToHunk.size, 0);

  // Changed lines vs untouched context lines
  assert.equal(isOnChangedLine(parsed, { path: 'src/auth.ts', line: 10, side: 'RIGHT' }), false); // context line
  assert.equal(isOnChangedLine(parsed, { path: 'src/auth.ts', line: 11, side: 'RIGHT' }), true); // + added line
  assert.equal(isOnChangedLine(parsed, { path: 'src/auth.ts', line: 11, side: 'LEFT' }), true); // - deleted line
  assert.equal(
    isOnChangedLine(parsed, { path: 'src/auth.ts', start_line: 10, line: 11, side: 'RIGHT' }),
    true,
  ); // range spans a changed line
  assert.equal(isOnChangedLine(parsed, { path: 'src/auth.ts', line: 13, side: 'RIGHT' }), false); // context line
});

test('validateCommentLocation accepts valid RIGHT, LEFT, and same-hunk multi-line ranges', () => {
  const parsed = parseUnifiedDiff(SAMPLE_DIFF);

  assert.equal(
    validateCommentLocation(parsed, { path: 'src/auth.ts', line: 11, side: 'RIGHT' }).valid,
    true,
  );
  assert.equal(
    validateCommentLocation(parsed, { path: 'src/auth.ts', line: 11, side: 'LEFT' }).valid,
    true,
  );
  assert.equal(
    validateCommentLocation(parsed, {
      path: 'src/auth.ts',
      start_line: 11,
      line: 13,
      side: 'RIGHT',
    }).valid,
    true,
  );
});

test('validateCommentLocation rejects out-of-hunk, cross-hunk, missing file, and bad start_line', () => {
  const parsed = parseUnifiedDiff(SAMPLE_DIFF);

  const outOfHunk = validateCommentLocation(parsed, {
    path: 'src/auth.ts',
    line: 25,
    side: 'RIGHT',
  });
  assert.equal(outOfHunk.valid, false);
  assert.match(outOfHunk.reason, /outside diff hunks/);

  const crossHunk = validateCommentLocation(parsed, {
    path: 'src/auth.ts',
    start_line: 12,
    line: 43,
    side: 'RIGHT',
  });
  assert.equal(crossHunk.valid, false);
  assert.match(crossHunk.reason, /different diff hunks/);

  const badStart = validateCommentLocation(parsed, {
    path: 'src/auth.ts',
    start_line: 13,
    line: 12,
    side: 'RIGHT',
  });
  assert.equal(badStart.valid, false);

  const missingFile = validateCommentLocation(parsed, {
    path: 'src/unknown.ts',
    line: 1,
    side: 'RIGHT',
  });
  assert.equal(missingFile.valid, false);
});

test('validateReviewPayload rejects deprecated position and warns on event', () => {
  const bad = validateReviewPayload(
    {
      commit_id: 'abc123',
      comments: [{ path: 'src/auth.ts', position: 3, body: 'Old format' }],
    },
    SAMPLE_DIFF,
  );
  assert.equal(bad.valid, false);
  assert.match(bad.errors[0], /position/);

  const okWithEvent = validateReviewPayload(
    {
      commit_id: 'abc123',
      event: 'COMMENT',
      comments: [{ path: 'src/auth.ts', line: 11, side: 'RIGHT', body: 'SQL injection' }],
    },
    SAMPLE_DIFF,
  );
  assert.equal(okWithEvent.valid, true);
  assert.equal(okWithEvent.warnings.length, 1);
});

test('buildContextBundle blocks path traversal and skips binary files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-review-ctx-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'ok.ts'), 'const x = 1;\nconst y = 2;\n');
    fs.writeFileSync(path.join(tmpDir, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02, 0x03]));

    const bundle = buildContextBundle({
      cwd: tmpDir,
      files: ['ok.ts', 'bin.dat', '../outside.txt'],
      diffText: '',
      mode: 'full',
    });

    assert.equal(bundle.includedCount, 1);
    assert.equal(bundle.skippedCount, 2);
    assert.match(bundle.text, /1: const x = 1;/);
    assert.match(bundle.text, /outside workspace root/);
    assert.match(bundle.text, /binary file/);
    const diffBundle = buildContextBundle({
      cwd: tmpDir,
      files: ['ok.ts'],
      diffText: SAMPLE_DIFF,
      intent: { title: 'Fix auth SQL query', body: 'Switch to parameterized queries.' },
      mode: 'diff',
    });
    assert.match(diffBundle.text, /Stated Intent/);
    assert.match(diffBundle.text, /Fix auth SQL query/);
    assert.match(diffBundle.text, /READ-ONLY CONTEXT/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
