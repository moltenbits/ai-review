import { DEFAULT_MODELS, DEFAULT_TIMEOUT_MS } from '../constants.mjs';
import { extractJsonObject, fetchJsonWithRetry, stripMetaKeywords } from './utils.mjs';

const OPENAI_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh']);

function extractResponsesText(data) {
  if (typeof data?.output_text === 'string' && data.output_text.trim()) {
    return data.output_text;
  }
  if (Array.isArray(data?.output)) {
    const texts = [];
    for (const item of data.output) {
      if (!Array.isArray(item?.content)) continue;
      for (const part of item.content) {
        if (typeof part?.text === 'string') {
          texts.push(part.text);
        }
      }
    }
    if (texts.length > 0) return texts.join('\n');
  }
  return '';
}

/**
 * OpenAI Responses API adapter (default model: gpt-6.3-astra).
 */
export async function runOpenAi({
  systemPrompt,
  userPrompt,
  schema,
  model = DEFAULT_MODELS.openai,
  effort = '',
  baseUrl = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
  apiKey = process.env.OPENAI_API_KEY || '',
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
}) {
  if (!apiKey) {
    throw new Error(
      'OpenAI API key not configured. Set OPENAI_API_KEY, or use `--provider codex` for local Codex CLI auth.',
    );
  }

  const normalizedBase = baseUrl.replace(/\/+$/, '');
  const url = `${normalizedBase}/responses`;

  const body = {
    model,
    instructions: systemPrompt,
    input: userPrompt,
    text: {
      format: {
        type: 'json_schema',
        name: 'reviewer_output',
        strict: true,
        schema: stripMetaKeywords(schema),
      },
    },
  };

  if (effort) {
    const lower = String(effort).toLowerCase();
    if (!OPENAI_EFFORTS.has(lower)) {
      throw new Error(
        `Invalid OpenAI reasoning effort '${effort}' (expected low, medium, high, or xhigh)`,
      );
    }
    body.reasoning = { effort: lower };
  }

  const data = await fetchJsonWithRetry(
    url,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    },
    { timeoutMs, fetchImpl },
  );

  const text = extractResponsesText(data);
  if (!text) {
    throw new Error(`OpenAI (${model}) returned an empty response`);
  }
  return extractJsonObject(text);
}

/**
 * OpenAI Chat Completions compatible adapter (OpenRouter, Ollama, LiteLLM, vLLM, Azure).
 */
export async function runOpenAiCompat({
  systemPrompt,
  userPrompt,
  schema,
  model = process.env.OPENAI_MODEL || DEFAULT_MODELS['openai-compat'],
  effort = '',
  baseUrl = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
  apiKey = process.env.OPENAI_API_KEY || '',
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
}) {
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  const url = `${normalizedBase}/chat/completions`;

  const headers = { 'content-type': 'application/json' };
  if (apiKey) {
    headers.authorization = `Bearer ${apiKey}`;
  }

  const body = {
    model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'reviewer_output',
        strict: true,
        schema: stripMetaKeywords(schema),
      },
    },
  };

  if (effort) {
    body.reasoning_effort = String(effort).toLowerCase();
  }

  const data = await fetchJsonWithRetry(
    url,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    },
    { timeoutMs, fetchImpl },
  );

  const content = data?.choices?.[0]?.message?.content;
  const text = Array.isArray(content)
    ? content.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('\n')
    : content;
  if (!text) {
    throw new Error(`OpenAI-compatible endpoint (${model}) returned an empty response`);
  }
  return extractJsonObject(text);
}
