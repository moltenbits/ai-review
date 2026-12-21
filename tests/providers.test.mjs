import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { runAnthropic } from '../src/providers/anthropic.mjs';
import { runAgyCli, runClaudeCli, runCodexCli } from '../src/providers/cli.mjs';
import { runGemini } from '../src/providers/gemini.mjs';
import { resolveProvider } from '../src/providers/index.mjs';
import { runOpenAi, runOpenAiCompat } from '../src/providers/openai.mjs';
import { extractJsonObject } from '../src/providers/utils.mjs';

const MINIMAL_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'ReviewerOutput',
  type: 'object',
  additionalProperties: false,
  required: ['reviewer', 'summary', 'findings'],
  properties: {
    reviewer: { type: 'string' },
    summary: { type: 'string' },
    findings: { type: 'array', items: { type: 'object' } },
  },
};

const SAMPLE_RESULT = { reviewer: 'security', summary: 'All clear.', findings: [] };

test('extractJsonObject parses plain, fenced, and prose-wrapped JSON', () => {
  assert.deepEqual(extractJsonObject(JSON.stringify(SAMPLE_RESULT)), SAMPLE_RESULT);
  assert.deepEqual(
    extractJsonObject(`Here is the output:\n\`\`\`json\n${JSON.stringify(SAMPLE_RESULT)}\n\`\`\``),
    SAMPLE_RESULT,
  );
  assert.deepEqual(
    extractJsonObject(`Preamble text ${JSON.stringify(SAMPLE_RESULT)} trailing text`),
    SAMPLE_RESULT,
  );
  assert.throws(() => extractJsonObject('no json here'));
});

test('runGemini sends x-goog-api-key header, strips $schema, ignores thought parts, and retries 503', async () => {
  let calls = 0;
  let capturedUrl = '';
  let capturedHeaders = null;
  let capturedBody = null;

  const mockFetch = async (url, init) => {
    calls += 1;
    capturedUrl = url;
    capturedHeaders = init.headers;
    capturedBody = JSON.parse(init.body);
    if (calls === 1) {
      return new Response('overloaded', { status: 503 });
    }
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                { thought: true, text: 'internal reasoning' },
                { text: JSON.stringify(SAMPLE_RESULT) },
              ],
            },
          },
        ],
      }),
      { status: 200 },
    );
  };

  const out = await runGemini({
    systemPrompt: 'sys',
    userPrompt: 'usr',
    schema: MINIMAL_SCHEMA,
    model: 'gemini-4-neon',
    effort: 'high',
    apiKey: 'secret-gemini-key',
    fetchImpl: mockFetch,
  });

  assert.equal(calls, 2);
  assert.match(capturedUrl, /\/v1beta\/models\/gemini-4-neon:generateContent$/);
  assert.doesNotMatch(capturedUrl, /secret-gemini-key/);
  assert.equal(capturedHeaders['x-goog-api-key'], 'secret-gemini-key');
  assert.equal(capturedBody.generationConfig.responseMimeType, 'application/json');
  assert.equal(capturedBody.generationConfig.responseJsonSchema.$schema, undefined);
  assert.equal(capturedBody.generationConfig.thinkingConfig.thinkingLevel, 'HIGH');
  assert.deepEqual(out, SAMPLE_RESULT);
});

test('runOpenAi calls Responses API with gpt-6.3-astra and strict json_schema', async () => {
  let capturedUrl = '';
  let capturedBody = null;

  const mockFetch = async (url, init) => {
    capturedUrl = url;
    capturedBody = JSON.parse(init.body);
    return new Response(
      JSON.stringify({
        output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(SAMPLE_RESULT) }] }],
      }),
      { status: 200 },
    );
  };

  const out = await runOpenAi({
    systemPrompt: 'sys',
    userPrompt: 'usr',
    schema: MINIMAL_SCHEMA,
    model: 'gpt-6.3-astra',
    effort: 'medium',
    apiKey: 'sk-test',
    fetchImpl: mockFetch,
  });

  assert.match(capturedUrl, /\/v1\/responses$/);
  assert.equal(capturedBody.model, 'gpt-6.3-astra');
  assert.equal(capturedBody.text.format.type, 'json_schema');
  assert.equal(capturedBody.text.format.strict, true);
  assert.equal(capturedBody.reasoning.effort, 'medium');
  assert.deepEqual(out, SAMPLE_RESULT);
});

test('runOpenAiCompat calls Chat Completions API', async () => {
  let capturedUrl = '';
  const mockFetch = async (url) => {
    capturedUrl = url;
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(SAMPLE_RESULT) } }],
      }),
      { status: 200 },
    );
  };

  const out = await runOpenAiCompat({
    systemPrompt: 'sys',
    userPrompt: 'usr',
    schema: MINIMAL_SCHEMA,
    baseUrl: 'http://localhost:11434/v1',
    model: 'local-coder',
    fetchImpl: mockFetch,
  });

  assert.equal(capturedUrl, 'http://localhost:11434/v1/chat/completions');
  assert.deepEqual(out, SAMPLE_RESULT);
});

test('runAnthropic extracts submit_review tool_use input', async () => {
  const mockFetch = async () =>
    new Response(
      JSON.stringify({
        content: [{ type: 'tool_use', name: 'submit_review', input: SAMPLE_RESULT }],
      }),
      { status: 200 },
    );

  const out = await runAnthropic({
    systemPrompt: 'sys',
    userPrompt: 'usr',
    schema: MINIMAL_SCHEMA,
    apiKey: 'ant-key',
    fetchImpl: mockFetch,
  });
  assert.deepEqual(out, SAMPLE_RESULT);
});

test('CLI provider wrappers invoke agy, codex, and claude with safe non-interactive flags', async () => {
  let agyCall = null;
  const agyOut = await runAgyCli({
    systemPrompt: 'sys',
    userPrompt: 'usr',
    model: 'gemini-4-neon-high',
    effort: 'high',
    execImpl: async (cmd, args) => {
      agyCall = { cmd, args };
      return { code: 0, stdout: JSON.stringify({ result: JSON.stringify(SAMPLE_RESULT) }), stderr: '' };
    },
  });
  assert.equal(agyCall.cmd, 'agy');
  assert.ok(agyCall.args.includes('--print'));
  assert.ok(agyCall.args.includes('--sandbox'));
  assert.ok(agyCall.args.includes('--json-schema'));
  assert.deepEqual(agyOut, SAMPLE_RESULT);

  let codexCall = null;
  const codexOut = await runCodexCli({
    systemPrompt: 'sys',
    userPrompt: 'usr',
    model: 'gpt-6.3-astra',
    execImpl: async (cmd, args, opts) => {
      codexCall = { cmd, args, stdin: opts.stdin };
      const outIdx = args.indexOf('--output-last-message');
      fs.writeFileSync(args[outIdx + 1], JSON.stringify(SAMPLE_RESULT), 'utf8');
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(codexCall.cmd, 'codex');
  assert.equal(codexCall.args[0], 'exec');
  assert.ok(codexCall.args.includes('read-only'));
  assert.ok(codexCall.args.includes('--ephemeral'));
  assert.match(codexCall.stdin, /sys/);
  assert.deepEqual(codexOut, SAMPLE_RESULT);

  let claudeCall = null;
  const claudeOut = await runClaudeCli({
    systemPrompt: 'sys',
    userPrompt: 'usr',
    schema: MINIMAL_SCHEMA,
    execImpl: async (cmd, args) => {
      claudeCall = { cmd, args };
      return { code: 0, stdout: JSON.stringify({ structured_output: SAMPLE_RESULT }), stderr: '' };
    },
  });
  assert.equal(claudeCall.cmd, 'claude');
  assert.ok(claudeCall.args.includes('-p'));
  assert.deepEqual(claudeOut, SAMPLE_RESULT);
});

test('resolveProvider picks auto provider from env and rejects unknown names', () => {
  assert.equal(resolveProvider('auto', { GEMINI_API_KEY: 'k', PATH: '' }).id, 'gemini');
  assert.equal(resolveProvider('auto', { OPENAI_API_KEY: 'k', PATH: '' }).id, 'openai');
  assert.throws(() => resolveProvider('unknown-provider', {}));
});
