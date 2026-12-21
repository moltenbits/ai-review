import {
  DEFAULT_MIN_CONFIDENCE,
  REVIEWER_BY_ID,
  SEVERITIES,
  SEVERITY_LABELS,
  SEVERITY_RANK,
} from './constants.mjs';
import { isOnChangedLine, parseUnifiedDiff, validateCommentLocation } from './diff.mjs';

const VALID_CHANGE_RELATIONS = new Set(['introduced_in_diff', 'broken_by_diff', 'pre_existing']);

function stripSuggestionFences(suggestion) {
  if (typeof suggestion !== 'string') return '';
  let s = suggestion.trim();
  if (!s) return '';
  const fenced = /^```(?:suggestion|[a-zA-Z0-9_-]*)?\r?\n([\s\S]*?)\r?\n```$/.exec(s);
  if (fenced) {
    s = fenced[1];
  }
  return s.replace(/\r\n/g, '\n');
}

export function normalizeFinding(raw, defaultReviewer, mode = 'diff') {
  if (!raw || typeof raw !== 'object') return null;

  const severity = String(raw.severity ?? '').toUpperCase().trim();
  if (!Object.prototype.hasOwnProperty.call(SEVERITY_RANK, severity)) return null;

  const confidence = Number(raw.confidence);
  if (!Number.isFinite(confidence)) return null;

  const filePath = String(raw.path ?? '').trim().replace(/^\.\//, '');
  if (!filePath) return null;

  const line = Number.parseInt(String(raw.line ?? ''), 10);
  if (!Number.isInteger(line) || line < 1) return null;

  const rawStart = Number.parseInt(String(raw.start_line ?? 0), 10);
  const startLine = Number.isInteger(rawStart) && rawStart >= 1 && rawStart < line ? rawStart : 0;

  const side = String(raw.side ?? 'RIGHT').toUpperCase().trim() === 'LEFT' ? 'LEFT' : 'RIGHT';
  const title = String(raw.title ?? '').trim();
  const description = String(raw.description ?? '').trim();
  if (!title && !description) return null;

  const rawRelation = String(raw.change_relation ?? '').trim().toLowerCase();
  const changeRelation = VALID_CHANGE_RELATIONS.has(rawRelation)
    ? rawRelation
    : mode === 'full'
      ? 'pre_existing'
      : 'introduced_in_diff';

  const reviewer = String(raw.reviewer ?? defaultReviewer ?? 'unknown').trim();
  const category = String(raw.category ?? 'General').trim() || 'General';
  const suggestion = stripSuggestionFences(raw.suggestion ?? '');

  return {
    reviewer,
    reviewers: [reviewer],
    severity,
    confidence: Math.max(0, Math.min(100, Math.round(confidence))),
    change_relation: changeRelation,
    category,
    path: filePath,
    line,
    start_line: startLine,
    side,
    title: title || category,
    description: description || title,
    suggestion,
  };
}

function tokenize(text) {
  return new Set(
    String(text ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3),
  );
}

function overlapRatio(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) {
    if (b.has(token)) shared += 1;
  }
  return shared / Math.min(a.size, b.size);
}

function isDuplicateFinding(a, b) {
  if (a.path !== b.path || a.side !== b.side) return false;
  if (Math.abs(a.line - b.line) > 2) return false;

  const catA = a.category.toLowerCase();
  const catB = b.category.toLowerCase();
  if (catA === catB) return true;

  const tokensA = tokenize(`${a.category} ${a.title}`);
  const tokensB = tokenize(`${b.category} ${b.title}`);
  return overlapRatio(tokensA, tokensB) >= 0.6;
}

export function computeSuggestedEvent(counts) {
  if (counts.P0 > 0 || counts.P1 > 0) return 'REQUEST_CHANGES';
  if (counts.P2 > 0) return 'COMMENT';
  return 'APPROVE';
}

/**
 * Filter, scope-gate, deduplicate, and sort findings across all reviewers.
 *
 * - Change-Focused Mode (`mode === 'diff'`):
 *   - Drops `pre_existing` findings.
 *   - Drops `P3` nitpicks unless `includeP3` is explicitly true.
 *   - When `diffText` is supplied, drops findings on untouched context/off-diff
 *     lines unless they are P0/P1 causal regressions (`broken_by_diff`).
 * - Codebase Audit Mode (`mode === 'full'`):
 *   - Keeps `pre_existing` and `P3` findings by default (`includeP3 = true`).
 */
export function consolidateFindings(
  reviewerResults,
  {
    minConfidence = DEFAULT_MIN_CONFIDENCE,
    mode = 'diff',
    diffText = '',
    includeP3 = mode === 'full',
  } = {},
) {
  const normalized = [];
  const summaries = [];
  const filtered = {
    belowConfidence: 0,
    preExisting: 0,
    p3Suppressed: 0,
    outOfDiffScope: 0,
  };

  const parsedDiff = mode === 'diff' && diffText && diffText.trim() ? parseUnifiedDiff(diffText) : null;

  for (const result of reviewerResults) {
    if (!result) continue;
    if (result.summary) {
      summaries.push({ reviewer: result.reviewer, summary: result.summary });
    }
    const items = Array.isArray(result.findings) ? result.findings : [];
    for (const raw of items) {
      const f = normalizeFinding(raw, result.reviewer, mode);
      if (!f) continue;

      if (f.confidence < minConfidence) {
        filtered.belowConfidence += 1;
        continue;
      }

      if (f.severity === 'P3' && !includeP3) {
        filtered.p3Suppressed += 1;
        continue;
      }

      if (mode === 'diff') {
        if (f.change_relation === 'pre_existing') {
          filtered.preExisting += 1;
          continue;
        }

        if (parsedDiff && !isOnChangedLine(parsedDiff, f)) {
          const isCausalHighSeverity =
            (f.severity === 'P0' || f.severity === 'P1') && f.change_relation === 'broken_by_diff';
          if (!isCausalHighSeverity) {
            filtered.outOfDiffScope += 1;
            continue;
          }
        }
      }

      normalized.push(f);
    }
  }

  // Sort before deduplication so the highest-severity / highest-confidence item wins.
  normalized.sort((a, b) => {
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) return sevDiff;
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    if (a.path !== b.path) return a.path.localeCompare(b.path);
    return a.line - b.line;
  });

  const deduped = [];
  for (const candidate of normalized) {
    const existing = deduped.find((item) => isDuplicateFinding(item, candidate));
    if (existing) {
      for (const r of candidate.reviewers) {
        if (!existing.reviewers.includes(r)) existing.reviewers.push(r);
      }
      if (!existing.suggestion && candidate.suggestion) {
        existing.suggestion = candidate.suggestion;
      }
      continue;
    }
    deduped.push({ ...candidate, reviewers: [...candidate.reviewers] });
  }

  const counts = { P0: 0, P1: 0, P2: 0, P3: 0, total: deduped.length };
  for (const f of deduped) {
    counts[f.severity] += 1;
  }

  return {
    findings: deduped,
    counts,
    suggestedEvent: computeSuggestedEvent(counts),
    summaries,
    filtered,
  };
}

function formatReviewerNames(reviewers) {
  return reviewers
    .map((id) => REVIEWER_BY_ID[id]?.title ?? id)
    .join(', ');
}

function formatCommentBody(finding) {
  const relationTag = finding.change_relation === 'broken_by_diff' ? ' · causal regression' : '';
  const header = `**${finding.severity} | ${finding.category}** _(${formatReviewerNames(finding.reviewers)}, ${finding.confidence}% confidence${relationTag})_`;
  const parts = [`${header}\n\n**${finding.title}**\n\n${finding.description}`];
  if (finding.suggestion) {
    parts.push(`\`\`\`suggestion\n${finding.suggestion}\n\`\`\``);
  }
  return parts.join('\n\n');
}

/**
 * Build a GitHub PR review JSON payload (never includes `event` so it defaults
 * to a private PENDING draft review). Qualifying P0/P1 causal regressions
 * outside diff hunks are safely placed in the top-level review body instead of
 * causing HTTP 422 errors.
 */
export function buildGithubReviewPayload({
  commitId,
  consolidated,
  diffText,
  provider,
  model,
}) {
  const parsedDiff = parseUnifiedDiff(diffText);
  const inlineComments = [];
  const offDiffFindings = [];

  for (const finding of consolidated.findings) {
    const candidate = {
      path: finding.path,
      line: finding.line,
      side: finding.side,
      ...(finding.start_line > 0
        ? { start_line: finding.start_line, start_side: finding.side }
        : {}),
    };

    const loc = validateCommentLocation(parsedDiff, candidate);
    if (loc.valid) {
      inlineComments.push({
        ...candidate,
        body: formatCommentBody(finding),
      });
    } else if (finding.start_line > 0) {
      // Retry as single-line comment if multi-line range crossed hunk boundaries
      const singleCandidate = {
        path: finding.path,
        line: finding.line,
        side: finding.side,
      };
      const singleLoc = validateCommentLocation(parsedDiff, singleCandidate);
      if (singleLoc.valid) {
        inlineComments.push({
          ...singleCandidate,
          body: formatCommentBody(finding),
        });
      } else {
        offDiffFindings.push({ finding, reason: loc.reason });
      }
    } else {
      offDiffFindings.push({ finding, reason: loc.reason });
    }
  }

  const { counts, suggestedEvent } = consolidated;
  const bodyLines = [
    `## Automated Code Review Summary`,
    '',
    `Change-focused review with 5 specialized reviewers${provider ? ` (${provider}${model ? ` / \`${model}\`` : ''})` : ''}.`,
    '',
    `| Severity | Count |`,
    `|----------|-------|`,
    `| P0 Critical | ${counts.P0} |`,
    `| P1 High | ${counts.P1} |`,
    `| P2 Medium | ${counts.P2} |`,
    `| P3 Low | ${counts.P3} |`,
    '',
    `**Suggested action:** \`${suggestedEvent}\` (${counts.total} finding${counts.total === 1 ? '' : 's'} with confidence >= 80%).`,
  ];

  if (offDiffFindings.length > 0) {
    bodyLines.push('', '### Additional Findings (Causal Regressions Outside Diff Hunks)', '');
    for (const { finding } of offDiffFindings) {
      const loc =
        finding.start_line > 0
          ? `${finding.path}:${finding.start_line}-${finding.line}`
          : `${finding.path}:${finding.line}`;
      bodyLines.push(
        `- **${finding.severity} | ${loc}** — **${finding.title}** _(${formatReviewerNames(finding.reviewers)}, ${finding.confidence}%)_: ${finding.description}`,
      );
    }
  }

  return {
    payload: {
      commit_id: commitId,
      body: bodyLines.join('\n'),
      comments: inlineComments,
    },
    inlineCount: inlineComments.length,
    offDiffCount: offDiffFindings.length,
  };
}

export function renderMarkdownReport({
  title,
  metadata = [],
  consolidated,
  reviewerErrors = [],
  includeSuggestedEvent = false,
}) {
  const { counts, findings, suggestedEvent } = consolidated;
  const lines = [`# ${title}`, ''];

  for (const [label, value] of metadata) {
    if (value !== undefined && value !== null && value !== '') {
      lines.push(`**${label}:** ${value}`);
    }
  }

  lines.push('', '## Summary', '');
  if (counts.total === 0) {
    lines.push('No in-scope issues found with confidence >= 80%.');
  } else {
    lines.push(
      `Found **${counts.total}** issue${counts.total === 1 ? '' : 's'} across 5 specialized reviewers.`,
    );
  }
  if (includeSuggestedEvent) {
    lines.push('', `**Suggested GitHub event:** \`${suggestedEvent}\``);
  }

  lines.push(
    '',
    '| Severity | Count |',
    '|----------|-------|',
    `| P0 Critical | ${counts.P0} |`,
    `| P1 High | ${counts.P1} |`,
    `| P2 Medium | ${counts.P2} |`,
    `| P3 Low | ${counts.P3} |`,
  );

  for (const sev of SEVERITIES) {
    const group = findings.filter((f) => f.severity === sev);
    if (group.length === 0) continue;

    lines.push('', `## ${SEVERITY_LABELS[sev]}`);
    for (const f of group) {
      const loc =
        f.start_line > 0 ? `${f.path}:${f.start_line}-${f.line}` : `${f.path}:${f.line}`;
      lines.push(
        '',
        `### ${loc} — ${f.title}`,
        `**Reviewer:** ${formatReviewerNames(f.reviewers)} | **Category:** ${f.category} | **Confidence:** ${f.confidence}% | **Side:** ${f.side}`,
        '',
        f.description,
      );
      if (f.suggestion) {
        lines.push('', '```suggestion', f.suggestion, '```');
      }
    }
  }

  if (reviewerErrors.length > 0) {
    lines.push('', '## Reviewer Warnings', '');
    for (const err of reviewerErrors) {
      lines.push(`- **${err.reviewer}**: ${err.message}`);
    }
  }

  lines.push('');
  return lines.join('\n');
}

export function formatSeveritySummary(counts) {
  const parts = [];
  if (counts.P0 > 0) parts.push(`${counts.P0} Critical (P0)`);
  if (counts.P1 > 0) parts.push(`${counts.P1} High (P1)`);
  if (counts.P2 > 0) parts.push(`${counts.P2} Medium (P2)`);
  if (counts.P3 > 0) parts.push(`${counts.P3} Low (P3)`);
  return parts.length > 0 ? parts.join(', ') : '0 findings';
}

export function exceedsFailThreshold(counts, failOn) {
  if (!failOn) return false;
  const key = String(failOn).toUpperCase().trim();
  const threshold = SEVERITY_RANK[key];
  if (threshold === undefined) {
    throw new Error(`Invalid --fail-on value '${failOn}' (expected P0, P1, P2, or P3)`);
  }
  for (const sev of SEVERITIES) {
    if (SEVERITY_RANK[sev] <= threshold && counts[sev] > 0) {
      return true;
    }
  }
  return false;
}
