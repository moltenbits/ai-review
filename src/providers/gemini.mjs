import { DEFAULT_MODELS, DEFAULT_TIMEOUT_MS } from '../constants.mjs';
import { extractJsonObject, fetchJsonWithRetry, stripMetaKeywords } from './utils.mjs';

const GEMINI_THINKING_LEVELS = {
  low: 'LOW',
  medium: 'MEDIUM',
  high: 'HIGH',
  xhigh: 'XHIGH',
};

export async function runGemini({
  systemPrompt,
  userPrompt,
  schema,
  model = DEFAULT_MODELS.gemini,
  effort = '',
  baseUrl = process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com',
  apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '',
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
}) {
  if (!apiKey) {
    throw new Error(
      'Gemini API key not configured. Set GEMINI_API_KEY (or GOOGLE_API_KEY), or use `--provider agy` for local Antigravity CLI auth.',
    );
  }

  const normalizedBase = baseUrl.replace(/\/+$/, '');
  const url = `${normalizedBase}/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const generationConfig = {
    responseMimeType: 'application/json',
    responseJsonSchema: stripMetaKeywords(schema),
  };

  if (effort) {
    const level = GEMINI_THINKING_LEVELS[String(effort).toLowerCase()];
    if (!level) {
      throw new Error(
        `Invalid Gemini thinking effort '${effort}' (expected low, medium, high, or xhigh)`,
      );
    }
    generationConfig.thinkingConfig = { thinkingLevel: level };
  }

  const body = {
    systemInstruction: {
      parts: [{ text: systemPrompt }],
    },
    contents: [
      {
        role: 'user',
        parts: [{ text: userPrompt }],
      },
    ],
    generationConfig,
  };

  const data = await fetchJsonWithRetry(
    url,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
    },
    { timeoutMs, fetchImpl },
  );

  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts) || parts.length === 0) {
    const reason = data?.candidates?.[0]?.finishReason || data?.promptFeedback?.blockReason || 'empty response';
    throw new Error(`Gemini (${model}) returned no content (${reason})`);
  }

  const text = parts
    .filter((p) => typeof p?.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('\n')
    .trim();

  return extractJsonObject(text);
}
