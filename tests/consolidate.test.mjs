import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildGithubReviewPayload,
  consolidateFindings,
  exceedsFailThreshold,
  renderMarkdownReport,
} from '../src/consolidate.mjs';

const DIFF = `diff --git a/src/app.ts b/src/app.ts
--- a/src/app.ts
+++ b/src/app.ts
@@ -10,3 +10,5 @@ export function run(id: string) {
   const sql = "SELECT * FROM t WHERE id = " + id;
+  const result = db.query(sql);
+  return result[0].name;
 }
`;

test('consolidateFindings filters <80 confidence, deduplicates, sorts P0->P3, and suggests event', () => {
  const consolidated = consolidateFindings([
    {
      reviewer: 'security',
      summary: 'Found SQLi',
      findings: [
        {
          severity: 'P0',
          confidence: 95,
          category: 'SQL Injection',
          path: './src/app.ts',
          line: 10,
          start_line: 0,
          side: 'RIGHT',
          title: 'Direct SQL concatenation',
          description: 'User input concatenated into SQL query.',
          suggestion: '```suggestion\nconst sql = "SELECT * FROM t WHERE id = $1";\n```',
        },
        {
          severity: 'P3',
          confidence: 70,
          category: 'Style',
          path: 'src/app.ts',
          line: 11,
          start_line: 0,
          side: 'RIGHT',
          title: 'Nitpick below threshold',
          description: 'Should be filtered out.',
          suggestion: '',
        },
      ],
    },
    {
      reviewer: 'error-handling',
      summary: 'Duplicate SQLi + null deref',
      findings: [
        {
          severity: 'P1',
          confidence: 88,
          category: 'SQL Injection',
          path: 'src/app.ts',
          line: 11,
          start_line: 0,
          side: 'RIGHT',
          title: 'SQL injection via concatenation',
          description: 'Overlapping finding should merge into P0.',
          suggestion: '',
        },
        {
          severity: 'P1',
          confidence: 85,
          category: 'Null Dereference',
          path: 'src/app.ts',
          line: 12,
          start_line: 0,
          side: 'RIGHT',
          title: 'Unchecked result[0] access',
          description: 'Crashes when query returns empty rows.',
          suggestion: 'return result[0]?.name ?? null;',
        },
      ],
    },
  ]);

  assert.equal(consolidated.counts.total, 2);
  assert.equal(consolidated.counts.P0, 1);
  assert.equal(consolidated.counts.P1, 1);
  assert.equal(consolidated.counts.P3, 0);
  assert.equal(consolidated.suggestedEvent, 'REQUEST_CHANGES');

  // Verify deduplication merged attribution and stripped redundant markdown fences
  assert.equal(consolidated.findings[0].severity, 'P0');
  assert.deepEqual(consolidated.findings[0].reviewers, ['security', 'error-handling']);
  assert.equal(
    consolidated.findings[0].suggestion,
    'const sql = "SELECT * FROM t WHERE id = $1";',
  );
});

test('buildGithubReviewPayload omits event and moves qualifying P0/P1 causal regressions outside diff hunks to body', () => {
  const consolidated = consolidateFindings(
    [
      {
        reviewer: 'security',
        summary: 'Two findings',
        findings: [
          {
            severity: 'P0',
            confidence: 95,
            change_relation: 'introduced_in_diff',
            category: 'SQL Injection',
            path: 'src/app.ts',
            line: 11,
            start_line: 0,
            side: 'RIGHT',
            title: 'In-hunk SQLi',
            description: 'Inside diff hunk.',
            suggestion: 'const result = db.query(sql, [id]);',
          },
          {
            severity: 'P1',
            confidence: 90,
            change_relation: 'broken_by_diff',
            category: 'Contract Break',
            path: 'src/app.ts',
            line: 99,
            start_line: 0,
            side: 'RIGHT',
            title: 'Caller broken by changed return shape',
            description: 'Untouched caller at line 99 assumes non-null return.',
            suggestion: '',
          },
        ],
      },
    ],
    { mode: 'diff', diffText: DIFF },
  );

  const { payload, inlineCount, offDiffCount } = buildGithubReviewPayload({
    commitId: 'deadbeef',
    consolidated,
    diffText: DIFF,
    provider: 'gemini',
    model: 'gemini-4-neon',
  });

  assert.equal(Object.prototype.hasOwnProperty.call(payload, 'event'), false);
  assert.equal(payload.commit_id, 'deadbeef');
  assert.equal(inlineCount, 1);
  assert.equal(offDiffCount, 1);
  assert.equal(payload.comments.length, 1);
  assert.equal(payload.comments[0].line, 11);
  assert.match(payload.comments[0].body, /```suggestion\nconst result = db\.query\(sql, \[id\]\);\n```/);
  assert.match(payload.body, /Additional Findings \(Causal Regressions Outside Diff Hunks\)/);
  assert.match(payload.body, /src\/app\.ts:99/);
});

test('consolidateFindings enforces Change-Focused scope in diff mode and broad audit scope in full mode', () => {
  const mixedResults = [
    {
      reviewer: 'solid',
      summary: 'Mixed',
      findings: [
        {
          severity: 'P1',
          confidence: 92,
          change_relation: 'pre_existing',
          category: 'SRP Violation',
          path: 'src/app.ts',
          line: 11,
          start_line: 0,
          side: 'RIGHT',
          title: 'Pre-existing god class',
          description: 'Existed before this PR.',
          suggestion: '',
        },
        {
          severity: 'P2',
          confidence: 88,
          change_relation: 'introduced_in_diff',
          category: 'Code Smell',
          path: 'src/app.ts',
          line: 10, // untouched context line in DIFF
          start_line: 0,
          side: 'RIGHT',
          title: 'Untouched context line nitpick',
          description: 'Line 10 was not modified.',
          suggestion: '',
        },
        {
          severity: 'P3',
          confidence: 85,
          change_relation: 'introduced_in_diff',
          category: 'Naming',
          path: 'src/app.ts',
          line: 11, // + added line in DIFF
          start_line: 0,
          side: 'RIGHT',
          title: 'Rename result variable',
          description: 'Optional naming polish.',
          suggestion: '',
        },
        {
          severity: 'P1',
          confidence: 91,
          change_relation: 'introduced_in_diff',
          category: 'Null Dereference',
          path: 'src/app.ts',
          line: 12, // + added line in DIFF
          start_line: 0,
          side: 'RIGHT',
          title: 'Unchecked result[0].name',
          description: 'Introduced on added line 12.',
          suggestion: '',
        },
        {
          severity: 'P0',
          confidence: 94,
          change_relation: 'broken_by_diff',
          category: 'Crash',
          path: 'src/app.ts',
          line: 99, // off-diff causal regression
          start_line: 0,
          side: 'RIGHT',
          title: 'Caller crashes due to changed behavior',
          description: 'Broken by line 12 change.',
          suggestion: '',
        },
      ],
    },
  ];

  // Change-Focused diff mode (default): drops pre_existing, untouched P2 context line, and P3 nitpick;
  // keeps changed-line P1 and off-diff P0 causal regression.
  const diffMode = consolidateFindings(mixedResults, { mode: 'diff', diffText: DIFF });
  assert.equal(diffMode.counts.total, 2);
  assert.equal(diffMode.counts.P0, 1);
  assert.equal(diffMode.counts.P1, 1);
  assert.equal(diffMode.counts.P2, 0);
  assert.equal(diffMode.counts.P3, 0);
  assert.equal(diffMode.filtered.preExisting, 1);
  assert.equal(diffMode.filtered.outOfDiffScope, 1);
  assert.equal(diffMode.filtered.p3Suppressed, 1);

  // Opt-in --include-p3 in diff mode keeps P3 on changed line, still drops pre_existing & untouched context P2
  const diffWithP3 = consolidateFindings(mixedResults, {
    mode: 'diff',
    diffText: DIFF,
    includeP3: true,
  });
  assert.equal(diffWithP3.counts.total, 3);
  assert.equal(diffWithP3.counts.P3, 1);

  // Codebase Audit mode (--all): keeps ALL 5 (including pre_existing and P3!)
  const auditMode = consolidateFindings(mixedResults, { mode: 'full' });
  assert.equal(auditMode.counts.total, 5);
  assert.equal(auditMode.counts.P3, 1);
});

test('renderMarkdownReport omits empty severity sections and exceedsFailThreshold works', () => {
  const consolidated = consolidateFindings([
    {
      reviewer: 'performance',
      summary: 'One P2',
      findings: [
        {
          severity: 'P2',
          confidence: 82,
          category: 'Caching',
          path: 'src/app.ts',
          line: 11,
          start_line: 0,
          side: 'RIGHT',
          title: 'Missing cache',
          description: 'Repeated static query.',
          suggestion: '',
        },
      ],
    },
  ]);

  assert.equal(consolidated.suggestedEvent, 'COMMENT');
  assert.equal(exceedsFailThreshold(consolidated.counts, 'P0'), false);
  assert.equal(exceedsFailThreshold(consolidated.counts, 'P1'), false);
  assert.equal(exceedsFailThreshold(consolidated.counts, 'P2'), true);
  assert.equal(exceedsFailThreshold(consolidated.counts, 'P3'), true);

  const md = renderMarkdownReport({
    title: 'Local Review',
    metadata: [['Branch', 'feat/test']],
    consolidated,
    reviewerErrors: [{ reviewer: 'boundary', message: 'timeout' }],
    includeSuggestedEvent: true,
  });

  assert.doesNotMatch(md, /Critical \(P0\)/);
  assert.match(md, /Medium \(P2\)/);
  assert.match(md, /Reviewer Warnings/);
  assert.match(md, /Suggested GitHub event.*`COMMENT`/);
});
