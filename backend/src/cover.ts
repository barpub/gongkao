import type { Request, Response } from 'express';
import { exchangeNetdiskCookie, parseCookieString } from './baidu-qr.js';
import type { RuntimeCloudConfig } from './cloud-config.js';
import { byCourse, byId, findEpisode, type CatalogEntry, type Database, type RemoteFile } from './model.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const DIR_TTL_MS = 4 * 3600_000;
const IMG_TTL_MS = 3600_000;
const IMG_CACHE_MAX_BYTES = 20 * 1024 * 1024; // 20 MB RAM LRU (zero local disk storage)

interface CachedImg {
  buf: Buffer;
  ct: string;
  expiresAt: number;
}

const dirThumbCache = new Map<string, { expiresAt: number; byId: Map<string, string>; byName: Map<string, string> }>();
const dirInFlight = new Map<string, Promise<{ byId: Map<string, string>; byName: Map<string, string> } | null>>();
const imgCache = new Map<string, CachedImg>();
const imgInFlight = new Map<string, Promise<CachedImg | null>>();
const netdiskCookieCache = new Map<string, { cookie: string; expiresAt: number }>();
let imgCacheBytes = 0;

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
}): Buffer {
  const [c1, c2, accent] = pickPalette(opts.examCategory, opts.title);
  const titleLines = wrapLines(opts.title, 15, 2);
  const sub = opts.subtitle ? wrapLines(opts.subtitle, 24, 1)[0] : '';
  const lineSvgs = titleLines
    .map(
      (line, idx) =>
        `<text x="48" y="${178 + idx * 54}" fill="#FFFFFF" font-family="'PingFang SC','Microsoft YaHei','WenQuanYi Zen Hei',sans-serif" font-size="38" font-weight="700">${escapeXml(line)}</text>`,
    )
    .join('');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450" viewBox="0 0 800 450">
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
  <text x="106" y="66" text-anchor="middle" fill="#FFFFFF" font-family="'PingFang SC','Microsoft YaHei','WenQuanYi Zen Hei',sans-serif" font-size="18" font-weight="700">${escapeXml(opts.examCategory)}</text>
  <rect x="176" y="42" width="160" height="36" rx="8" fill="#FFFFFF" fill-opacity="0.14"/>
  <text x="256" y="66" text-anchor="middle" fill="#F1F5F9" font-family="'PingFang SC','Microsoft YaHei','WenQuanYi Zen Hei',sans-serif" font-size="17" font-weight="600">${escapeXml(opts.subjectLabel.slice(0, 8))}</text>
  ${lineSvgs}
  ${sub ? `<text x="48" y="${182 + titleLines.length * 54 + 14}" fill="#CBD5E1" font-family="'PingFang SC','Microsoft YaHei','WenQuanYi Zen Hei',sans-serif" font-size="22">${escapeXml(sub)}</text>` : ''}
  <rect x="48" y="362" width="704" height="1" fill="#FFFFFF" fill-opacity="0.14"/>
  <text x="48" y="405" fill="#E2E8F0" font-family="'PingFang SC','Microsoft YaHei','WenQuanYi Zen Hei',sans-serif" font-size="20" font-weight="600">主讲：${escapeXml(opts.teacher.slice(0, 14))}</text>
  ${opts.badge ? `<text x="752" y="405" text-anchor="end" fill="${accent}" font-family="'PingFang SC','Microsoft YaHei','WenQuanYi Zen Hei',sans-serif" font-size="20" font-weight="700">${escapeXml(opts.badge)}</text>` : ''}
</svg>`;
  return Buffer.from(svg, 'utf8');
}

async function getNetdiskCookie(rawCookie: string): Promise<string> {
  if (!rawCookie) return '';
  const jar = parseCookieString(rawCookie);
  const bduss = jar.get('BDUSS') || jar.get('BDUSS_BFESS') || '';
  if (!bduss || bduss.length < 40) return rawCookie;
  if (jar.has('PANPSC') && jar.has('STOKEN')) return rawCookie;
  const cached = netdiskCookieCache.get(bduss);
  if (cached && cached.expiresAt > Date.now()) return cached.cookie;
  const exchanged = await exchangeNetdiskCookie(rawCookie);
  if (exchanged && exchanged.includes('STOKEN=')) {
    netdiskCookieCache.set(bduss, { cookie: exchanged, expiresAt: Date.now() + 6 * 3600_000 });
    return exchanged;
  }
  return rawCookie;
}

function putImgCache(key: string, entry: CachedImg) {
  if (entry.buf.length === 0 || entry.buf.length > 2 * 1024 * 1024) return;
  const existing = imgCache.get(key);
  if (existing) {
    imgCacheBytes -= existing.buf.length;
    imgCache.delete(key);
  }
  while (imgCacheBytes + entry.buf.length > IMG_CACHE_MAX_BYTES && imgCache.size > 0) {
    const oldestKey = imgCache.keys().next().value!;
    const oldest = imgCache.get(oldestKey);
    imgCache.delete(oldestKey);
    if (oldest) imgCacheBytes -= oldest.buf.length;
  }
  imgCache.set(key, entry);
  imgCacheBytes += entry.buf.length;
}

async function getBaiduDirThumbs(
  dir: string,
  cookie: string,
): Promise<{ byId: Map<string, string>; byName: Map<string, string> } | null> {
  const cached = dirThumbCache.get(dir);
  if (cached && cached.expiresAt > Date.now()) {
    return { byId: cached.byId, byName: cached.byName };
  }
  const existing = dirInFlight.get(dir);
  if (existing) return existing;

  const work = (async () => {
    try {
      const byIdMap = new Map<string, string>();
      const byNameMap = new Map<string, string>();
      for (let page = 1; page <= 5; page++) {
        const url = `https://pan.baidu.com/api/list?dir=${encodeURIComponent(dir)}&num=100&page=${page}&web=1&app_id=250528&clienttype=0`;
        const res = await fetch(url, {
          headers: { 'user-agent': UA, Cookie: cookie, Referer: 'https://pan.baidu.com/disk/main' },
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) break;
        const json = (await res.json().catch(() => ({}))) as {
          errno?: number;
          list?: Array<{
            fs_id?: number | string;
            server_filename?: string;
            isdir?: number;
            thumbs?: { url3?: string; url2?: string; url1?: string };
          }>;
        };
        if (json.errno !== 0 || !json.list?.length) break;
        for (const item of json.list) {
          if (item.isdir) continue;
          const thumb = item.thumbs?.url3 || item.thumbs?.url2 || item.thumbs?.url1;
          if (!thumb) continue;
          if (item.fs_id !== undefined) byIdMap.set(String(item.fs_id), thumb);
          if (item.server_filename) byNameMap.set(item.server_filename, thumb);
        }
        if (json.list.length < 100) break;
      }
      if (dirThumbCache.size > 300) dirThumbCache.delete(dirThumbCache.keys().next().value!);
      dirThumbCache.set(dir, { expiresAt: Date.now() + DIR_TTL_MS, byId: byIdMap, byName: byNameMap });
      return { byId: byIdMap, byName: byNameMap };
    } catch {
      return null;
    } finally {
      dirInFlight.delete(dir);
    }
  })();

  dirInFlight.set(dir, work);
  return work;
}

async function fetchBaiduVideoThumb(
  entry: CatalogEntry,
  file: RemoteFile | undefined,
  cloudConfig?: RuntimeCloudConfig,
): Promise<CachedImg | null> {
  if (entry.source.provider !== 'baidu' || !file?.fullPath || !cloudConfig?.baiduCookie) {
    return null;
  }
  const cacheKey = `baidu:${file.id}`;
  const cached = imgCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached;

  const existing = imgInFlight.get(cacheKey);
  if (existing) return existing;

  const work = (async (): Promise<CachedImg | null> => {
    try {
      const cookie = await getNetdiskCookie(cloudConfig.baiduCookie);
      const dir = file.fullPath!.slice(0, file.fullPath!.lastIndexOf('/')) || '/';
      const dirMap = await getBaiduDirThumbs(dir, cookie);
      let thumbUrl = dirMap?.byId.get(String(file.id)) || dirMap?.byName.get(file.name);
      // Fallback: query by fs_id directly so moved/reorganized Baidu videos still get real HD thumbnails
      if (!thumbUrl && /^\d+$/.test(String(file.id || ''))) {
        const fsidUrl = `https://pan.baidu.com/api/filemetas?fsids=${encodeURIComponent(`[${file.id}]`)}&thumb=1&web=1&app_id=250528&clienttype=0`;
        const metaRes = await fetch(fsidUrl, {
          headers: { 'user-agent': UA, Cookie: cookie, Referer: 'https://pan.baidu.com/disk/main' },
          signal: AbortSignal.timeout(10_000),
        });
        if (metaRes.ok) {
          const metaJson = (await metaRes.json().catch(() => ({}))) as {
            info?: Array<{ thumbs?: { url3?: string; url2?: string; url1?: string } }>;
          };
          const t = metaJson.info?.[0]?.thumbs;
          thumbUrl = t?.url3 || t?.url2 || t?.url1;
        }
      }
      if (!thumbUrl) return null;

      const res = await fetch(thumbUrl, {
        headers: { 'user-agent': UA, Cookie: cookie, Referer: 'https://pan.baidu.com/disk/main' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return null;
      const ct = (res.headers.get('content-type') || '').split(';')[0].trim();
      if (!ct.startsWith('image/')) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 512) return null;

      const result: CachedImg = { buf, ct, expiresAt: Date.now() + IMG_TTL_MS };
      putImgCache(cacheKey, result);
      return result;
    } catch {
      return null;
    } finally {
      imgInFlight.delete(cacheKey);
    }
  })();

  imgInFlight.set(cacheKey, work);
  return work;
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

  const realImg = await fetchBaiduVideoThumb(entry, file, cloudConfig);
  if (realImg) {
    res
      .status(200)
      .set({
        'Content-Type': realImg.ct,
        'Content-Length': String(realImg.buf.length),
        'Cache-Control': 'public, max-age=86400',
      })
      .send(realImg.buf);
    return;
  }

  const svg = renderDynamicCoverSvg({
    examCategory: entry.course.examCategory,
    subjectLabel: `${entry.course.subjectLabel} · ${entry.course.module}`,
    teacher: entry.course.teacher,
    title: entry.course.title,
    subtitle: firstEp?.title,
    badge: `共 ${entry.course.episodes.length} 集`,
  });
  res
    .status(200)
    .set({
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=86400',
    })
    .send(svg);
}

export async function serveEpisodeCover(
  db: Database,
  cloudConfig: RuntimeCloudConfig | undefined,
  req: Request,
  res: Response,
) {
  const entry = findEpisode(db, String(req.params.courseId), String(req.params.episodeId));
  const file = byId(entry.files, entry.episode.remoteFileId, '远端文件');

  const realImg = await fetchBaiduVideoThumb(entry, file, cloudConfig);
  if (realImg) {
    res
      .status(200)
      .set({
        'Content-Type': realImg.ct,
        'Content-Length': String(realImg.buf.length),
        'Cache-Control': 'public, max-age=86400',
      })
      .send(realImg.buf);
    return;
  }

  const svg = renderDynamicCoverSvg({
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
  res
    .status(200)
    .set({
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=86400',
    })
    .send(svg);
}
