import fs from 'node:fs';
import path from 'node:path';

function cleanDiffPath(raw) {
  if (!raw) return '';
  let p = raw.split('\t')[0].trim();
  if (p === '/dev/null') return '';
  if (p.startsWith('"') && p.endsWith('"')) {
    try {
      p = JSON.parse(p);
    } catch {
      p = p.slice(1, -1);
    }
  }
  if (p.startsWith('a/') || p.startsWith('b/')) {
    p = p.slice(2);
  }
  return p;
}

/**
 * Parse a unified git diff into per-file line-to-hunk lookup maps for both
 * RIGHT (new file: additions + context) and LEFT (old file: deletions + context),
 * plus strictly changed lines (`+` on RIGHT, `-` on LEFT) for scope filtering.
 */
export function parseUnifiedDiff(diffText) {
  const files = new Map();
  const lines = String(diffText ?? '').split(/\r?\n/);

  let current = null;
  let hunkId = 0;
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;

  const ensureFile = (filePath) => {
    if (!filePath) return null;
    if (!files.has(filePath)) {
      files.set(filePath, {
        path: filePath,
        oldPath: '',
        newPath: '',
        isBinary: false,
        rightLineToHunk: new Map(),
        leftLineToHunk: new Map(),
        changedRightLines: new Set(),
        changedLeftLines: new Set(),
        hunks: [],
      });
    }
    return files.get(filePath);
  };

  let pendingOldPath = '';

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (line.startsWith('diff --git ')) {
      current = null;
      pendingOldPath = '';
      hunkId = 0;
      inHunk = false;
      continue;
    }

    if (line.startsWith('--- ')) {
      pendingOldPath = cleanDiffPath(line.slice(4));
      continue;
    }

    if (line.startsWith('+++ ')) {
      const newPath = cleanDiffPath(line.slice(4));
      const targetPath = newPath || pendingOldPath;
      current = ensureFile(targetPath);
      if (current) {
        current.oldPath = pendingOldPath;
        current.newPath = newPath;
      }
      continue;
    }

    if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      if (current) current.isBinary = true;
      inHunk = false;
      continue;
    }

    if (line.startsWith('@@ ')) {
      if (!current) continue;
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!match) continue;
      hunkId += 1;
      oldLine = Number.parseInt(match[1], 10);
      newLine = Number.parseInt(match[3], 10);
      const oldCount = match[2] !== undefined ? Number.parseInt(match[2], 10) : 1;
      const newCount = match[4] !== undefined ? Number.parseInt(match[4], 10) : 1;
      current.hunks.push({
        id: hunkId,
        oldStart: oldLine,
        oldCount,
        newStart: newLine,
        newCount,
      });
      inHunk = true;
      continue;
    }

    if (!inHunk || !current) continue;

    if (line.startsWith('\\ No newline at end of file')) {
      continue;
    }

    if (line.startsWith('+')) {
      current.rightLineToHunk.set(newLine, hunkId);
      current.changedRightLines.add(newLine);
      newLine += 1;
    } else if (line.startsWith('-')) {
      current.leftLineToHunk.set(oldLine, hunkId);
      current.changedLeftLines.add(oldLine);
      oldLine += 1;
    } else if (line.startsWith(' ') || line === '') {
      // Avoid counting a synthetic trailing empty string at EOF
      if (line === '' && i === lines.length - 1) continue;
      current.rightLineToHunk.set(newLine, hunkId);
      current.leftLineToHunk.set(oldLine, hunkId);
      oldLine += 1;
      newLine += 1;
    }
  }

  return { files };
}

/**
 * Return true if the finding's line (or multi-line range) touches at least one
 * actually added (`+`) or deleted (`-`) line rather than only untouched context.
 */
export function isOnChangedLine(parsedDiff, target) {
  const filePath = typeof target?.path === 'string' ? target.path.replace(/^\.\//, '') : '';
  const fileEntry = parsedDiff?.files?.get(filePath);
  if (!fileEntry || fileEntry.isBinary) return false;

  const side = target?.side === 'LEFT' ? 'LEFT' : 'RIGHT';
  const changedSet = side === 'LEFT' ? fileEntry.changedLeftLines : fileEntry.changedRightLines;
  const line = target?.line;
  if (!Number.isInteger(line) || line < 1) return false;

  const startLine =
    Number.isInteger(target?.start_line) && target.start_line >= 1 && target.start_line < line
      ? target.start_line
      : line;

  for (let ln = startLine; ln <= line; ln += 1) {
    if (changedSet.has(ln)) return true;
  }
  return false;
}

/**
 * Validate a single GitHub PR review comment's location against parsed diff hunks.
 */
export function validateCommentLocation(parsedDiff, comment) {
  const filePath = typeof comment?.path === 'string' ? comment.path.replace(/^\.\//, '') : '';
  if (!filePath) {
    return { valid: false, reason: 'missing non-empty path' };
  }

  const fileEntry = parsedDiff.files.get(filePath);
  if (!fileEntry) {
    return { valid: false, reason: `file '${filePath}' is not in the PR diff` };
  }

  if (fileEntry.isBinary) {
    return { valid: false, reason: `file '${filePath}' is binary` };
  }

  const side = comment.side ?? 'RIGHT';
  if (side !== 'RIGHT' && side !== 'LEFT') {
    return { valid: false, reason: `invalid side '${side}' (must be RIGHT or LEFT)` };
  }

  const line = comment.line;
  if (!Number.isInteger(line) || line < 1) {
    return { valid: false, reason: `invalid line '${line}' (must be a positive integer)` };
  }

  const endMap = side === 'LEFT' ? fileEntry.leftLineToHunk : fileEntry.rightLineToHunk;
  const endHunk = endMap.get(line);
  if (!endHunk) {
    const validLines = [...endMap.keys()];
    const hint =
      validLines.length > 0
        ? ` (diff ${side} lines span ${Math.min(...validLines)}..${Math.max(...validLines)})`
        : ` (no ${side} lines in diff)`;
    return {
      valid: false,
      reason: `${filePath}:${line} (${side}) is outside diff hunks${hint}`,
    };
  }

  if (comment.start_line !== undefined && comment.start_line !== null && comment.start_line !== 0) {
    const startLine = comment.start_line;
    const startSide = comment.start_side ?? side;
    if (!Number.isInteger(startLine) || startLine < 1) {
      return { valid: false, reason: `invalid start_line '${startLine}'` };
    }
    if (startLine >= line) {
      return {
        valid: false,
        reason: `start_line (${startLine}) must be less than line (${line})`,
      };
    }
    if (startSide !== 'RIGHT' && startSide !== 'LEFT') {
      return { valid: false, reason: `invalid start_side '${startSide}'` };
    }
    const startMap = startSide === 'LEFT' ? fileEntry.leftLineToHunk : fileEntry.rightLineToHunk;
    const startHunk = startMap.get(startLine);
    if (!startHunk) {
      return {
        valid: false,
        reason: `start_line ${filePath}:${startLine} (${startSide}) is outside diff hunks`,
      };
    }
    if (startHunk !== endHunk) {
      return {
        valid: false,
        reason: `multi-line range ${filePath}:${startLine}-${line} spans different diff hunks`,
      };
    }
  }

  return { valid: true };
}

/**
 * Validate a complete GitHub PR review JSON payload against a unified diff.
 */
export function validateReviewPayload(payload, diffText) {
  const errors = [];
  const warnings = [];

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, errors: ['Payload must be a JSON object'], warnings };
  }

  if (typeof payload.commit_id !== 'string' || payload.commit_id.trim() === '') {
    errors.push("Missing or empty 'commit_id' string");
  }

  if (!Array.isArray(payload.comments)) {
    errors.push("Missing or invalid 'comments' array");
    return { valid: false, errors, warnings };
  }

  if (payload.event !== undefined && payload.event !== null) {
    warnings.push(
      `Payload contains 'event' (${payload.event}); omit 'event' for private PENDING draft reviews.`,
    );
  }

  const parsedDiff = parseUnifiedDiff(diffText);

  payload.comments.forEach((comment, idx) => {
    if (!comment || typeof comment !== 'object') {
      errors.push(`comment[${idx}]: must be an object`);
      return;
    }
    if (Object.prototype.hasOwnProperty.call(comment, 'position')) {
      errors.push(
        `comment[${idx}]: deprecated 'position' field is not allowed; use 'line' and 'side'`,
      );
      return;
    }
    if (typeof comment.body !== 'string' || comment.body.trim() === '') {
      errors.push(`comment[${idx}]: missing non-empty 'body'`);
    }
    const loc = validateCommentLocation(parsedDiff, comment);
    if (!loc.valid) {
      errors.push(`comment[${idx}]: ${loc.reason}`);
    }
  });

  return { valid: errors.length === 0, errors, warnings };
}

function isLikelyBinary(buf) {
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function formatNumberedSource(text) {
  const lines = text.split(/\r?\n/);
  return lines.map((line, idx) => `${idx + 1}: ${line}`).join('\n');
}

/**
 * Safely collect source file excerpts from cwd for reviewer context, enforcing
 * path-traversal checks and byte budgets.
 */
export function buildContextBundle({
  mode = 'diff',
  diffText = '',
  files = [],
  intent = null,
  cwd = process.cwd(),
  maxFileBytes = 64 * 1024,
  maxTotalBytes = 320 * 1024,
} = {}) {
  const rootResolved = path.resolve(cwd);
  const includedFiles = [];
  const skippedFiles = [];
  let totalBytes = 0;

  for (const rel of files) {
    const normalized = String(rel).replace(/^\.\//, '');
    const abs = path.resolve(rootResolved, normalized);
    // Guard against path traversal outside workspace root
    if (abs !== rootResolved && !abs.startsWith(`${rootResolved}${path.sep}`)) {
      skippedFiles.push({ path: normalized, reason: 'outside workspace root' });
      continue;
    }
    if (!fs.existsSync(abs)) {
      skippedFiles.push({ path: normalized, reason: 'deleted or not present locally' });
      continue;
    }
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      skippedFiles.push({ path: normalized, reason: 'unreadable' });
      continue;
    }
    if (!stat.isFile()) continue;
    if (stat.size > maxFileBytes) {
      skippedFiles.push({
        path: normalized,
        reason: `exceeds ${Math.round(maxFileBytes / 1024)}KB single-file limit`,
      });
      continue;
    }
    if (totalBytes + stat.size > maxTotalBytes) {
      skippedFiles.push({ path: normalized, reason: 'context byte budget reached' });
      continue;
    }

    const buf = fs.readFileSync(abs);
    if (isLikelyBinary(buf)) {
      skippedFiles.push({ path: normalized, reason: 'binary file' });
      continue;
    }

    totalBytes += stat.size;
    includedFiles.push({
      path: normalized,
      numberedContent: formatNumberedSource(buf.toString('utf8')),
    });
  }

  const sections = [];
  sections.push(
    mode === 'full'
      ? '# Review Mode: Codebase Audit (--all) — Full Target Files Are In Scope'
      : '# Review Mode: Change-Focused (Diff Review) — Only Review Changes Introduced or Broken by This Diff',
  );

  if (intent && (intent.title || intent.body || (Array.isArray(intent.commits) && intent.commits.length > 0))) {
    sections.push('', '## Stated Intent / Work at Hand');
    if (intent.title) {
      sections.push(`**Title:** ${String(intent.title).trim()}`);
    }
    if (intent.body && String(intent.body).trim()) {
      const trimmedBody = String(intent.body).trim();
      const bounded = trimmedBody.length > 4000 ? `${trimmedBody.slice(0, 4000)}\n...[truncated]` : trimmedBody;
      sections.push('', bounded);
    }
    if (Array.isArray(intent.commits) && intent.commits.length > 0) {
      sections.push('', '**Branch commits:**');
      for (const commit of intent.commits.slice(0, 20)) {
        sections.push(`- ${commit}`);
      }
    }
  }

  sections.push('');
  sections.push(`## Target Files (${files.length})`);
  for (const f of files) {
    sections.push(`- ${f}`);
  }

  if (mode !== 'full' && diffText.trim()) {
    sections.push('');
    sections.push('## Unified Diff (PRIMARY REVIEW TARGET — `+` / `-` lines)');
    sections.push('```diff');
    sections.push(diffText.trimEnd());
    sections.push('```');
  }

  if (includedFiles.length > 0) {
    sections.push('');
    sections.push(
      mode === 'full'
        ? '## Source Files (AUDIT TARGETS — 1-based line numbers)'
        : '## Source Files (READ-ONLY CONTEXT — verify guards/types here; DO NOT flag pre-existing issues on unchanged lines)',
    );
    for (const f of includedFiles) {
      sections.push('');
      sections.push(`### File: ${f.path}`);
      sections.push('```text');
      sections.push(f.numberedContent);
      sections.push('```');
    }
  }

  if (skippedFiles.length > 0) {
    sections.push('');
    sections.push('## Skipped Source Excerpts');
    for (const s of skippedFiles) {
      sections.push(`- ${s.path}: ${s.reason}`);
    }
  }

  return {
    text: sections.join('\n'),
    includedCount: includedFiles.length,
    skippedCount: skippedFiles.length,
  };
}
