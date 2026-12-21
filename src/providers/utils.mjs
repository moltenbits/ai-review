import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_TIMEOUT_MS } from '../constants.mjs';

/**
 * Execute a binary with explicit argument array (never shell-interpolated).
 */
export function execCommand(
  cmd,
  args = [],
  { cwd = process.cwd(), stdin = null, timeoutMs = DEFAULT_TIMEOUT_MS, env = process.env } = {},
) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const stdoutChunks = [];
    const stderrChunks = [];
    let settled = false;
    let killTimer = null;

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            if (settled) return;
            settled = true;
            child.kill('SIGTERM');
            killTimer = setTimeout(() => {
              try {
                child.kill('SIGKILL');
              } catch {
                // Process already exited
              }
            }, 3000);
            killTimer.unref?.();
            reject(new Error(`Command '${cmd}' timed out after ${timeoutMs}ms`));
          }, timeoutMs)
        : null;

    child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk) => stderrChunks.push(chunk));

    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (settled) return;
      settled = true;
      reject(new Error(`Failed to spawn '${cmd}': ${err.message}`, { cause: err }));
    });

    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (settled) return;
      settled = true;
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      });
    });

    if (stdin !== null && stdin !== undefined) {
      child.stdin.write(stdin);
    }
    child.stdin.end();
  });
}

/**
 * Check if an executable exists on PATH without spawning a subprocess.
 */
export function isCommandOnPath(bin, env = process.env) {
  if (!bin) return false;
  const pathEnv = env.PATH || '';
  const exts = process.platform === 'win32' ? (env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, `${bin}${ext}`);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        if (fs.statSync(candidate).isFile()) return true;
      } catch {
        // Not executable here
      }
    }
  }
  return false;
}

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Perform an HTTP JSON request with timeout and bounded retries on transient 429/5xx.
 */
export async function fetchJsonWithRetry(
  url,
  init,
  { timeoutMs = DEFAULT_TIMEOUT_MS, maxRetries = 2, fetchImpl = globalThis.fetch } = {},
) {
  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const res = await fetchImpl(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });

      const rawText = await res.text();
      if (!res.ok) {
        const snippet = rawText.slice(0, 400).replace(/\s+/g, ' ').trim();
        const err = new Error(`HTTP ${res.status} from ${new URL(url).host}: ${snippet}`);
        err.status = res.status;

        if (RETRYABLE_STATUSES.has(res.status) && attempt < maxRetries) {
          const retryAfter = Number.parseFloat(res.headers?.get?.('retry-after') ?? '');
          const delayMs = Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter * 1000, 10_000)
            : 500 * 2 ** attempt;
          lastError = err;
          await sleep(delayMs);
          continue;
        }
        throw err;
      }

      try {
        return JSON.parse(rawText);
      } catch (parseErr) {
        throw new Error(`Invalid JSON response from ${new URL(url).host}: ${rawText.slice(0, 200)}`, {
          cause: parseErr,
        });
      }
    } catch (err) {
      lastError = err;
      const isNetworkOrTimeout = !err.status;
      if (isNetworkOrTimeout && attempt < maxRetries) {
        await sleep(500 * 2 ** attempt);
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

/**
 * Extract a JSON object from raw model output (handles plain JSON, fenced
 * markdown JSON blocks, or prose wrapping a JSON object).
 */
export function extractJsonObject(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw;
  }
  const text = String(raw ?? '').trim();
  if (!text) {
    throw new Error('Model returned empty output (expected JSON object)');
  }

  // 1. Direct parse
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // Fall through
  }

  // 2. Markdown ```json ... ``` fence
  const fenceMatch = /```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/i.exec(text);
  if (fenceMatch) {
    try {
      const parsed = JSON.parse(fenceMatch[1].trim());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // Fall through
    }
  }

  // 3. Balanced top-level {...} scan
  const start = text.indexOf('{');
  if (start !== -1) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          const slice = text.slice(start, i + 1);
          const parsed = JSON.parse(slice);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed;
          }
          break;
        }
      }
    }
  }

  throw new Error(`Could not parse a JSON object from model output: ${text.slice(0, 200)}`);
}

/**
 * Strip JSON Schema meta-keywords not accepted by some REST API validators.
 */
export function stripMetaKeywords(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  const copy = { ...schema };
  delete copy.$schema;
  delete copy.title;
  return copy;
}
