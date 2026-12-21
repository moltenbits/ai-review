import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_CONCURRENCY,
  DEFAULT_MIN_CONFIDENCE,
  DEFAULT_TIMEOUT_MS,
  REVIEWERS,
  REVIEWERS_DIR,
  REVIEWER_BY_ID,
  RUBRIC_PATH,
  SCHEMA_PATH,
} from './constants.mjs';
import { consolidateFindings } from './consolidate.mjs';
import { buildContextBundle } from './diff.mjs';
import { resolveProvider } from './providers/index.mjs';

export function loadRubric() {
  return fs.readFileSync(RUBRIC_PATH, 'utf8');
}

export function loadReviewerGuide(id) {
  return fs.readFileSync(path.join(REVIEWERS_DIR, `${id}.md`), 'utf8');
}

export function loadReviewerSchema() {
  return JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf8'));
}

export function parseReviewerSelection(list) {
  if (!list) return REVIEWERS.map((r) => r.id);
  const ids = (Array.isArray(list) ? list : String(list).split(','))
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const id of ids) {
    if (!REVIEWER_BY_ID[id]) {
      throw new Error(
        `Unknown reviewer '${id}'. Valid reviewers: ${REVIEWERS.map((r) => r.id).join(', ')}`,
      );
    }
  }
  if (ids.length === 0) {
    throw new Error('At least one reviewer must be selected.');
  }
  return [...new Set(ids)];
}

async function mapWithConcurrency(items, concurrency, worker) {
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array(items.length);
  let cursor = 0;

  async function next() {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      try {
        results[idx] = { status: 'fulfilled', value: await worker(items[idx], idx) };
      } catch (reason) {
        results[idx] = { status: 'rejected', reason };
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => next()));
  return results;
}

/**
 * Execute all selected specialized reviewers in parallel and consolidate results.
 */
export async function runMultiAgentReview({
  provider = 'auto',
  model = '',
  effort = '',
  baseUrl = '',
  apiKey = '',
  reviewers = null,
  concurrency = DEFAULT_CONCURRENCY,
  mode = 'diff',
  diffText = '',
  files = [],
  intent = null,
  includeP3 = undefined,
  cwd = process.cwd(),
  minConfidence = DEFAULT_MIN_CONFIDENCE,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl,
  execImpl,
  providerRunner = null,
  onProgress = () => {},
} = {}) {
  const selectedIds = parseReviewerSelection(reviewers);
  const resolved = providerRunner
    ? { id: provider || 'custom', defaultModel: model || 'custom', run: providerRunner }
    : resolveProvider(provider);
  const resolvedModel = model || process.env.AI_REVIEW_MODEL || resolved.defaultModel;
  const resolvedEffort = effort || process.env.AI_REVIEW_EFFORT || '';
  const effectiveIncludeP3 = includeP3 !== undefined ? Boolean(includeP3) : mode === 'full';

  const rubricMd = loadRubric();
  const schema = loadReviewerSchema();
  const contextBundle = buildContextBundle({ mode, diffText, files, intent, cwd });

  const modeDirective =
    mode === 'full'
      ? 'Active Mode: CODEBASE AUDIT (--all). Audit all target files thoroughly; pre-existing issues ("pre_existing") and P3 optional improvements ARE in scope.'
      : [
          'Active Mode: CHANGE-FOCUSED (Diff/PR Review).',
          'Focus strictly on the changes in the diff and the stated intent/outcome.',
          'Treat full source files and untouched context lines as READ-ONLY CONTEXT—never report pre-existing issues (apply the Revert Test).',
          'Only emit "introduced_in_diff" (on +/- lines) or P0/P1 "broken_by_diff" (untouched code newly broken by the diff).',
          effectiveIncludeP3
            ? 'P3 findings on changed lines are allowed for this run.'
            : 'Do NOT emit P3 nitpicks or optional polish; report only P0-P2 defects.',
          'Returning an empty "findings" array is expected and preferred when the diff introduces no defect in your specialty.',
        ].join(' ');

  const settled = await mapWithConcurrency(selectedIds, concurrency, async (reviewerId) => {
    const info = REVIEWER_BY_ID[reviewerId];
    const guideMd = loadReviewerGuide(reviewerId);

    const systemPrompt = [
      guideMd.trim(),
      '',
      '---',
      '',
      rubricMd.trim(),
      '',
      '---',
      '',
      modeDirective,
      `You MUST set "reviewer" to "${reviewerId}" and return ONLY a valid JSON object conforming to the provided schema.`,
      'Only include findings with confidence >= 80. If there are no in-scope findings >= 80, return an empty "findings" array.',
      'Set "change_relation" accurately ("introduced_in_diff", "broken_by_diff", or "pre_existing").',
      'For single-line findings set "start_line" to 0. If no concrete drop-in code fix applies, set "suggestion" to "".',
    ].join('\n');

    const userPrompt = [
      `Perform a ${mode === 'full' ? 'codebase audit' : 'change-focused'} ${info.title} review of the code below.`,
      'Use exact 1-based file line numbers from the diff/source excerpts.',
      '',
      contextBundle.text,
    ].join('\n');

    onProgress({ type: 'start', reviewer: reviewerId, title: info.title });
    const output = await resolved.run({
      reviewerId,
      systemPrompt,
      userPrompt,
      schema,
      model: resolvedModel,
      effort: resolvedEffort,
      ...(baseUrl ? { baseUrl } : {}),
      ...(apiKey ? { apiKey } : {}),
      cwd,
      timeoutMs,
      ...(fetchImpl ? { fetchImpl } : {}),
      ...(execImpl ? { execImpl } : {}),
    });

    const normalizedResult = {
      reviewer: reviewerId,
      summary: typeof output?.summary === 'string' ? output.summary : '',
      findings: Array.isArray(output?.findings) ? output.findings : [],
    };
    onProgress({
      type: 'done',
      reviewer: reviewerId,
      title: info.title,
      count: normalizedResult.findings.length,
    });
    return normalizedResult;
  });

  const reviewerResults = [];
  const reviewerErrors = [];

  settled.forEach((entry, idx) => {
    const id = selectedIds[idx];
    if (entry.status === 'fulfilled') {
      reviewerResults.push(entry.value);
    } else {
      const message = entry.reason instanceof Error ? entry.reason.message : String(entry.reason);
      reviewerErrors.push({ reviewer: id, message });
      onProgress({ type: 'error', reviewer: id, message });
    }
  });

  if (reviewerResults.length === 0 && reviewerErrors.length > 0) {
    const details = reviewerErrors.map((e) => `  - ${e.reviewer}: ${e.message}`).join('\n');
    throw new Error(`All reviewers failed:\n${details}`);
  }

  const consolidated = consolidateFindings(reviewerResults, {
    minConfidence,
    mode,
    diffText,
    includeP3: effectiveIncludeP3,
  });

  return {
    provider: resolved.id,
    model: resolvedModel,
    effort: resolvedEffort,
    mode,
    includeP3: effectiveIncludeP3,
    consolidated,
    reviewerErrors,
    contextStats: {
      totalFiles: files.length,
      includedFiles: contextBundle.includedCount,
      skippedFiles: contextBundle.skippedCount,
    },
  };
}
