import { DEFAULT_MODELS } from '../constants.mjs';
import { runAnthropic } from './anthropic.mjs';
import { runAgyCli, runClaudeCli, runCodexCli } from './cli.mjs';
import { runGemini } from './gemini.mjs';
import { runOpenAi, runOpenAiCompat } from './openai.mjs';
import { isCommandOnPath } from './utils.mjs';

export const PROVIDERS = {
  gemini: {
    id: 'gemini',
    kind: 'api',
    defaultModel: DEFAULT_MODELS.gemini,
    description: 'Google Gemini REST API (GEMINI_API_KEY / GOOGLE_API_KEY)',
    run: runGemini,
    isAvailable: (env = process.env) => Boolean(env.GEMINI_API_KEY || env.GOOGLE_API_KEY),
  },
  openai: {
    id: 'openai',
    kind: 'api',
    defaultModel: DEFAULT_MODELS.openai,
    description: 'OpenAI Responses API (OPENAI_API_KEY)',
    run: runOpenAi,
    isAvailable: (env = process.env) => Boolean(env.OPENAI_API_KEY),
  },
  'openai-compat': {
    id: 'openai-compat',
    kind: 'api',
    defaultModel: DEFAULT_MODELS['openai-compat'],
    description: 'OpenAI Chat Completions compatible endpoint (OPENAI_BASE_URL)',
    run: runOpenAiCompat,
    isAvailable: (env = process.env) => Boolean(env.OPENAI_BASE_URL),
  },
  anthropic: {
    id: 'anthropic',
    kind: 'api',
    defaultModel: DEFAULT_MODELS.anthropic,
    description: 'Anthropic Messages API (ANTHROPIC_API_KEY)',
    run: runAnthropic,
    isAvailable: (env = process.env) => Boolean(env.ANTHROPIC_API_KEY),
  },
  agy: {
    id: 'agy',
    kind: 'cli',
    defaultModel: DEFAULT_MODELS.agy,
    description: 'Google Antigravity CLI (`agy --print`)',
    run: runAgyCli,
    isAvailable: (env = process.env) => isCommandOnPath('agy', env),
  },
  codex: {
    id: 'codex',
    kind: 'cli',
    defaultModel: DEFAULT_MODELS.codex,
    description: 'OpenAI Codex CLI (`codex exec`)',
    run: runCodexCli,
    isAvailable: (env = process.env) => isCommandOnPath('codex', env),
  },
  claude: {
    id: 'claude',
    kind: 'cli',
    defaultModel: DEFAULT_MODELS.claude,
    description: 'Claude Code CLI (`claude -p`)',
    run: runClaudeCli,
    isAvailable: (env = process.env) => isCommandOnPath('claude', env),
  },
};

const AUTO_ORDER = ['gemini', 'openai', 'anthropic', 'agy', 'codex', 'claude', 'openai-compat'];

export function detectProviders(env = process.env) {
  return Object.values(PROVIDERS).map((p) => ({
    id: p.id,
    kind: p.kind,
    defaultModel: p.defaultModel,
    description: p.description,
    available: p.isAvailable(env),
  }));
}

export function resolveProvider(requested = 'auto', env = process.env) {
  const name = String(requested || env.AI_REVIEW_PROVIDER || 'auto')
    .toLowerCase()
    .trim();

  if (name === 'auto') {
    for (const id of AUTO_ORDER) {
      if (PROVIDERS[id].isAvailable(env)) {
        return PROVIDERS[id];
      }
    }
    throw new Error(
      'No AI provider credentials or local coding CLI detected. Set GEMINI_API_KEY, OPENAI_API_KEY, or ANTHROPIC_API_KEY, or install agy / codex / claude.',
    );
  }

  const provider = PROVIDERS[name];
  if (!provider) {
    throw new Error(
      `Unknown provider '${requested}'. Available providers: ${Object.keys(PROVIDERS).join(', ')}, auto`,
    );
  }
  return provider;
}
