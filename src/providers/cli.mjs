import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_MODELS, DEFAULT_TIMEOUT_MS, SCHEMA_PATH } from '../constants.mjs';
import { execCommand, extractJsonObject } from './utils.mjs';

const INLINE_ARG_LIMIT = 60_000;

function unwrapCliPayload(raw) {
  const parsed = extractJsonObject(raw);
  if (parsed.structured_output && typeof parsed.structured_output === 'object') {
    return parsed.structured_output;
  }
  if (typeof parsed.result === 'string') {
    return extractJsonObject(parsed.result);
  }
  if (parsed.result && typeof parsed.result === 'object') {
    return parsed.result;
  }
  if (typeof parsed.response === 'string') {
    return extractJsonObject(parsed.response);
  }
  if (parsed.response && typeof parsed.response === 'object') {
    return parsed.response;
  }
  return parsed;
}

/**
 * Run a reviewer via Google Antigravity CLI (`agy --print`).
 */
export async function runAgyCli({
  systemPrompt,
  userPrompt,
  model = DEFAULT_MODELS.agy,
  effort = '',
  cwd = process.cwd(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
  execImpl = execCommand,
}) {
  const combinedPrompt = `${systemPrompt}\n\n---\n\n${userPrompt}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-review-agy-'));
  try {
    const args = [
      '--print',
      '--model',
      model,
      '--output-format',
      'json',
      '--json-schema',
      SCHEMA_PATH,
      '--sandbox',
    ];
    if (effort) {
      args.push('--effort', String(effort).toLowerCase());
    }

    if (Buffer.byteLength(combinedPrompt, 'utf8') > INLINE_ARG_LIMIT) {
      const promptFile = path.join(tmpDir, 'review-prompt.md');
      fs.writeFileSync(promptFile, combinedPrompt, 'utf8');
      args.push('--add-dir', tmpDir);
      args.push(
        `Read the complete review instructions and code context in ${promptFile} and output ONLY the final JSON object conforming to the JSON schema.`,
      );
    } else {
      args.push(combinedPrompt);
    }

    const res = await execImpl('agy', args, { cwd, timeoutMs });
    if (res.code !== 0) {
      throw new Error(`agy CLI failed (exit ${res.code}): ${(res.stderr || res.stdout).trim()}`);
    }
    return unwrapCliPayload(res.stdout);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Run a reviewer via OpenAI Codex CLI (`codex exec --sandbox read-only`).
 */
export async function runCodexCli({
  systemPrompt,
  userPrompt,
  model = DEFAULT_MODELS.codex,
  cwd = process.cwd(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
  execImpl = execCommand,
}) {
  const combinedPrompt = `${systemPrompt}\n\n---\n\n${userPrompt}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-review-codex-'));
  const outFile = path.join(tmpDir, 'last-message.json');
  try {
    const args = [
      'exec',
      '--model',
      model,
      '--sandbox',
      'read-only',
      '--ephemeral',
      '--output-schema',
      SCHEMA_PATH,
      '--output-last-message',
      outFile,
      '-',
    ];
    const res = await execImpl('codex', args, {
      cwd,
      stdin: combinedPrompt,
      timeoutMs,
    });
    if (res.code !== 0) {
      throw new Error(`codex exec failed (exit ${res.code}): ${(res.stderr || res.stdout).trim()}`);
    }
    const content = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : res.stdout;
    return extractJsonObject(content);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Run a reviewer via Claude Code CLI (`claude -p`).
 */
export async function runClaudeCli({
  systemPrompt,
  userPrompt,
  schema,
  model = DEFAULT_MODELS.claude,
  cwd = process.cwd(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
  execImpl = execCommand,
}) {
  const args = [
    '-p',
    '--output-format',
    'json',
    '--json-schema',
    JSON.stringify(schema),
    '--system-prompt',
    systemPrompt,
  ];
  if (model) {
    args.push('--model', model);
  }

  const res = await execImpl('claude', args, {
    cwd,
    stdin: userPrompt,
    timeoutMs,
  });
  if (res.code !== 0) {
    throw new Error(`claude CLI failed (exit ${res.code}): ${(res.stderr || res.stdout).trim()}`);
  }
  return unwrapCliPayload(res.stdout);
}
