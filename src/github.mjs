import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execCommand } from './providers/utils.mjs';

export async function ensureGhAvailable(cwd = process.cwd()) {
  const res = await execCommand('gh', ['--version'], { cwd });
  if (res.code !== 0) {
    throw new Error(
      'GitHub CLI (gh) is required for PR reviews. Install from https://cli.github.com/ and run `gh auth login`.',
    );
  }
}

export async function resolvePrNumber(explicitPr, cwd = process.cwd()) {
  if (explicitPr) {
    const num = String(explicitPr).replace(/^#/, '').trim();
    if (!/^\d+$/.test(num)) {
      throw new Error(`Invalid PR number: '${explicitPr}'`);
    }
    return num;
  }

  // GitHub Actions pull_request event payload fallback
  if (process.env.GITHUB_EVENT_PATH && fs.existsSync(process.env.GITHUB_EVENT_PATH)) {
    try {
      const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
      const num = event?.pull_request?.number ?? event?.number;
      if (num && /^\d+$/.test(String(num))) {
        return String(num);
      }
    } catch {
      // Fall through to gh CLI
    }
  }

  const res = await execCommand('gh', ['pr', 'view', '--json', 'number', '--jq', '.number'], {
    cwd,
  });
  if (res.code !== 0 || !/^\d+$/.test(res.stdout.trim())) {
    throw new Error(
      'Could not resolve a PR for the current branch. Pass a PR number explicitly: `ai-review pr <PR_NUMBER>`.',
    );
  }
  return res.stdout.trim();
}

export async function getPrDetails(prNumber, cwd = process.cwd()) {
  const [metaRes, diffRes, filesRes] = await Promise.all([
    execCommand('gh', ['pr', 'view', String(prNumber), '--json', 'title,body,headRefOid'], {
      cwd,
    }),
    execCommand('gh', ['pr', 'diff', String(prNumber)], { cwd }),
    execCommand('gh', ['pr', 'diff', String(prNumber), '--name-only'], { cwd }),
  ]);

  if (metaRes.code !== 0 || !metaRes.stdout.trim()) {
    throw new Error(`Failed to fetch PR #${prNumber} metadata: ${metaRes.stderr.trim()}`);
  }
  if (diffRes.code !== 0) {
    throw new Error(`Failed to fetch PR #${prNumber} diff: ${diffRes.stderr.trim()}`);
  }

  let meta;
  try {
    meta = JSON.parse(metaRes.stdout);
  } catch (err) {
    throw new Error(`Failed to parse PR #${prNumber} metadata JSON`, { cause: err });
  }

  if (!meta?.headRefOid) {
    throw new Error(`PR #${prNumber} metadata missing headRefOid`);
  }

  const files = filesRes.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    commitId: String(meta.headRefOid).trim(),
    title: typeof meta.title === 'string' ? meta.title.trim() : '',
    body: typeof meta.body === 'string' ? meta.body.trim() : '',
    diffText: diffRes.stdout,
    files,
  };
}

/**
 * Post a GitHub PR review JSON payload via `gh api --input`.
 * Always strips `event` unless `publishEvent` is explicitly provided.
 */
export async function postPrReview({
  prNumber,
  payload,
  publishEvent = null,
  cwd = process.cwd(),
}) {
  const outgoing = { ...payload };
  delete outgoing.event;

  if (publishEvent) {
    const upper = String(publishEvent).toUpperCase().trim();
    if (!['COMMENT', 'APPROVE', 'REQUEST_CHANGES'].includes(upper)) {
      throw new Error(
        `Invalid publish event '${publishEvent}' (expected COMMENT, APPROVE, or REQUEST_CHANGES)`,
      );
    }
    outgoing.event = upper;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-review-post-'));
  const tmpFile = path.join(tmpDir, 'payload.json');
  try {
    fs.writeFileSync(tmpFile, JSON.stringify(outgoing, null, 2), 'utf8');
    const res = await execCommand(
      'gh',
      [
        'api',
        `repos/:owner/:repo/pulls/${prNumber}/reviews`,
        '-X',
        'POST',
        '-H',
        'Accept: application/vnd.github+json',
        '-H',
        'X-GitHub-Api-Version: 2022-11-28',
        '--input',
        tmpFile,
      ],
      { cwd },
    );

    if (res.code !== 0) {
      throw new Error(`gh api review POST failed: ${(res.stderr || res.stdout).trim()}`);
    }

    try {
      return JSON.parse(res.stdout);
    } catch {
      return { raw: res.stdout };
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
