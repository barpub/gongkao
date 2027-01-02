import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import dns from 'node:dns/promises';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import ipaddr from 'ipaddr.js';
import type { Request, Response } from 'express';
import type { Adapters } from './adapters/index.js';
import { browserAgent } from './adapters/metadata.js';
import { providerHost, providers, type M3u8Playlist, type StreamTarget } from './adapters/share.js';
import type { RuntimeCloudConfig } from './cloud-config.js';
import { type DeepLinkResolver, folderOfFilePath } from './deep-link.js';
import { buildProviderDeepLink } from './handout-matcher.js';
import { ApiError, byId, bySource, findEpisode, sha256, type CatalogEntry, type RemoteFile } from './model.js';
import type { JsonStore } from './store.js';
import type { BaiduM3u8Quality, CloudProvider, StreamInfo, StreamQualityOption } from './types.js';

const ALLOWED_M3U8_QUALITIES = new Set<BaiduM3u8Quality>([
  'M3U8_AUTO_360',
  'M3U8_AUTO_480',
  'M3U8_AUTO_720',
  'M3U8_AUTO_1080',
  'M3U8_FLV_264_480',
]);

function parseRequestedQuality(raw: unknown): BaiduM3u8Quality | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().toUpperCase();
  if (trimmed === '360' || trimmed === '360P') return 'M3U8_AUTO_360';
  if (trimmed === '480' || trimmed === '480P') return 'M3U8_AUTO_480';
  if (trimmed === '720' || trimmed === '720P') return 'M3U8_AUTO_720';
  if (trimmed === '1080' || trimmed === '1080P') return 'M3U8_AUTO_1080';
  return ALLOWED_M3U8_QUALITIES.has(trimmed as BaiduM3u8Quality) ? (trimmed as BaiduM3u8Quality) : undefined;
}

const maxRedirects = 4;
const linkLifetime = 60;
const m3u8Lifetime = 300;
const segTokenTtlMs = 6 * 3600_000; // 6 hours so 3h+ lectures never expire mid-watch
const maxConcurrentStreamsPerIp = 6;
const streamRateWindowMs = 60_000;
const maxStreamRequestsPerMin = 1800;
const gzipAsync = promisify(gzip);
const segCacheMaxBytes = 12 * 1024 * 1024;
const segCacheTtlMs = 120_000;
const segPrefetchAhead = 2;
const segMaxPrefetchConcurrent = 2;
const segMaxSingleBytes = 6 * 1024 * 1024;
const dnsCacheTtlMs = 60_000;
const goodIpTtlMs = 5 * 60_000;
const deny = () => new ApiError(403, '禁止访问未授权的播放地址');

const hlsHttpsAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 30_000, maxSockets: 24, maxFreeSockets: 12 });
const hlsHttpAgent = new http.Agent({ keepAlive: true, keepAliveMsecs: 30_000, maxSockets: 24, maxFreeSockets: 12 });
const dnsCache = new Map<string, { addresses: Array<{ address: string; family: number }>; expiresAt: number }>();
const goodIpCache = new Map<string, { address: string; family: number; expiresAt: number }>();

function fileVersion(entry: CatalogEntry, file: RemoteFile) {
  return sha256(`${entry.source.provider}|${entry.source.shareUrl}|${file.id}|${file.size}|${file.modifiedAt}`).slice(0, 16);
}

export function checkDestination(value: string, allow: Set<string>): URL {
  const url = URL.parse(value);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password
    || /[\\\x00-\x1f]/.test(value)) throw deny();
  const host = url.hostname;
  const ip = host.replace(/^\[|\]$/g, '');
  if (isIP(ip) && !publicIp(ip)) throw deny();
  if (/^localhost$|\.(?:localhost|local|internal|lan)$|\.$/i.test(host)) throw deny();
  const trusted = !url.port && providers.some(provider => providerHost(provider, host));
  if (!trusted && !allow.has(url.host)) throw deny();
  return url;
}

function publicIp(address: string) {
  if (!isIP(address) || address === '168.63.129.16') return false;
  const ip = ipaddr.parse(address);
  if (ip.range() !== 'unicast') return false;
  return ip.kind() === 'ipv4' || ip.match(ipaddr.IPv6.parse('2000::'), 3);
}

async function resolvePublicAll(hostname: string, useCache = false): Promise<Array<{ address: string; family: number }>> {
  const host = hostname.replace(/^\[|\]$/g, '');
  const family = isIP(host);
  if (!family && useCache) {
    const cached = dnsCache.get(host);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.addresses;
    }
  }
  const addresses = family ? [{ address: host, family }] : await dns.lookup(host, { all: true });
  // Reject mixed public/private answers too. The exact approved addresses are pinned below.
  if (!addresses.length || addresses.some(result => !publicIp(result.address))) throw deny();
  const ipv4 = addresses.filter(result => result.family === 4);
  const ordered = ipv4.length ? [...ipv4, ...addresses.filter(r => r.family !== 4)] : addresses;
  if (!family && useCache) {
    if (dnsCache.size > 128) dnsCache.delete(dnsCache.keys().next().value!);
    dnsCache.set(host, { addresses: ordered, expiresAt: Date.now() + dnsCacheTtlMs });
  }
  return ordered;
}

function singleUpstreamRequest(
  url: URL,
  method: string,
  headers: http.OutgoingHttpHeaders,
  signal: AbortSignal,
  cand: { address: string; family: number },
  keepAlive: boolean,
  connectTimeoutMs: number,
) {
  const transport = url.protocol === 'https:' ? https : http;
  const agent = keepAlive ? (url.protocol === 'https:' ? hlsHttpsAgent : hlsHttpAgent) : false;
  return new Promise<IncomingMessage>((resolve, reject) => {
    // Keep the original hostname for TLS and Host, but connect only to the checked IP.
    const request = transport.request(url, {
      method,
      agent,
      headers,
      signal,
      family: cand.family,
      lookup: (_host, opts, callback) => {
        if (opts && typeof opts === 'object' && opts.all) {
          (callback as unknown as (err: null, addrs: Array<{ address: string; family: number }>) => void)(null, [cand]);
        } else {
          callback(null, cand.address, cand.family);
        }
      },
    });
    const deadline = setTimeout(() => request.destroy(new Error('网盘连接超时')), connectTimeoutMs).unref();
    request.once('close', () => clearTimeout(deadline));
    request.once('response', response => {
      clearTimeout(deadline);
      resolve(response);
    });
    // A timeout or client abort may still emit a request error after headers have arrived.
    request.on('error', reject);
    request.setTimeout(30_000, () => request.destroy(new Error('网盘读取超时')));
    request.end();
  });
}

async function upstreamRequest(
  url: URL,
  method: string,
  headers: http.OutgoingHttpHeaders,
  signal: AbortSignal,
  keepAlive = false,
) {
  const resolved = await resolvePublicAll(url.hostname, keepAlive);
  signal.throwIfAborted();
  const hostKey = url.hostname.toLowerCase();
  const candidates: Array<{ address: string; family: number }> = [];
  const seen = new Set<string>();
  const addCand = (c: { address: string; family: number }) => {
    if (!seen.has(c.address)) {
      seen.add(c.address);
      candidates.push(c);
    }
  };
  // Prefer a recently proven-healthy public IP for this exact CDN host (after fresh SSRF DNS check passed above!)
  const good = goodIpCache.get(hostKey);
  if (good && good.expiresAt > Date.now() && publicIp(good.address)) {
    addCand({ address: good.address, family: good.family });
  }
  for (const r of resolved) addCand(r);

  const maxAttempts = Math.min(candidates.length, 3);
  let lastErr: unknown;
  for (let i = 0; i < maxAttempts; i++) {
    signal.throwIfAborted();
    const cand = candidates[i];
    const hasMore = i + 1 < maxAttempts;
    // Fail fast (4.5s) on blackholed international CDN edge IPs when fallback IPs exist
    const timeoutMs = hasMore ? 4_500 : 15_000;
    try {
      const response = await singleUpstreamRequest(url, method, headers, signal, cand, keepAlive, timeoutMs);
      if (!isIP(hostKey)) {
        if (goodIpCache.size > 128) goodIpCache.delete(goodIpCache.keys().next().value!);
        goodIpCache.set(hostKey, { address: cand.address, family: cand.family, expiresAt: Date.now() + goodIpTtlMs });
      }
      return response;
    } catch (err) {
      lastErr = err;
      if (goodIpCache.get(hostKey)?.address === cand.address) goodIpCache.delete(hostKey);
      if (signal.aborted || !hasMore) throw err;
    }
  }
  throw lastErr;
}

async function openStream(
  target: StreamTarget,
  req: { method: string; headers: { range?: string } },
  signal: AbortSignal,
  allow: Set<string>,
  keepAlive = false,
) {
  const headers: http.OutgoingHttpHeaders = {
    'user-agent': target.userAgent || browserAgent, 'accept-encoding': 'identity',
  };
  if (target.referer) headers.referer = target.referer;
  if (target.cookie) headers.cookie = target.cookie;
  if (req.headers.range) headers.range = req.headers.range;
  let url = checkDestination(target.url, allow);
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const response = await upstreamRequest(url, req.method, headers, signal, keepAlive);
    if (![301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) return response;
    response.destroy();
    const location = response.headers.location;
    if (!location) break;
    const next = checkDestination(new URL(location, url).href, allow);
    if (next.origin !== url.origin) {
      delete headers.cookie;
      delete headers.referer;
      headers['user-agent'] = browserAgent;
    }
    url = next;
  }
  throw new ApiError(502, '网盘播放地址重定向无效');
}

interface ByteRequest {
  start?: number;
  end?: number;
}

function parseRange(range: string | undefined): ByteRequest | undefined {
  if (range === undefined) return;
  const parts = /^bytes=(\d{0,16})-(\d{0,16})$/i.exec(range);
  const start = parts?.[1] ? Number(parts[1]) : undefined;
  const end = parts?.[2] ? Number(parts[2]) : undefined;
  if ((!Number.isSafeInteger(start ?? 0) || !Number.isSafeInteger(end ?? 0))
      || (start === undefined && !end) || (start !== undefined && end !== undefined && start > end)) {
    throw new ApiError(416, '请请求单段有效的字节范围');
  }
  return { start, end };
}

function sliceBounds(request: ByteRequest, size: number) {
  const start = request.start ?? Math.max(0, size - request.end!);
  const end = request.start === undefined ? size - 1 : Math.min(request.end ?? size - 1, size - 1);
  return { start, end };
}

// A few CDNs ignore Range but send a reliable Content-Length. Stop reading as soon as
// the requested interval finishes and hold at most the current stream chunk in memory.
async function* sliceBody(body: IncomingMessage, start: number, end: number) {
  let offset = 0;
  for await (const chunk of body) {
    const next = offset + chunk.length;
    if (next > start) yield chunk.subarray(Math.max(0, start - offset), end - offset + 1);
    if (next > end) return;
    offset = next;
  }
  throw new Error('上游媒体流提前结束');
}

function applyResponseHeaders(upstream: IncomingMessage, res: Response, requested?: ByteRequest) {
  const { statusCode, headers } = upstream;
  if (statusCode === 416) {
    if (headers['content-range']) res.setHeader('Content-Range', headers['content-range']);
    throw new ApiError(416, '超出视频范围');
  }
  if (statusCode !== 200 && statusCode !== 206) throw new ApiError(502, '网盘拒绝播放请求');
  if (headers['content-encoding'] && headers['content-encoding'] !== 'identity') {
    throw new ApiError(502, '网盘返回了压缩的媒体数据');
  }
  if (statusCode === 206) {
    const range = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(headers['content-range'] ?? '');
    const length = headers['content-length'];
    if (!range || Number(range[1]) > Number(range[2])
        || (range[3] !== '*' && Number(range[2]) >= Number(range[3]))
        || (length && Number(length) !== Number(range[2]) - Number(range[1]) + 1)) {
      throw new ApiError(502, '网盘未提供有效的分段信息');
    }
    if (requested && range[3] !== '*') {
      const expected = sliceBounds(requested, Number(range[3]));
      if (Number(range[1]) !== expected.start || Number(range[2]) > expected.end) {
        throw new ApiError(502, '网盘分段与请求范围不匹配');
      }
    }
  }
  const mediaType = (headers['content-type'] || 'application/octet-stream').split(';')[0].trim();
  if (!/^(?:video\/[\w.+-]+|(?:application|binary)\/octet-stream|application\/mp4)$/i.test(mediaType)) {
    throw new ApiError(502, '网盘返回了非视频响应');
  }
  let body: IncomingMessage | AsyncIterable<Buffer> = upstream;
  if (statusCode === 200 && requested) {
    const size = Number(headers['content-length']);
    if (!Number.isSafeInteger(size) || size < 0) throw new ApiError(502, '网盘未提供可分段的媒体长度');
    const { start, end } = sliceBounds(requested, size);
    if (start >= size) {
      res.setHeader('Content-Range', `bytes */${size}`);
      throw new ApiError(416, '超出视频范围');
    }
    res.status(206).set({ 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) });
    body = sliceBody(upstream, start, end);
  } else {
    res.status(statusCode);
    if (headers['content-length']) res.setHeader('Content-Length', headers['content-length']);
    if (statusCode === 206) res.setHeader('Content-Range', headers['content-range']!);
  }
  res.set({ 'Content-Type': mediaType, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' });
  for (const key of ['etag', 'last-modified']) {
    if (headers[key] !== undefined) res.setHeader(key, headers[key]);
  }
  return body;
}

export class StreamProxy {
  private readonly allow: Set<string>;
  private readonly cache = new Map<string, { expires: number; target: Promise<StreamTarget> }>();
  private readonly m3u8Cache = new Map<string, { expires: number; playlist: Promise<M3u8Playlist> }>();
  private readonly playlistRegistry = new Map<
    string,
    { urls: string[]; referer?: string; provider?: CloudProvider; cookie?: string; expiresAt: number }
  >();
  private readonly segBufferCache = new Map<string, { buf: Buffer; ct: string; expiresAt: number }>();
  private readonly segInFlight = new Map<string, Promise<{ buf: Buffer; ct: string }>>();
  private segCacheBytes = 0;
  private activePrefetches = 0;
  private readonly segKey = randomBytes(32);
  private readonly activeStreamsByIp = new Map<string, number>();
  private readonly rateByIp = new Map<string, number[]>();
  private readonly rateLimitDisabled: boolean;

  constructor(
    private readonly store: JsonStore,
    private readonly adapters: Adapters,
    env: NodeJS.ProcessEnv,
    private readonly cloudConfig?: RuntimeCloudConfig,
    private readonly deepLinks?: DeepLinkResolver,
  ) {
    this.allow = new Set((env.STREAM_ALLOWED_HOSTS || '').split(',').map(host => host.trim().toLowerCase()).filter(Boolean));
    this.rateLimitDisabled = env.STREAM_DISABLE_RATE_LIMIT === 'true';
  }

  clearCache() {
    this.cache.clear();
    this.m3u8Cache.clear();
    this.playlistRegistry.clear();
    this.segBufferCache.clear();
    this.segCacheBytes = 0;
  }

  private signSegment(url: string, referer?: string, playlistKey?: string, index?: number, provider?: CloudProvider): string {
    const payloadObj: Record<string, unknown> = { u: url, r: referer || '', e: Date.now() + segTokenTtlMs };
    if (playlistKey !== undefined) {
      payloadObj.p = playlistKey;
    }
    if (index !== undefined) {
      payloadObj.i = index;
    }
    if (provider) {
      payloadObj.v = provider;
    }
    const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
    const sig = createHmac('sha256', this.segKey).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  private verifySegment(token: string): { url: string; referer?: string; playlistKey?: string; index?: number; provider?: CloudProvider } {
    const parts = token.split('.');
    if (parts.length !== 2) throw deny();
    const [payload, sig] = parts;
    const expected = createHmac('sha256', this.segKey).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw deny();
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      u: string; r?: string; e: number; p?: string; i?: number; v?: CloudProvider;
    };
    if (!parsed.u || parsed.e <= Date.now()) throw new ApiError(410, '视频分片链接已过期，请刷新播放');
    return { url: parsed.u, referer: parsed.r || undefined, playlistKey: parsed.p, index: parsed.i, provider: parsed.v };
  }

  private segmentCookieFor(url: string, provider?: CloudProvider, cookieOverride?: string): string | undefined {
    if (!provider || provider === 'baidu') return undefined;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' || !providerHost(provider, parsed.hostname)) return undefined;
      return cookieOverride || this.cloudConfig?.cookieFor(provider) || undefined;
    } catch {
      return undefined;
    }
  }

  private putSegCache(url: string, buf: Buffer, ct: string) {
    if (buf.length === 0 || buf.length > segMaxSingleBytes) return;
    const existing = this.segBufferCache.get(url);
    if (existing) {
      this.segCacheBytes -= existing.buf.length;
      this.segBufferCache.delete(url);
    }
    while (this.segCacheBytes + buf.length > segCacheMaxBytes && this.segBufferCache.size > 0) {
      const oldestKey = this.segBufferCache.keys().next().value!;
      const oldest = this.segBufferCache.get(oldestKey);
      this.segBufferCache.delete(oldestKey);
      if (oldest) this.segCacheBytes -= oldest.buf.length;
    }
    this.segBufferCache.set(url, { buf, ct, expiresAt: Date.now() + segCacheTtlMs });
    this.segCacheBytes += buf.length;
  }

  private getSegCache(url: string): { buf: Buffer; ct: string } | undefined {
    const entry = this.segBufferCache.get(url);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.segBufferCache.delete(url);
      this.segCacheBytes -= entry.buf.length;
      return undefined;
    }
    return { buf: entry.buf, ct: entry.ct };
  }

  private async fetchSegmentBuffered(
    url: string,
    referer?: string,
    provider?: CloudProvider,
    cookieOverride?: string,
  ): Promise<{ buf: Buffer; ct: string }> {
    const cached = this.getSegCache(url);
    if (cached) return cached;

    const existing = this.segInFlight.get(url);
    if (existing) return existing;

    const task = (async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 18_000).unref();
      let upstream: IncomingMessage | undefined;
      try {
        const cookie = this.segmentCookieFor(url, provider, cookieOverride);
        upstream = await openStream({ url, referer, cookie }, { method: 'GET', headers: {} }, controller.signal, this.allow, true);
        if (upstream.statusCode !== 200 && upstream.statusCode !== 206) {
          throw new ApiError(502, '网盘分片拉取失败');
        }
        const rawCt = upstream.headers['content-type'] || '';
        const ct = !rawCt || rawCt.includes('octet-stream') ? 'video/mp2t' : rawCt;
        const chunks: Buffer[] = [];
        let total = 0;
        for await (const chunk of upstream) {
          const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += b.length;
          if (total > segMaxSingleBytes) throw new ApiError(502, '视频分片体积超出上限');
          chunks.push(b);
        }
        const buf = Buffer.concat(chunks, total);
        this.putSegCache(url, buf, ct);
        return { buf, ct };
      } finally {
        clearTimeout(timeout);
        upstream?.destroy();
        this.segInFlight.delete(url);
      }
    })();

    this.segInFlight.set(url, task);
    return task;
  }

  private schedulePrefetch(playlistKey?: string, startIndex?: number) {
    if (!playlistKey || startIndex === undefined) return;
    const reg = this.playlistRegistry.get(playlistKey);
    if (!reg || reg.expiresAt <= Date.now()) return;

    for (let offset = 1; offset <= segPrefetchAhead; offset++) {
      if (this.activePrefetches >= segMaxPrefetchConcurrent) break;
      const idx = startIndex + offset;
      if (idx >= reg.urls.length) break;
      const targetUrl = reg.urls[idx];
      if (!targetUrl || this.getSegCache(targetUrl) || this.segInFlight.has(targetUrl)) continue;
      this.activePrefetches++;
      void this.fetchSegmentBuffered(targetUrl, reg.referer, reg.provider, reg.cookie)
        .catch(() => {})
        .finally(() => {
          this.activePrefetches = Math.max(0, this.activePrefetches - 1);
        });
    }
  }

  private async fetchM3u8(
    entry: CatalogEntry,
    file: RemoteFile,
    quality?: BaiduM3u8Quality,
    forceRefresh = false,
  ): Promise<M3u8Playlist> {
    const { source } = entry;
    const version = fileVersion(entry, file);
    const effectiveQuality = quality ?? this.cloudConfig?.baiduM3u8Quality ?? 'M3U8_AUTO_480';
    const key = `m3u8/${source.id}/${version}/${file.id}/${effectiveQuality}`;
    if (!forceRefresh) {
      const saved = this.m3u8Cache.get(key);
      if (saved && saved.expires > Date.now()) {
        return saved.playlist;
      }
    }
    if (this.m3u8Cache.size >= 128) this.m3u8Cache.delete(this.m3u8Cache.keys().next().value!);

    const adapter = this.adapters[source.provider];
    const work = (async (): Promise<M3u8Playlist> => {
      if (adapter.resolveM3u8 && adapter.canM3u8?.(source)) {
        return adapter.resolveM3u8(source, file, quality);
      }
      // If OpenList is configured and returns an M3U8 URL, fetch the playlist text from OpenList's raw_url.
      const target = await this.link(entry, file);
      const targetUrl = checkDestination(target.url, this.allow);
      const res = await fetch(targetUrl, {
        headers: {
          'user-agent': target.userAgent || browserAgent,
          ...(target.referer ? { referer: target.referer } : {}),
          ...(target.cookie ? { cookie: target.cookie } : {}),
        },
        redirect: 'error',
        signal: AbortSignal.timeout(12_000),
      });
      const text = await res.text();
      if (!res.ok || !text.trimStart().startsWith('#EXTM3U')) {
        throw new ApiError(502, '网盘未返回有效的 M3U8 播放列表');
      }
      return { playlist: text, baseUrl: target.url, referer: target.referer };
    })();

    this.m3u8Cache.set(key, { playlist: work, expires: Date.now() + m3u8Lifetime * 1000 });
    try {
      return await work;
    } catch (error) {
      if (this.m3u8Cache.get(key)?.playlist === work) this.m3u8Cache.delete(key);
      throw error;
    }
  }

  private rewriteM3u8(playlist: M3u8Playlist, proxySegments: boolean, playlistKey?: string, provider?: CloudProvider): string {
    const lines = playlist.playlist.split(/\r?\n/);
    const out: string[] = [];
    const segUrls: string[] = [];
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) {
        out.push(raw);
        continue;
      }
      if (line.startsWith('#')) {
        // Rewrite URI="..." inside EXT-X-MAP / EXT-X-KEY if present
        out.push(raw.replace(/URI="([^"]+)"/g, (_m, uri: string) => {
          const abs = new URL(uri, playlist.baseUrl).href;
          checkDestination(abs, this.allow);
          return proxySegments ? `URI="/api/stream/hls-seg?t=${encodeURIComponent(this.signSegment(abs, playlist.referer, playlistKey, undefined, provider))}"` : `URI="${abs}"`;
        }));
        continue;
      }
      const abs = new URL(line, playlist.baseUrl).href;
      checkDestination(abs, this.allow);
      const segIdx = segUrls.length;
      segUrls.push(abs);
      out.push(
        proxySegments
          ? `/api/stream/hls-seg?t=${encodeURIComponent(this.signSegment(abs, playlist.referer, playlistKey, segIdx, provider))}`
          : abs,
      );
    }
    if (proxySegments && playlistKey && segUrls.length > 0) {
      if (this.playlistRegistry.size >= 64) {
        this.playlistRegistry.delete(this.playlistRegistry.keys().next().value!);
      }
      this.playlistRegistry.set(playlistKey, {
        urls: segUrls,
        referer: playlist.referer,
        provider,
        cookie: playlist.cookie,
        expiresAt: Date.now() + segTokenTtlMs,
      });
    }
    return out.join('\n');
  }

  private checkRate(req?: Request) {
    if (!req || this.rateLimitDisabled) return;
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    const hits = (this.rateByIp.get(ip) ?? []).filter(ts => now - ts < streamRateWindowMs);
    if (hits.length >= maxStreamRequestsPerMin) {
      throw new ApiError(429, '播放请求过于频繁，请稍后再试');
    }
    hits.push(now);
    this.rateByIp.set(ip, hits);
  }

  private async link(
    entry: CatalogEntry,
    file: RemoteFile,
    expired?: StreamTarget,
    quality?: BaiduM3u8Quality,
  ): Promise<StreamTarget> {
    const { source } = entry;
    const version = fileVersion(entry, file);
    const key = `${source.id}/${version}/${file.id}/${quality || 'default'}`;
    const saved = this.cache.get(key);
    if (saved && saved.expires > Date.now()) {
      const target = await saved.target;
      if (target !== expired) return target;
      if (saved !== this.cache.get(key)) return this.link(entry, file, undefined, quality);
    }
    if (this.cache.size >= 256) this.cache.delete(this.cache.keys().next().value!);
    const target = this.adapters[source.provider].resolveStreamUrl(source, file, quality).then(value => {
      checkDestination(value.url, this.allow);
      return value;
    });
    this.cache.set(key, { target, expires: Date.now() + linkLifetime * 1000 });
    try {
      return await target;
    } catch (error) {
      if (this.cache.get(key)?.target === target) this.cache.delete(key);
      throw error;
    }
  }

  private async buildAvailableQualities(
    source: CatalogEntry['source'],
    file: RemoteFile,
    hlsPath: string,
    proxyPath: string,
  ): Promise<StreamQualityOption[]> {
    const adapter = this.adapters[source.provider];
    if (!adapter.listQualities) return [];
    const raw = await adapter.listQualities(source, file).catch(() => []);
    return raw.map(opt => ({
      ...opt,
      streamUrl:
        opt.format === 'hls'
          ? `${hlsPath}&quality=${encodeURIComponent(opt.id)}`
          : `${proxyPath}&quality=${encodeURIComponent(opt.id)}`,
    }));
  }

  async info(courseId: string, episodeId: string, req?: Request): Promise<StreamInfo> {
    this.checkRate(req);
    const entry = findEpisode(this.store.data, courseId, episodeId);
    const { source, course, episode } = entry;
    const file = byId(entry.files, episode.remoteFileId, '远端文件');
    const adapter = this.adapters[source.provider];
    const demo = source.liveMode === 'demo_fallback' || file.simulated;
    if (!demo && course.published === false) {
      throw new ApiError(404, source.errorMessage || '该课程暂未上架或网盘分享链接已失效');
    }
    const canStream = !demo && (adapter.canStream ? adapter.canStream(source) : true);
    const canM3u8 = !demo && Boolean(adapter.canM3u8?.(source));
    const openlistEnabled = Boolean(this.adapters.openlist?.enabled);
    const videoDir = folderOfFilePath(file.fullPath) || source.folderPath;
    let shareDeepUrl = buildProviderDeepLink(source, file) || source.shareUrl;
    if (!demo && this.deepLinks && videoDir && (source.provider === 'quark' || source.provider === 'baidu')) {
      const openFallback = `/api/transfers/open-folder?sourceId=${encodeURIComponent(source.id)}&dir=${encodeURIComponent(videoDir)}`;
      const fastResolved = req?.query.deferLinks === '1' ? openFallback : await this.deepLinks.resolve(source, videoDir, file, 1_500);
      // If cold cache timed out before 1.5s, point "转存本集视频" to 302 open-folder so it still lands in the exact subfolder!
      const isUnresolvedQuark = source.provider === 'quark' && !fastResolved.includes('#/list/share/');
      const isUnresolvedBaidu =
        source.provider === 'baidu' &&
        Boolean(this.cloudConfig?.baiduCookie || this.cloudConfig?.baiduPublicList) &&
        !fastResolved.includes('sharelink');
      shareDeepUrl = isUnresolvedQuark || isUnresolvedBaidu ? openFallback : fastResolved;
    }
    const handoutDir = episode.handoutFiles?.[0]?.folderPath;
    if (!demo && req?.query.deferLinks !== '1' && this.deepLinks && handoutDir && handoutDir !== videoDir) {
      void this.deepLinks.resolve(source, handoutDir);
    }
    const preferredMode = course.playbackMode ?? this.cloudConfig?.defaultPlaybackMode;
    const v = fileVersion(entry, file);
    const streamOrigin = this.cloudConfig?.streamOrigin || '';
    const proxyPath = `${streamOrigin}/api/stream/proxy/${encodeURIComponent(source.id)}/${encodeURIComponent(file.id)}?v=${v}`;
    const hlsPath = `${streamOrigin}/api/stream/hls/${encodeURIComponent(source.id)}/${encodeURIComponent(file.id)}/index.m3u8?v=${v}`;

    // Zero-server-bandwidth mode 1: explicit share redirect or live share without any streaming credentials.
    if (!demo && (preferredMode === 'share_redirect' || (!preferredMode && !canStream && !canM3u8))) {
      return {
        mode: 'share_redirect',
        streamUrl: shareDeepUrl,
        shareDeepUrl,
        extractCode: source.extractCode,
        provider: source.provider,
        shareUrl: source.shareUrl,
        resolvedAt: new Date().toISOString(),
        expiresInSec: 0,
        remoteFileName: file.name,
        note: '网页转链直达网盘原视频（零服务器带宽负载），本服务器仅分发题目与选项。',
      };
    }

    // Mode 2: Baidu & Quark M3U8 / OpenList smart playback (ultra-low server load!)
    if (!demo && preferredMode === 'baidu_m3u8') {
      // 2a. Baidu & Quark official M3U8 playlist (low-bitrate HLS + adaptive quality switching, zero local disk).
      if (canM3u8) {
        try {
          const playlist = await this.fetchM3u8(entry, file, parseRequestedQuality(req?.query.quality));
          const availableQualities = await this.buildAvailableQualities(source, file, hlsPath, proxyPath);
          const hdMp4Url =
            availableQualities.find(q => q.format === 'mp4')?.streamUrl ??
            (source.provider === 'quark' ? proxyPath : undefined);
          return {
            mode: 'hls_m3u8',
            streamUrl: hlsPath,
            fallbackProxyStreamUrl: `${hlsPath}&proxySegments=1`,
            ...(hdMp4Url ? { hdMp4StreamUrl: hdMp4Url } : {}),
            ...(playlist.actualQuality ? { actualQuality: playlist.actualQuality } : {}),
            ...(availableQualities.length ? { availableQualities } : {}),
            shareDeepUrl,
            extractCode: source.extractCode,
            provider: source.provider,
            shareUrl: source.shareUrl,
            resolvedAt: new Date().toISOString(),
            expiresInSec: m3u8Lifetime,
            remoteFileName: file.name,
            note:
              source.provider === 'quark'
                ? streamOrigin
                  ? '夸克视频已分流至独立直连域名（零主站加速流量，支持切换高清原画）。'
                  : '夸克 M3U8 低码率流畅播放（支持切换原画高清，不占用服务器本地硬盘）。'
                : '百度 M3U8 浏览器直连网盘 CDN（零加速流量与服务器视频带宽，异常自动兜底）。',
          };
        } catch (err) {
          console.warn(`[stream] ${source.provider} M3U8 fallback for ${source.id}/${file.id}:`, (err as Error)?.message || err);
          // Gracefully degrade below to OpenList / native MP4 proxy stream.
        }
      }

      // 2b. OpenList 302 / CDN direct URL or native proxy stream (never expose cookie-gated URLs as direct_url).
      if (openlistEnabled) {
        try {
          const target = await this.link(entry, file);
          const availableQualities = await this.buildAvailableQualities(source, file, hlsPath, proxyPath);
          if (/\.m3u8(?:\?|$)/i.test(target.url)) {
            return {
              mode: 'hls_m3u8',
              streamUrl: hlsPath,
              fallbackProxyStreamUrl: `${hlsPath}&proxySegments=1`,
              ...(availableQualities.length ? { availableQualities } : {}),
              shareDeepUrl,
              extractCode: source.extractCode,
              provider: source.provider,
              shareUrl: source.shareUrl,
              resolvedAt: new Date().toISOString(),
              expiresInSec: m3u8Lifetime,
              remoteFileName: file.name,
              note: 'OpenList M3U8 流畅播放（自动续期 OAuth · 分片直连网盘 CDN）。',
            };
          }
          if (this.adapters.openlist?.use302Direct && !target.cookie) {
            return {
              mode: 'direct_url',
              streamUrl: target.url,
              fallbackProxyStreamUrl: proxyPath,
              ...(availableQualities.length ? { availableQualities } : {}),
              shareDeepUrl,
              extractCode: source.extractCode,
              provider: source.provider,
              shareUrl: source.shareUrl,
              resolvedAt: new Date().toISOString(),
              expiresInSec: linkLifetime,
              remoteFileName: file.name,
              note: 'OpenList 302 直链播放（OAuth 自动续期 · 视频流量直连网盘 CDN，零服务器带宽）。',
            };
          }
          return {
            mode: 'proxy_stream',
            streamUrl: proxyPath,
            ...(availableQualities.length ? { availableQualities } : {}),
            shareDeepUrl,
            extractCode: source.extractCode,
            provider: source.provider,
            shareUrl: source.shareUrl,
            resolvedAt: new Date().toISOString(),
            expiresInSec: linkLifetime,
            remoteFileName: file.name,
            note: '网盘原生流式播放（支持进度拖动，不占用本地硬盘）。',
          };
        } catch {
          // Fall through to native adapter stream or graceful share_redirect degradation.
        }
      }

      // 2c. Non-Baidu cloud drives (Quark / UC / Aliyun / 123Pan) with native credentials: auto-pick HLS or CDN direct URL with proxy fallback.
      if (source.provider !== 'baidu' && canStream) {
        try {
          const target = await this.link(entry, file);
          const availableQualities = await this.buildAvailableQualities(source, file, hlsPath, proxyPath);
          if (/\.m3u8(?:\?|$)/i.test(target.url)) {
            return {
              mode: 'hls_m3u8',
              streamUrl: hlsPath,
              fallbackProxyStreamUrl: `${hlsPath}&proxySegments=1`,
              ...(availableQualities.length ? { availableQualities } : {}),
              shareDeepUrl,
              extractCode: source.extractCode,
              provider: source.provider,
              shareUrl: source.shareUrl,
              resolvedAt: new Date().toISOString(),
              expiresInSec: m3u8Lifetime,
              remoteFileName: file.name,
              note: '已自动选择网盘 M3U8 转码流播放（HLS 分片直连网盘 CDN）。',
            };
          }
          if (target.cookie) {
            return {
              mode: 'proxy_stream',
              streamUrl: proxyPath,
              ...(availableQualities.length ? { availableQualities } : {}),
              shareDeepUrl,
              extractCode: source.extractCode,
              provider: source.provider,
              shareUrl: source.shareUrl,
              resolvedAt: new Date().toISOString(),
              expiresInSec: linkLifetime,
              remoteFileName: file.name,
              note: '已自动选择该网盘原生 MP4 流式播放（支持进度拖动，不占用本地硬盘）。',
            };
          }
          return {
            mode: 'direct_url',
            streamUrl: target.url,
            fallbackProxyStreamUrl: proxyPath,
            shareDeepUrl,
            extractCode: source.extractCode,
            provider: source.provider,
            shareUrl: source.shareUrl,
            resolvedAt: new Date().toISOString(),
            expiresInSec: linkLifetime,
            remoteFileName: file.name,
            note: '已自动选择该网盘 CDN 直链播放（遇防盗链或跨域自动切换分段代理）。',
          };
        } catch {
          // Gracefully degrade to share_redirect below.
        }
      }

      return {
        mode: 'share_redirect',
        streamUrl: shareDeepUrl,
        shareDeepUrl,
        extractCode: source.extractCode,
        provider: source.provider,
        shareUrl: source.shareUrl,
        resolvedAt: new Date().toISOString(),
        expiresInSec: 0,
        remoteFileName: file.name,
        note: '当前网盘尚未配置登录凭证或挂载，已自动切换为网页转链直达原网盘播放；在管理后台配置该网盘后即可自动站内直播。',
      };
    }

    // Mode 3: Direct CDN URL mode (zero server bandwidth).
    if (!demo && preferredMode === 'direct_url') {
      if (canStream) {
        try {
          const target = await this.link(entry, file);
          if (target.cookie) {
            return {
              mode: 'proxy_stream',
              streamUrl: proxyPath,
              shareDeepUrl,
              extractCode: source.extractCode,
              provider: source.provider,
              shareUrl: source.shareUrl,
              resolvedAt: new Date().toISOString(),
              expiresInSec: linkLifetime,
              remoteFileName: file.name,
              note: '已自动选择该网盘原生 MP4 流式播放（支持进度拖动，不占用本地硬盘）。',
            };
          }
          return {
            mode: 'direct_url',
            streamUrl: target.url,
            fallbackProxyStreamUrl: proxyPath,
            shareDeepUrl,
            extractCode: source.extractCode,
            provider: source.provider,
            shareUrl: source.shareUrl,
            resolvedAt: new Date().toISOString(),
            expiresInSec: linkLifetime,
            remoteFileName: file.name,
            note: '网盘直链模式（视频流直接走网盘 CDN，不消耗本服务器视频带宽）。',
          };
        } catch {
          // Gracefully degrade to share redirect if direct URL resolution fails.
        }
      }
      return {
        mode: 'share_redirect',
        streamUrl: shareDeepUrl,
        shareDeepUrl,
        extractCode: source.extractCode,
        provider: source.provider,
        shareUrl: source.shareUrl,
        resolvedAt: new Date().toISOString(),
        expiresInSec: 0,
        remoteFileName: file.name,
        note: '当前分享源未配置直链凭证，已自动切换为网页转链直达网盘播放（零服务器带宽负载）。',
      };
    }

    if (canStream) {
      try {
        await this.link(entry, file);
      } catch (err) {
        if (err instanceof ApiError && err.status === 410) throw err;
        if (preferredMode !== 'proxy_stream' && !demo) {
          return {
            mode: 'share_redirect',
            streamUrl: shareDeepUrl,
            shareDeepUrl,
            extractCode: source.extractCode,
            provider: source.provider,
            shareUrl: source.shareUrl,
            resolvedAt: new Date().toISOString(),
            expiresInSec: 0,
            remoteFileName: file.name,
            note: '尚未完成网盘扫码/挂载，已自动切换为网页转链直达原网盘播放；在管理后台扫码登录百度网盘后即可站内直接播放。',
          };
        }
        throw err;
      }
    }
    return {
      mode: canStream ? 'proxy_stream' : 'demo_canvas', streamUrl: canStream ? proxyPath : '',
      shareDeepUrl,
      extractCode: demo ? undefined : source.extractCode,
      provider: source.provider, shareUrl: source.shareUrl, resolvedAt: new Date().toISOString(),
      expiresInSec: canStream ? linkLifetime : 0, remoteFileName: file.name,
      note: canStream
        ? '通过站端按需解析网盘直链，支持分段播放。'
        : '当前为演示目录，使用课件画布播放。',
    };
  }

  async serveM3u8(req: Request, res: Response) {
    this.checkRate(req);
    const entry = bySource(this.store.data, String(req.params.sourceId));
    const file = byId(entry.files, String(req.params.remoteFileId), '远端文件');
    const expectedV = fileVersion(entry, file);
    if (req.query.v !== undefined && req.query.v !== expectedV) {
      throw new ApiError(409, '该视频文件已更新，请重新获取播放地址');
    }
    const requestedQuality = parseRequestedQuality(req.query.quality);
    const effectiveQuality = requestedQuality ?? this.cloudConfig?.baiduM3u8Quality ?? 'M3U8_AUTO_480';
    const forceRefresh = req.query.refresh === '1';
    const playlist = await this.fetchM3u8(entry, file, requestedQuality, forceRefresh);
    const proxySegments =
      req.query.proxySegments === '1' || (entry.source.provider !== 'baidu' && Boolean(playlist.cookie));
    const playlistKey = `${entry.source.id}/${expectedV}/${file.id}/${effectiveQuality}`;
    const body = this.rewriteM3u8(playlist, proxySegments, playlistKey, entry.source.provider);
    // Warm up the first few segments in parallel immediately so playback starts without stalling!
    if (proxySegments) {
      this.schedulePrefetch(playlistKey, -1);
    }
    const raw = Buffer.from(body, 'utf8');
    const actualQualityHeader = playlist.actualQuality ? { 'X-Actual-Quality': playlist.actualQuality } : {};
    const acceptGzip = String(req.headers['accept-encoding'] || '').includes('gzip');
    if (acceptGzip && raw.length >= 1024) {
      const gz = await gzipAsync(raw, { level: 3 });
      res
        .status(200)
        .set({
          'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
          'Content-Encoding': 'gzip',
          'Content-Length': String(gz.length),
          'Vary': 'Accept-Encoding',
          'Cache-Control': 'private, no-store',
          'X-Accel-Buffering': 'no',
          ...actualQualityHeader,
        })
        .send(gz);
      return;
    }
    res
      .status(200)
      .set({
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'Cache-Control': 'private, no-store',
        'X-Accel-Buffering': 'no',
        ...actualQualityHeader,
      })
      .send(body);
  }

  async pipeHlsSegment(req: Request, res: Response) {
    this.checkRate(req);
    const token = typeof req.query.t === 'string' ? req.query.t : '';
    if (!token) throw deny();
    const { url, referer, playlistKey, index, provider } = this.verifySegment(token);
    const regCookie = playlistKey ? this.playlistRegistry.get(playlistKey)?.cookie : undefined;

    // Keep lookahead bounded across viewers.
    this.schedulePrefetch(playlistKey, index);

    // Fast path: serve from RAM prefetch buffer (or deduplicated in-flight prefetch) when no byte range requested.
    if (!req.headers.range) {
      try {
        const { buf, ct } = await this.fetchSegmentBuffered(url, referer, provider, regCookie);
        if (res.destroyed) return;
        res
          .status(200)
          .set({
            'Content-Type': ct,
            'Content-Length': String(buf.length),
            'Cache-Control': 'private, max-age=300',
            'X-Accel-Buffering': 'no',
          })
          .send(buf);
        return;
      } catch (error) {
        if (res.destroyed) return;
        if (error instanceof ApiError) throw error;
        throw new ApiError(502, '无法拉取网盘 HLS 分片');
      }
    }

    const controller = new AbortController();
    const abort = () => controller.abort();
    res.once('close', abort);
    let upstream: IncomingMessage | undefined;
    try {
      const cookie = this.segmentCookieFor(url, provider, regCookie);
      upstream = await openStream({ url, referer, cookie }, req, controller.signal, this.allow, true);
      if (upstream.statusCode !== 200 && upstream.statusCode !== 206) {
        throw new ApiError(502, '网盘分片拉取失败');
      }
      res.status(upstream.statusCode);
      const rawCt = upstream.headers['content-type'] || '';
      const ct = !rawCt || rawCt.includes('octet-stream') ? 'video/mp2t' : rawCt;
      res.set({
        'Content-Type': ct,
        'Cache-Control': 'private, max-age=300',
        'X-Accel-Buffering': 'no',
      });
      if (upstream.headers['content-length']) {
        res.setHeader('Content-Length', upstream.headers['content-length']);
      }
      await pipeline(upstream, res, { signal: controller.signal });
    } catch (error) {
      if (res.destroyed || controller.signal.aborted) return;
      if (error instanceof ApiError) throw error;
      throw new ApiError(502, '无法拉取网盘 HLS 分片');
    } finally {
      res.off('close', abort);
      upstream?.destroy();
    }
  }

  async pipe(req: Request, res: Response) {
    this.checkRate(req);
    if (Object.keys(req.query).some(key => key !== 'v' && key !== 'quality')) {
      throw new ApiError(400, '代理仅支持已登记的选集');
    }
    const requestedQuality = req.query.quality !== undefined ? parseRequestedQuality(req.query.quality) : undefined;
    if (req.query.quality !== undefined && !requestedQuality) {
      throw new ApiError(400, '无效的清晰度参数');
    }
    const entry = bySource(this.store.data, String(req.params.sourceId));
    const file = byId(entry.files, String(req.params.remoteFileId), '远端文件');
    const expectedV = fileVersion(entry, file);
    if (req.query.v !== undefined && req.query.v !== expectedV) {
      throw new ApiError(409, '该视频文件已更新，请重新获取播放地址');
    }
    if (entry.source.liveMode === 'demo_fallback' || file.simulated) throw new ApiError(404, '演示选集使用画布播放');
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const currentActive = this.activeStreamsByIp.get(ip) ?? 0;
    if (!this.rateLimitDisabled && currentActive >= maxConcurrentStreamsPerIp) {
      throw new ApiError(429, '同时播放的视频流数量已达上限');
    }
    this.activeStreamsByIp.set(ip, currentActive + 1);
    const range = parseRange(req.headers.range);
    const controller = new AbortController();
    const abort = () => controller.abort();
    res.once('close', abort);
    let upstream: IncomingMessage | undefined;
    try {
      const target = await this.link(entry, file, undefined, requestedQuality);
      try {
        upstream = await openStream(target, req, controller.signal, this.allow);
      } catch (err) {
        if (controller.signal.aborted || err instanceof ApiError) throw err;
        // Transient CDN edge timeout/reset (e.g. blackholed overseas edge IP): retry once with a fresh upstream link
        const fresh = await this.link(entry, file, target, requestedQuality);
        upstream = await openStream(fresh, req, controller.signal, this.allow);
      }
      if ([401, 403, 410, 412].includes(upstream.statusCode ?? 0)) {
        upstream.destroy();
        const fresh = await this.link(entry, file, target, requestedQuality);
        upstream = await openStream(fresh, req, controller.signal, this.allow);
      }
      const body = applyResponseHeaders(upstream, res, range);
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      await pipeline(body, res, { signal: controller.signal });
    } catch (error) {
      if (res.destroyed || controller.signal.aborted) return;
      if (error instanceof ApiError) throw error;
      throw new ApiError(502, '无法连接网盘播放地址');
    } finally {
      const remaining = (this.activeStreamsByIp.get(ip) ?? 1) - 1;
      if (remaining > 0) this.activeStreamsByIp.set(ip, remaining);
      else this.activeStreamsByIp.delete(ip);
      res.off('close', abort);
      upstream?.destroy();
    }
  }
}
