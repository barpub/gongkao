import type { Request, Response } from 'express';
import { LRUCache } from 'lru-cache';
import { browserAgent, readMetadata } from './adapters/metadata.js';
import { providerHost } from './adapters/share.js';
import { exchangeNetdiskCookie, parseCookieString } from './baidu-qr.js';
import type { RuntimeCloudConfig } from './cloud-config.js';
import { imageProcessor } from './images.js';
import { byCourse, byId, findEpisode, sha256, type CatalogEntry, type Database, type RemoteFile } from './model.js';

const MAX_INPUT_BYTES = 2 * 1024 * 1024;
const widths = { thumb: 320, card: 480, poster: 768 };
type Size = keyof typeof widths;
type Thumbs = { url1?: string; url2?: string; url3?: string };

interface CachedImg {
  buf: Buffer;
  ct: string;
}

const imgCache = new LRUCache<string, CachedImg | false>({
  max: 768, maxSize: 6 * 1024 * 1024, ttl: 3600_000,
  sizeCalculation: value => value ? value.buf.length : 1,
});
const imgInFlight = new Map<string, Promise<CachedImg | null>>();
const directories = new LRUCache<string, Map<string, Thumbs>>({ max: 40, maxSize: 4000, ttl: 3600_000,
  sizeCalculation: entries => Math.max(1, entries.size),
});
const dirInFlight = new Map<string, Promise<Map<string, Thumbs>>>();
const cookies = new LRUCache<string, Promise<string>>({ max: 4, ttl: 6 * 3600_000 });
const queue: Array<() => void> = [];
let active = 0;

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapLines(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  const lines: string[] = [];
  let i = 0;
  while (i < clean.length && lines.length < maxLines) {
    let slice = clean.slice(i, i + maxCharsPerLine);
    i += maxCharsPerLine;
    if (lines.length === maxLines - 1 && i < clean.length) {
      slice = slice.slice(0, Math.max(1, maxCharsPerLine - 1)) + '…';
    }
    lines.push(slice);
  }
  return lines;
}

function pickPalette(examCategory: string, title: string): [string, string, string] {
  if (examCategory === '事业编') return ['#0F3D3E', '#115E59', '#34D399'];
  if (examCategory === '省考') return ['#0C2D48', '#075985', '#38BDF8'];
  if (examCategory === '国考') return ['#3B122C', '#881337', '#FB7299'];
  if (/申论|综应/.test(title)) return ['#2E1065', '#4C1D95', '#A78BFA'];
  return ['#1E293B', '#0F172A', '#00AEEC'];
}

/**
 * High-craft Bilibili-style dynamic SVG video cover fallback (for non-Baidu drives or videos without upstream thumbs).
 */
function renderDynamicCoverSvg(opts: {
  examCategory: string;
  subjectLabel: string;
  teacher: string;
  title: string;
  subtitle?: string;
  badge?: string;
}, width: number): Buffer {
  const [c1, c2, accent] = pickPalette(opts.examCategory, opts.title);
  const titleLines = wrapLines(opts.title, 15, 2);
  const sub = opts.subtitle ? wrapLines(opts.subtitle, 24, 1)[0] : '';
  const lineSvgs = titleLines
    .map(
      (line, idx) =>
        `<text x="48" y="${178 + idx * 54}" fill="#FFFFFF" font-size="38" font-weight="700">${escapeXml(line)}</text>`,
    )
    .join('');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${width * 9 / 16}" viewBox="0 0 800 450" font-family="'PingFang SC','Microsoft YaHei','WenQuanYi Zen Hei',sans-serif">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${c1}"/>
      <stop offset="100%" stop-color="${c2}"/>
    </linearGradient>
    <radialGradient id="glow" cx="85%" cy="18%" r="55%">
      <stop offset="0%" stop-color="${accent}" stop-opacity="0.38"/>
      <stop offset="100%" stop-color="${accent}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="800" height="450" fill="url(#bg)"/>
  <rect width="800" height="450" fill="url(#glow)"/>
  <circle cx="715" cy="95" r="130" fill="${accent}" fill-opacity="0.12"/>
  <circle cx="670" cy="370" r="90" fill="#FFFFFF" fill-opacity="0.06"/>
  <rect x="48" y="42" width="116" height="36" rx="8" fill="${accent}"/>
  <text x="106" y="66" text-anchor="middle" fill="#FFFFFF" font-size="18" font-weight="700">${escapeXml(opts.examCategory)}</text>
  <rect x="176" y="42" width="160" height="36" rx="8" fill="#FFFFFF" fill-opacity="0.14"/>
  <text x="256" y="66" text-anchor="middle" fill="#F1F5F9" font-size="17" font-weight="600">${escapeXml(opts.subjectLabel.slice(0, 8))}</text>
  ${lineSvgs}
  ${sub ? `<text x="48" y="${182 + titleLines.length * 54 + 14}" fill="#CBD5E1" font-size="22">${escapeXml(sub)}</text>` : ''}
  <rect x="48" y="362" width="704" height="1" fill="#FFFFFF" fill-opacity="0.14"/>
  <text x="48" y="405" fill="#E2E8F0" font-size="20" font-weight="600">主讲：${escapeXml(opts.teacher.slice(0, 14))}</text>
  ${opts.badge ? `<text x="752" y="405" text-anchor="end" fill="${accent}" font-size="20" font-weight="700">${escapeXml(opts.badge)}</text>` : ''}
</svg>`;
  return Buffer.from(svg.replace(/>\s+</g, '><'), 'utf8');
}

function getNetdiskCookie(raw: string, scope: string): Promise<string> {
  const cached = cookies.get(scope);
  if (cached) return cached;
  const jar = parseCookieString(raw);
  const bduss = jar.get('BDUSS') || jar.get('BDUSS_BFESS') || '';
  if (bduss.length < 40 || (jar.has('PANPSC') && jar.has('STOKEN'))) return Promise.resolve(raw);
  const pending = exchangeNetdiskCookie(raw).then(cookie => {
    if (!cookie.includes('STOKEN=')) cookies.delete(scope);
    return cookie || raw;
  }, () => {
    cookies.delete(scope);
    return raw;
  });
  cookies.set(scope, pending);
  return pending;
}

async function getDirectory(dir: string, cookie: string, scope: string) {
  const key = scope + ':' + dir;
  const cached = directories.get(key) ?? dirInFlight.get(key);
  if (cached) return cached;
  const pending = (async () => {
    const entries = new Map<string, Thumbs>();
    for (let page = 1; page <= 5; page++) {
      const body = await readMetadata('https://pan.baidu.com/api/list', {
        params: { dir, num: '100', page: String(page), web: '1', app_id: '250528', clienttype: '0' },
        headers: { Cookie: cookie, Referer: 'https://pan.baidu.com/disk/main' },
      });
      const data = JSON.parse(body) as {
        errno?: number;
        list?: { fs_id?: string | number; server_filename?: string; isdir?: number; thumbs?: Thumbs }[];
      };
      if (data.errno !== 0 || !data.list?.length) break;
      for (const item of data.list) {
        if (item.isdir || !item.thumbs) continue;
        if (item.fs_id !== undefined) entries.set('id:' + item.fs_id, item.thumbs);
        if (item.server_filename) entries.set('name:' + item.server_filename, item.thumbs);
      }
      if (data.list.length < 100) break;
    }
    directories.set(key, entries, { ttl: entries.size ? 3600_000 : 60_000 });
    return entries;
  })().finally(() => dirInFlight.delete(key));
  dirInFlight.set(key, pending);
  return pending;
}

async function fetchThumb(file: RemoteFile, cookie: string, scope: string, size: Size, webp: boolean): Promise<CachedImg | null> {
  const dir = file.fullPath!.slice(0, file.fullPath!.lastIndexOf('/')) || '/';
  const entries = await getDirectory(dir, cookie, scope).catch(() => null);
  let thumbs = entries?.get('id:' + file.id) ?? entries?.get('name:' + file.name);
  if (!thumbs && /^[0-9]+$/.test(file.id)) {
    const body = await readMetadata('https://pan.baidu.com/api/filemetas', {
      params: { fsids: '[' + file.id + ']', thumb: '1', web: '1', app_id: '250528', clienttype: '0' },
      headers: { Cookie: cookie, Referer: 'https://pan.baidu.com/disk/main' },
    });
    thumbs = JSON.parse(body).info?.[0]?.thumbs;
  }
  const address = thumbs?.url3 || thumbs?.url2 || thumbs?.url1;
  const url = address && URL.parse(address);
  if (!url || url.protocol !== 'https:' || !providerHost('baidu', url.hostname) || url.port || url.username || url.password) return null;
  const res = await fetch(url, {
    headers: { 'user-agent': browserAgent, Cookie: cookie, Referer: 'https://pan.baidu.com/disk/main' },
    redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  const ct = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (!res.ok || !res.body || !ct || !['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'].includes(ct) ||
      Number(res.headers.get('content-length')) > MAX_INPUT_BYTES) {
    await res.body?.cancel();
    return null;
  }
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of res.body) {
    bytes += chunk.length;
    if (bytes > MAX_INPUT_BYTES) return null;
    chunks.push(chunk);
  }
  if (!bytes) return null;
  const original = Buffer.concat(chunks, bytes);
  const sharp = await imageProcessor();
  const width = widths[size];
  const height = width * 9 / 16;
  const input = sharp(original, { limitInputPixels: 6_000_000 });
  const info = await input.metadata();
  if (!['jpeg', 'png', 'webp', 'gif', 'heif'].includes(info.format)) return null;
  const scaled = input.autoOrient().resize(width, height, { fit: 'inside', withoutEnlargement: true });
  const buf = await (webp ? scaled.webp({ quality: 70, effort: 2 }) : scaled.jpeg({ quality: 72 })).toBuffer();
  if (buf.length >= bytes && info.width <= width && info.height <= height &&
      ((ct === 'image/jpeg' && info.format === 'jpeg') || (webp && ct === 'image/webp' && info.format === 'webp' && !info.pages))) {
    return { buf: original, ct };
  }
  return { buf, ct: webp ? 'image/webp' : 'image/jpeg' };
}

async function fetchBaiduVideoThumb(
  entry: CatalogEntry,
  file: RemoteFile | undefined,
  cloudConfig: RuntimeCloudConfig | undefined,
  size: Size,
  webp: boolean,
): Promise<CachedImg | null> {
  const raw = cloudConfig?.baiduCookie;
  if (entry.source.provider !== 'baidu' || !file?.fullPath || !raw) return null;
  const scope = sha256(raw);
  const key = [scope, entry.source.id, entry.source.fingerprint, file.id, file.modifiedAt, size, webp].join(':');
  const cached = imgCache.get(key);
  if (cached !== undefined) return cached || null;
  const existing = imgInFlight.get(key);
  if (existing) return existing;
  if (queue.length >= 32) return null;
  const work = (async () => {
    // Transfer the same concurrency slot to the next waiter, including on failures.
    if (active >= 3) await new Promise<void>(resolve => queue.push(resolve));
    else active++;
    try {
      const cookie = await getNetdiskCookie(raw, scope);
      const image = await fetchThumb(file, cookie, scope, size, webp);
      if (image) imgCache.set(key, image);
      else imgCache.set(key, false, { ttl: 120_000 });
      return image;
    } catch {
      imgCache.set(key, false, { ttl: 30_000 });
      return null;
    } finally {
      imgInFlight.delete(key);
      const next = queue.shift();
      if (next) next();
      else active--;
    }
  })();
  imgInFlight.set(key, work);
  return work;
}

function coverSize(req: Request): Size {
  return req.query.size === 'thumb' ? 'thumb' : req.query.size === 'card' ? 'card' : 'poster';
}

async function sendCover(
  entry: CatalogEntry,
  file: RemoteFile | undefined,
  cloudConfig: RuntimeCloudConfig | undefined,
  req: Request,
  res: Response,
  fallback: Parameters<typeof renderDynamicCoverSvg>[0],
) {
  const size = coverSize(req);
  const image = await fetchBaiduVideoThumb(entry, file, cloudConfig, size, Boolean(req.accepts('image/webp')));
  if (res.destroyed) return;
  if (!image && req.query.raster === '1') {
    // Native clients draw their own course title and icon if no thumbnail is available.
    res.status(204).set('Cache-Control', 'public, max-age=120').end();
    return;
  }
  const body = image?.buf ?? renderDynamicCoverSvg(fallback, widths[size]);
  const retry = !image && entry.source.provider === 'baidu' && file?.fullPath && cloudConfig?.baiduCookie;
  res.vary('Accept').set({
    'Content-Type': image?.ct ?? 'image/svg+xml; charset=utf-8',
    'Cache-Control': retry ? 'public, max-age=120' : 'public, max-age=86400',
    ETag: 'W/"' + sha256(body).slice(0, 24) + '"',
  }).send(body);
}

export async function serveCourseCover(
  db: Database,
  cloudConfig: RuntimeCloudConfig | undefined,
  req: Request,
  res: Response,
) {
  const entry = byCourse(db, String(req.params.courseId));
  const firstEp = entry.course.episodes[0];
  const file = firstEp ? entry.files.find(f => f.id === firstEp.remoteFileId) ?? entry.files[0] : entry.files[0];

  await sendCover(entry, file, cloudConfig, req, res, {
    examCategory: entry.course.examCategory,
    subjectLabel: `${entry.course.subjectLabel} · ${entry.course.module}`,
    teacher: entry.course.teacher,
    title: entry.course.title,
    subtitle: firstEp?.title,
    badge: `共 ${entry.course.episodes.length} 集`,
  });
}

export async function serveEpisodeCover(
  db: Database,
  cloudConfig: RuntimeCloudConfig | undefined,
  req: Request,
  res: Response,
) {
  const entry = findEpisode(db, String(req.params.courseId), String(req.params.episodeId));
  const file = byId(entry.files, entry.episode.remoteFileId, '远端文件');

  await sendCover(entry, file, cloudConfig, req, res, {
    examCategory: entry.course.examCategory,
    subjectLabel: `${entry.episode.code} · ${entry.episode.subjectLabel}`,
    teacher: entry.course.teacher,
    title: entry.episode.title,
    subtitle: entry.course.title,
    badge: entry.episode.questionBankRef?.questionCount
      ? `${entry.episode.questionBankRef.questionCount} 道题`
      : entry.episode.questions.length
        ? `${entry.episode.questions.length} 道题`
        : '在线精讲',
  });
}
