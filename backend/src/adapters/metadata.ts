import { z } from 'zod';
import { ApiError } from '../model.js';

// Only the site-configured bridge and the providers' fixed metadata endpoints use this client.
const maxBytes = 4 * 1024 * 1024;
export const browserAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/133.0.0.0 Safari/537.36';
export const remoteId = z.union([z.string().min(1).max(512), z.int()]).transform(String);
export const modified = z.union([z.string(), z.number()]).nullish().transform(value => String(value ?? ''));
export const fileSize = z.coerce.number().int().nonnegative().default(0);

interface RequestOptions {
  headers?: Record<string, string>;
  params?: Record<string, string>;
  body?: unknown;
  form?: Record<string, string>;
  html?: boolean;
}

export async function readMetadata(endpoint: string, options: RequestOptions = {}) {
  const url = new URL(endpoint);
  for (const [key, value] of Object.entries(options.params ?? {})) url.searchParams.set(key, value);
  const headers = new Headers({ 'user-agent': browserAgent, ...options.headers });
  let body: string | undefined;
  if (options.form) {
    headers.set('content-type', 'application/x-www-form-urlencoded');
    body = new URLSearchParams(options.form).toString();
  } else if (options.body !== undefined) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(options.body);
  }
  const response = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
  const isText = type === 'application/json' || type.startsWith('application/') && type.endsWith('+json')
    || type === 'text/plain' || type === 'text/javascript' || (options.html && type === 'text/html');
  if (!response.ok || !isText || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw new ApiError(502, '网盘未返回有效的目录或播放信息');
  }
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new ApiError(502, '网盘元数据超过大小限制');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function readJson<T extends z.ZodType>(endpoint: string, schema: T, options: RequestOptions): Promise<z.output<T>> {
  const text = await readMetadata(endpoint, options);
  // Some providers encode 64-bit file IDs as JSON numbers. Preserve the exact digits on Node 22.
  const parsed = JSON.parse(text, (_key: string, value: unknown, context?: { source?: string }) => {
    if (typeof value === 'number' && !Number.isSafeInteger(value) && context?.source?.match(/^\d+$/)) {
      return context.source;
    }
    return value;
  });
  return schema.parse(parsed);
}

export function bearer(token?: string): Record<string, string> {
  return token ? { Authorization: `Bearer ${token.replace(/^Bearer\s+/i, '')}` } : {};
}
