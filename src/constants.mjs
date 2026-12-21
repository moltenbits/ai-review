import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');
export const CORE_DIR = path.join(ROOT_DIR, 'core');
export const RUBRIC_PATH = path.join(CORE_DIR, 'rubric.md');
export const REVIEWERS_DIR = path.join(CORE_DIR, 'reviewers');
export const SCHEMA_PATH = path.join(CORE_DIR, 'schemas', 'reviewer-output.schema.json');

export const PKG_VERSION = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'),
).version;

export const SEVERITIES = ['P0', 'P1', 'P2', 'P3'];

export const SEVERITY_RANK = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

export const SEVERITY_LABELS = {
  P0: 'Critical (P0) — Must Fix',
  P1: 'High (P1) — Should Fix',
  P2: 'Medium (P2) — Consider Fixing',
  P3: 'Low (P3) — Optional',
};

export const REVIEWERS = [
  { id: 'solid', title: 'SOLID & Architecture' },
  { id: 'security', title: 'Security' },
  { id: 'performance', title: 'Performance' },
  { id: 'error-handling', title: 'Error Handling' },
  { id: 'boundary', title: 'Boundary Conditions' },
];

export const REVIEWER_BY_ID = Object.fromEntries(REVIEWERS.map((r) => [r.id, r]));

export const DEFAULT_MODELS = {
  gemini: 'gemini-4-neon',
  openai: 'gpt-6.3-astra',
  'openai-compat': 'gpt-6.3-astra',
  anthropic: 'claude-sonnet-4-6',
  agy: 'gemini-4-neon-high',
  codex: 'gpt-6.3-astra',
  claude: 'sonnet',
};

export const DEFAULT_MIN_CONFIDENCE = 80;
export const DEFAULT_CONCURRENCY = 5;
export const DEFAULT_TIMEOUT_MS = 180_000;
