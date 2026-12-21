#!/usr/bin/env node
/**
 * Sync canonical files from core/ into self-contained skills/ bundles and
 * generate harness-specific adapters (e.g., OpenAI Codex TOML subagents).
 *
 * Usage:
 *   node scripts/sync.mjs          # Sync and generate all targets
 *   node scripts/sync.mjs --check  # Verify all synced files are up to date
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

export const REVIEWERS = [
  {
    id: 'solid',
    agentName: 'solid-reviewer',
    title: 'SOLID & Architecture',
    description:
      'Reviews code for SOLID principle violations, tight coupling, and architectural code smells with P0-P3 severity and >=80% confidence.',
  },
  {
    id: 'security',
    agentName: 'security-reviewer',
    title: 'Security',
    description:
      'Reviews code for OWASP Top 10 vulnerabilities, injection flaws, auth/authz bugs, secret exposure, and crypto misuse with P0-P3 severity and >=80% confidence.',
  },
  {
    id: 'performance',
    agentName: 'performance-reviewer',
    title: 'Performance',
    description:
      'Reviews code for N+1 queries, algorithmic complexity regressions, memory leaks, blocking I/O, and caching issues with P0-P3 severity and >=80% confidence.',
  },
  {
    id: 'error-handling',
    agentName: 'error-handling-reviewer',
    title: 'Error Handling',
    description:
      'Reviews code for swallowed exceptions, unhandled async rejections, resource leaks, and missing transactions with P0-P3 severity and >=80% confidence.',
  },
  {
    id: 'boundary',
    agentName: 'boundary-reviewer',
    title: 'Boundary Conditions',
    description:
      'Reviews code for null/undefined dereferences, falsy bugs, empty collections, off-by-one errors, and numeric/date edge cases with P0-P3 severity and >=80% confidence.',
  },
];

function escapeTomlBasicString(value) {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function escapeTomlMultilineString(value) {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"""/g, '""\\"');
}

function renderCodexAgentToml(reviewer, reviewerMd, rubricMd) {
  const instructions = `${reviewerMd.trim()}\n\n---\n\n${rubricMd.trim()}\n`;
  return [
    `# Generated from core/reviewers/${reviewer.id}.md + core/rubric.md.`,
    '# Do not edit directly; run `npm run sync` after updating core/.',
    `name = "${escapeTomlBasicString(reviewer.agentName)}"`,
    `description = "${escapeTomlBasicString(reviewer.description)}"`,
    'sandbox_mode = "read-only"',
    '',
    'developer_instructions = """',
    escapeTomlMultilineString(instructions).trimEnd(),
    '"""',
    '',
  ].join('\n');
}

export function buildSyncPlan(rootDir = ROOT) {
  const plan = [];

  const copyPairs = [
    // github-pr-review skill bundle
    ['core/rubric.md', 'skills/github-pr-review/references/rubric.md', false],
    ['core/references/github-api.md', 'skills/github-pr-review/references/github-api.md', false],
    ['core/assets/review-template.json', 'skills/github-pr-review/assets/review-template.json', false],
    ['core/scripts/validate-review.sh', 'skills/github-pr-review/scripts/validate-review.sh', true],
    ['core/scripts/post-review.sh', 'skills/github-pr-review/scripts/post-review.sh', true],
    // local-review skill bundle
    ['core/rubric.md', 'skills/local-review/references/rubric.md', false],
  ];

  for (const r of REVIEWERS) {
    copyPairs.push([
      `core/reviewers/${r.id}.md`,
      `skills/github-pr-review/references/reviewers/${r.id}.md`,
      false,
    ]);
    copyPairs.push([
      `core/reviewers/${r.id}.md`,
      `skills/local-review/references/reviewers/${r.id}.md`,
      false,
    ]);
  }

  for (const [srcRel, destRel, executable] of copyPairs) {
    const content = fs.readFileSync(path.join(rootDir, srcRel), 'utf8');
    plan.push({ destRel, content, executable });
  }

  // Mirror self-contained skills/ into plugins/ai-review/skills/ for strict Antigravity plugin installs
  for (const skillMdRel of [
    'skills/github-pr-review/SKILL.md',
    'skills/local-review/SKILL.md',
  ]) {
    plan.push({
      destRel: `plugins/ai-review/${skillMdRel}`,
      content: fs.readFileSync(path.join(rootDir, skillMdRel), 'utf8'),
      executable: false,
    });
  }
  for (const [srcRel, destRel, executable] of copyPairs) {
    const content = fs.readFileSync(path.join(rootDir, srcRel), 'utf8');
    plan.push({
      destRel: `plugins/ai-review/${destRel}`,
      content,
      executable,
    });
  }

  // Generate Codex TOML custom subagent adapters
  const rubricMd = fs.readFileSync(path.join(rootDir, 'core/rubric.md'), 'utf8');
  for (const r of REVIEWERS) {
    const reviewerMd = fs.readFileSync(
      path.join(rootDir, `core/reviewers/${r.id}.md`),
      'utf8',
    );
    plan.push({
      destRel: `adapters/codex/agents/${r.agentName}.toml`,
      content: renderCodexAgentToml(r, reviewerMd, rubricMd),
      executable: false,
    });
  }

  return plan;
}

export function runSync({ check = false, rootDir = ROOT } = {}) {
  const plan = buildSyncPlan(rootDir);
  const drifted = [];
  const written = [];

  // Ensure canonical scripts are executable too
  for (const rel of ['core/scripts/validate-review.sh', 'core/scripts/post-review.sh']) {
    const full = path.join(rootDir, rel);
    if (fs.existsSync(full)) {
      const mode = fs.statSync(full).mode & 0o777;
      if ((mode & 0o111) === 0) {
        if (check) {
          drifted.push(`${rel} (missing executable bit)`);
        } else {
          fs.chmodSync(full, 0o755);
        }
      }
    }
  }

  for (const item of plan) {
    const dest = path.join(rootDir, item.destRel);
    const exists = fs.existsSync(dest);
    const current = exists ? fs.readFileSync(dest, 'utf8') : null;
    const modeOk =
      !item.executable || !exists || (fs.statSync(dest).mode & 0o111) !== 0;

    if (current !== item.content || !modeOk) {
      if (check) {
        drifted.push(item.destRel);
      } else {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, item.content, 'utf8');
        if (item.executable) {
          fs.chmodSync(dest, 0o755);
        }
        written.push(item.destRel);
      }
    }
  }

  return { drifted, written, total: plan.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const { drifted, written, total } = runSync({ check });

  if (check) {
    if (drifted.length > 0) {
      console.error('Synced files are out of date with core/:');
      for (const file of drifted) {
        console.error(`  - ${file}`);
      }
      console.error('\nRun `npm run sync` to update them.');
      process.exit(1);
    }
    console.log(`✓ All ${total} synced skill and adapter files are up to date.`);
  } else {
    console.log(`Synced ${total} files (${written.length} updated).`);
  }
}
