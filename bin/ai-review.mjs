#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  DEFAULT_CONCURRENCY,
  DEFAULT_MIN_CONFIDENCE,
  DEFAULT_TIMEOUT_MS,
  PKG_VERSION,
} from '../src/constants.mjs';
import {
  buildGithubReviewPayload,
  exceedsFailThreshold,
  formatSeveritySummary,
  renderMarkdownReport,
} from '../src/consolidate.mjs';
import { parseUnifiedDiff, validateReviewPayload } from '../src/diff.mjs';
import { getLocalReviewTarget } from '../src/git.mjs';
import { ensureGhAvailable, getPrDetails, postPrReview, resolvePrNumber } from '../src/github.mjs';
import { detectProviders } from '../src/providers/index.mjs';
import { runMultiAgentReview } from '../src/runner.mjs';

function printHelp() {
  console.log(`ai-review v${PKG_VERSION} — Model-agnostic multi-agent code review CLI

Usage:
  ai-review pr [PR_NUMBER] [options]        Review a GitHub PR with 5 parallel reviewers
  ai-review local [PATH] [options]          Review local git changes or full codebase
  ai-review validate [PR] <JSON> [options]  Validate a PR review JSON against diff hunks
  ai-review providers                       List supported providers and detected auth/CLIs

Common Options:
  -p, --provider <name>     gemini | openai | openai-compat | anthropic | agy | codex | claude | auto
  -m, --model <id>          Override model (e.g. gemini-4-neon, gpt-6.3-astra, gemini-4-neon-high)
  --effort <level>          Reasoning/thinking effort (low | medium | high | xhigh)
  --base-url <url>          Custom API base URL (e.g. OpenRouter, Ollama, LiteLLM)
  --reviewers <list>        Comma-separated subset (solid,security,performance,error-handling,boundary)
  --min-confidence <0-100>  Confidence cutoff (default: ${DEFAULT_MIN_CONFIDENCE})
  --include-p3              Include P3 (Low) nitpicks in PR/diff mode (always on for --all audits)
  --concurrency <n>         Max parallel reviewers (default: ${DEFAULT_CONCURRENCY})
  --timeout-ms <ms>         Per-reviewer timeout in ms (default: ${DEFAULT_TIMEOUT_MS})
  --fail-on <P0|P1|P2|P3>   Exit with code 2 if any finding meets/exceeds severity (CI gate)
  --github-step-summary     Append Markdown report to $GITHUB_STEP_SUMMARY when set
  -q, --quiet               Suppress progress logs on stderr

PR Review Options:
  --offline, --dry-run      Write JSON and Markdown locally without posting to GitHub
  --publish <EVENT>         Publish immediately (COMMENT | APPROVE | REQUEST_CHANGES | AUTO).
                            Omit for a private PENDING draft review (default).
  --diff <file>             Use a local unified diff file instead of fetching via gh
  --commit <sha>            Commit SHA to pair with --diff (default: "HEAD")
  --pr-title <text>         Optional PR title for intent context when using --diff
  --pr-body <text>          Optional PR description for intent context when using --diff
  --json-out <file>         Output JSON path (default: /tmp/pr-review-<PR>.json)
  --md-out <file>           Output Markdown path (default: /tmp/pr-review-<PR>.md)
  --re-run                  Ignore existing /tmp/pr-review-<PR>.json and run fresh review

Local Review Options:
  --all                     Review all tracked files (or under PATH) instead of diff
  --base <branch>           Base branch for diff comparison
  --md-out <file>           Output Markdown path (default: /tmp/local-review.md)
  --json-out <file>         Optional path to also write structured findings JSON

Environment Variables:
  AI_REVIEW_PROVIDER        Default provider (same values as --provider)
  AI_REVIEW_MODEL           Default model ID
  AI_REVIEW_EFFORT          Default effort level
  GEMINI_API_KEY            Google Gemini API key (default model: gemini-4-neon)
  OPENAI_API_KEY            OpenAI API key (default model: gpt-6.3-astra)
  OPENAI_BASE_URL           Base URL for openai / openai-compat
  ANTHROPIC_API_KEY         Anthropic API key`);
}

function parseIntOption(raw, name, fallback) {
  if (raw === undefined) return fallback;
  const parsed = Number.parseInt(String(raw), 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid --${name}: '${raw}'`);
  }
  return parsed;
}

function writeStepSummaryIfRequested(enabled, markdown) {
  if (!enabled) return;
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  fs.appendFileSync(summaryPath, `${markdown}\n`, 'utf8');
}

function createProgressLogger(quiet) {
  if (quiet) return () => {};
  return (evt) => {
    if (evt.type === 'start') {
      console.error(`[review] starting ${evt.title}...`);
    } else if (evt.type === 'done') {
      console.error(`[review] ${evt.title} complete (${evt.count} candidate finding(s))`);
    } else if (evt.type === 'error') {
      console.error(`[review] ${evt.reviewer} failed: ${evt.message}`);
    }
  };
}

async function handleProviders() {
  const list = detectProviders();
  console.log('Supported AI Providers:\n');
  for (const p of list) {
    const badge = p.available ? '✓ available' : '· not configured';
    console.log(
      `  ${p.id.padEnd(14)} [${p.kind.padEnd(3)}]  default: ${p.defaultModel.padEnd(20)}  ${badge}`,
    );
    console.log(`  ${''.padEnd(14)} ${p.description}`);
  }
}

async function handleValidate(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      diff: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });

  if (values.help || positionals.length === 0) {
    console.log('Usage: ai-review validate [PR_NUMBER] <JSON_FILE> [--diff <DIFF_FILE>]');
    return 0;
  }

  let prNumber = '';
  let jsonPath = '';
  if (positionals.length >= 2) {
    [prNumber, jsonPath] = positionals;
  } else {
    [jsonPath] = positionals;
  }

  if (!fs.existsSync(jsonPath)) {
    throw new Error(`JSON file not found: ${jsonPath}`);
  }

  let diffText = '';
  if (values.diff) {
    if (!fs.existsSync(values.diff)) {
      throw new Error(`Diff file not found: ${values.diff}`);
    }
    diffText = fs.readFileSync(values.diff, 'utf8');
  } else {
    await ensureGhAvailable();
    const resolvedPr = await resolvePrNumber(prNumber);
    ({ diffText } = await getPrDetails(resolvedPr));
  }

  const payload = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const result = validateReviewPayload(payload, diffText);

  for (const w of result.warnings) {
    console.warn(`⚠ ${w}`);
  }
  if (!result.valid) {
    console.error('✗ Review payload validation failed:');
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    return 1;
  }

  console.log(`✓ Valid review payload (${payload.comments.length} inline comment(s)).`);
  return 0;
}

async function handlePr(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      provider: { type: 'string', short: 'p' },
      model: { type: 'string', short: 'm' },
      effort: { type: 'string' },
      'base-url': { type: 'string' },
      reviewers: { type: 'string' },
      'min-confidence': { type: 'string' },
      'include-p3': { type: 'boolean', default: false },
      concurrency: { type: 'string' },
      'timeout-ms': { type: 'string' },
      'fail-on': { type: 'string' },
      'github-step-summary': { type: 'boolean', default: false },
      offline: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      publish: { type: 'string' },
      diff: { type: 'string' },
      commit: { type: 'string' },
      'pr-title': { type: 'string' },
      'pr-body': { type: 'string' },
      'json-out': { type: 'string' },
      'md-out': { type: 'string' },
      're-run': { type: 'boolean', default: false },
      quiet: { type: 'boolean', short: 'q', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    printHelp();
    return 0;
  }

  const offline = Boolean(values.offline || values['dry-run']);
  let prNumber = positionals[0] ? String(positionals[0]).replace(/^#/, '') : '';

  if (!values.diff) {
    await ensureGhAvailable();
    prNumber = await resolvePrNumber(prNumber);
  } else if (!prNumber) {
    prNumber = 'local';
  }

  const jsonOut = values['json-out'] || `/tmp/pr-review-${prNumber}.json`;
  const mdOut = values['md-out'] || `/tmp/pr-review-${prNumber}.md`;

  // Reuse pre-existing review JSON when posting (unless --offline or --re-run)
  if (!offline && !values['re-run'] && !values.diff && fs.existsSync(jsonOut)) {
    const existing = JSON.parse(fs.readFileSync(jsonOut, 'utf8'));
    const { diffText } = await getPrDetails(prNumber);
    const check = validateReviewPayload(existing, diffText);
    if (!check.valid) {
      throw new Error(
        `Existing ${jsonOut} failed validation:\n${check.errors.map((e) => `  - ${e}`).join('\n')}`,
      );
    }
    const publishEvent =
      values.publish && values.publish.toUpperCase() !== 'AUTO' ? values.publish : null;
    const posted = await postPrReview({ prNumber, payload: existing, publishEvent });
    console.log(
      `Posted existing review from ${jsonOut} to PR #${prNumber} (state: ${posted.state || 'PENDING'}).`,
    );
    if (posted.html_url) console.log(`URL: ${posted.html_url}`);
    return 0;
  }

  let commitId;
  let diffText;
  let files;
  let prTitle = '';
  let prBody = '';

  if (values.diff) {
    if (!fs.existsSync(values.diff)) {
      throw new Error(`Diff file not found: ${values.diff}`);
    }
    diffText = fs.readFileSync(values.diff, 'utf8');
    commitId = values.commit || 'HEAD';
    prTitle = values['pr-title'] || '';
    prBody = values['pr-body'] || '';
    files = [...parseUnifiedDiff(diffText).files.keys()];
  } else {
    ({ commitId, title: prTitle, body: prBody, diffText, files } = await getPrDetails(prNumber));
  }

  if (!diffText.trim()) {
    console.log(`PR #${prNumber} has an empty diff. Nothing to review.`);
    return 0;
  }

  const runResult = await runMultiAgentReview({
    provider: values.provider || 'auto',
    model: values.model || '',
    effort: values.effort || '',
    baseUrl: values['base-url'] || '',
    reviewers: values.reviewers || null,
    concurrency: parseIntOption(values.concurrency, 'concurrency', DEFAULT_CONCURRENCY),
    mode: 'diff',
    diffText,
    files,
    intent: prTitle || prBody ? { title: prTitle, body: prBody } : null,
    includeP3: values['include-p3'],
    cwd: process.cwd(),
    minConfidence: parseIntOption(
      values['min-confidence'],
      'min-confidence',
      DEFAULT_MIN_CONFIDENCE,
    ),
    timeoutMs: parseIntOption(values['timeout-ms'], 'timeout-ms', DEFAULT_TIMEOUT_MS),
    onProgress: createProgressLogger(values.quiet),
  });

  const { payload, inlineCount, offDiffCount } = buildGithubReviewPayload({
    commitId,
    consolidated: runResult.consolidated,
    diffText,
    provider: runResult.provider,
    model: runResult.model,
  });

  // Final deterministic validation before writing/posting
  const validation = validateReviewPayload(payload, diffText);
  if (!validation.valid) {
    throw new Error(
      `Generated review payload failed validation:\n${validation.errors.map((e) => `  - ${e}`).join('\n')}`,
    );
  }

  const markdown = renderMarkdownReport({
    title: `PR #${prNumber} Review`,
    metadata: [
      ['PR', prTitle ? `#${prNumber} — ${prTitle}` : `#${prNumber}`],
      ['Mode', values['include-p3'] ? 'Change-Focused (with P3)' : 'Change-Focused (P0–P2)'],
      ['Commit', commitId],
      ['Provider', `${runResult.provider} (\`${runResult.model}\`)`],
      ['Files reviewed', String(files.length)],
      ['Inline comments', `${inlineCount} (${offDiffCount} causal regression(s) outside diff hunks in body)`],
      ['Review date', new Date().toISOString().slice(0, 10)],
    ],
    consolidated: runResult.consolidated,
    reviewerErrors: runResult.reviewerErrors,
    includeSuggestedEvent: true,
  });

  fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
  fs.mkdirSync(path.dirname(path.resolve(mdOut)), { recursive: true });
  fs.writeFileSync(jsonOut, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  fs.writeFileSync(mdOut, markdown, 'utf8');
  writeStepSummaryIfRequested(values['github-step-summary'], markdown);

  const summary = formatSeveritySummary(runResult.consolidated.counts);

  if (offline) {
    console.log(`Review generated for PR #${prNumber} (offline mode): ${summary}`);
    console.log(`  Markdown: ${mdOut}`);
    console.log(`  JSON:     ${jsonOut} (${inlineCount} inline, ${offDiffCount} in body)`);
  } else {
    let publishEvent = null;
    if (values.publish) {
      const upper = values.publish.toUpperCase().trim();
      publishEvent = upper === 'AUTO' ? runResult.consolidated.suggestedEvent : upper;
    }

    const posted = await postPrReview({ prNumber, payload, publishEvent });
    const modeDesc = publishEvent ? `published (${publishEvent})` : 'PENDING draft';
    console.log(
      `Created ${modeDesc} review on PR #${prNumber} with ${inlineCount} inline comment(s): ${summary}`,
    );
    if (posted.html_url) console.log(`  URL:      ${posted.html_url}`);
    console.log(`  Markdown: ${mdOut}`);
    console.log(`  JSON:     ${jsonOut}`);
    if (!publishEvent) {
      console.log('Open the PR on GitHub to inspect your pending comments and submit the review.');
    }
  }

  if (exceedsFailThreshold(runResult.consolidated.counts, values['fail-on'])) {
    console.error(
      `CI gate failed: findings meet or exceed --fail-on ${values['fail-on'].toUpperCase()} (${summary}).`,
    );
    return 2;
  }

  return 0;
}

async function handleLocal(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      provider: { type: 'string', short: 'p' },
      model: { type: 'string', short: 'm' },
      effort: { type: 'string' },
      'base-url': { type: 'string' },
      reviewers: { type: 'string' },
      'min-confidence': { type: 'string' },
      'include-p3': { type: 'boolean', default: false },
      concurrency: { type: 'string' },
      'timeout-ms': { type: 'string' },
      'fail-on': { type: 'string' },
      'github-step-summary': { type: 'boolean', default: false },
      all: { type: 'boolean', default: false },
      base: { type: 'string' },
      'md-out': { type: 'string' },
      'json-out': { type: 'string' },
      quiet: { type: 'boolean', short: 'q', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    printHelp();
    return 0;
  }

  const targetPath = positionals[0] || '';
  const target = await getLocalReviewTarget({
    cwd: process.cwd(),
    all: values.all,
    targetPath,
    baseBranch: values.base || '',
  });

  if (target.files.length === 0 || (target.mode === 'diff' && !target.diffText.trim())) {
    console.log('No local changes or matching tracked files to review.');
    return 0;
  }

  const runResult = await runMultiAgentReview({
    provider: values.provider || 'auto',
    model: values.model || '',
    effort: values.effort || '',
    baseUrl: values['base-url'] || '',
    reviewers: values.reviewers || null,
    concurrency: parseIntOption(values.concurrency, 'concurrency', DEFAULT_CONCURRENCY),
    mode: target.mode,
    diffText: target.diffText,
    files: target.files,
    intent: target.commits?.length > 0 ? { commits: target.commits } : null,
    includeP3: target.mode === 'full' ? true : values['include-p3'],
    cwd: process.cwd(),
    minConfidence: parseIntOption(
      values['min-confidence'],
      'min-confidence',
      DEFAULT_MIN_CONFIDENCE,
    ),
    timeoutMs: parseIntOption(values['timeout-ms'], 'timeout-ms', DEFAULT_TIMEOUT_MS),
    onProgress: createProgressLogger(values.quiet),
  });

  const mdOut = values['md-out'] || '/tmp/local-review.md';
  const markdown = renderMarkdownReport({
    title: 'Local Review',
    metadata: [
      ['Branch', target.branch],
      ['Mode', target.modeLabel],
      ['Provider', `${runResult.provider} (\`${runResult.model}\`)`],
      ['Files reviewed', String(target.files.length)],
      ['Review date', new Date().toISOString().slice(0, 10)],
    ],
    consolidated: runResult.consolidated,
    reviewerErrors: runResult.reviewerErrors,
    includeSuggestedEvent: false,
  });

  fs.mkdirSync(path.dirname(path.resolve(mdOut)), { recursive: true });
  fs.writeFileSync(mdOut, markdown, 'utf8');
  writeStepSummaryIfRequested(values['github-step-summary'], markdown);

  if (values['json-out']) {
    fs.mkdirSync(path.dirname(path.resolve(values['json-out'])), { recursive: true });
    fs.writeFileSync(
      values['json-out'],
      `${JSON.stringify(
        {
          branch: target.branch,
          mode: target.modeLabel,
          provider: runResult.provider,
          model: runResult.model,
          ...runResult.consolidated,
          reviewerErrors: runResult.reviewerErrors,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
  }

  const summary = formatSeveritySummary(runResult.consolidated.counts);
  console.log(`Review written to ${mdOut}: ${summary}`);

  if (exceedsFailThreshold(runResult.consolidated.counts, values['fail-on'])) {
    console.error(
      `CI gate failed: findings meet or exceed --fail-on ${values['fail-on'].toUpperCase()} (${summary}).`,
    );
    return 2;
  }

  return 0;
}

async function main() {
  const args = process.argv.slice(2);
  const [command, ...rest] = args;

  if (!command || command === 'help' || command === '-h' || command === '--help') {
    printHelp();
    process.exit(0);
  }
  if (command === '-v' || command === '--version') {
    console.log(PKG_VERSION);
    process.exit(0);
  }

  let exitCode = 0;
  if (command === 'pr') {
    exitCode = await handlePr(rest);
  } else if (command === 'local') {
    exitCode = await handleLocal(rest);
  } else if (command === 'validate') {
    exitCode = await handleValidate(rest);
  } else if (command === 'providers') {
    await handleProviders();
  } else {
    console.error(`Unknown command: '${command}'\n`);
    printHelp();
    exitCode = 1;
  }

  process.exit(exitCode);
}

main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
