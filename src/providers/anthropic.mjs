import { DEFAULT_MODELS, DEFAULT_TIMEOUT_MS } from '../constants.mjs';
import { extractJsonObject, fetchJsonWithRetry, stripMetaKeywords } from './utils.mjs';

export async function runAnthropic({
  systemPrompt,
  userPrompt,
  schema,
  model = DEFAULT_MODELS.anthropic,
  baseUrl = process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com',
  apiKey = process.env.ANTHROPIC_API_KEY || '',
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
}) {
  if (!apiKey) {
    throw new Error(
      'Anthropic API key not configured. Set ANTHROPIC_API_KEY, or use `--provider claude` for local Claude CLI auth.',
    );
  }

  const normalizedBase = baseUrl.replace(/\/+$/, '');
  const url = `${normalizedBase}/v1/messages`;

  const body = {
    model,
    max_tokens: 8192,
    system: systemPrompt,
    messages: [{ role: 'user', content: userPrompt }],
    tools: [
      {
        name: 'submit_review',
        description: 'Submit the structured code review findings.',
        input_schema: stripMetaKeywords(schema),
      },
    ],
    tool_choice: { type: 'tool', name: 'submit_review' },
  };

  const data = await fetchJsonWithRetry(
    url,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    },
    { timeoutMs, fetchImpl },
  );

  const blocks = Array.isArray(data?.content) ? data.content : [];
  const toolUse = blocks.find((b) => b?.type === 'tool_use' && b?.name === 'submit_review');
  if (toolUse?.input && typeof toolUse.input === 'object') {
    return toolUse.input;
  }

  const text = blocks
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
  return extractJsonObject(text);
}
