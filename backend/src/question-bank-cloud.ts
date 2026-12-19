import type { Adapters } from './adapters/index.js';
import { exchangeNetdiskCookie, parseCookieString } from './baidu-qr.js';
import type { RuntimeCloudConfig } from './cloud-config.js';
import { ApiError } from './model.js';
import type { CourseQuestion, EpisodeQuestionBankRef, ShenlunMaterialPage } from './types.js';

export interface CloudQuestionBankFile {
  schema: 'kaogong-questions/v1';
  courseId: string;
  episodeId: string;
  episodeTitle: string;
  remoteFileId: string;
  remoteFileName: string;
  durationSec: number;
  sourceHandoutName: string;
  parseMode: 'xingce_mcq' | 'shenlun_paper' | 'topic_cards';
  generatedAt: string;
  questions: CourseQuestion[];
  materials?: ShenlunMaterialPage[];
}

const CACHE_TTL_MS = 10 * 60_000;
const CACHE_MAX = 200;
const cloudCache = new Map<string, { expiresAt: number; payload: CloudQuestionBankFile }>();
const netdiskCookieCache = new Map<string, { cookie: string; expiresAt: number }>();

function safePathToken(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 96) || 'item';
}

function cacheSet(key: string, payload: CloudQuestionBankFile) {
  if (cloudCache.size >= CACHE_MAX) {
    const first = cloudCache.keys().next().value;
    if (first) cloudCache.delete(first);
  }
  cloudCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, payload });
}

export function clearCloudQuestionCache(remotePath?: string) {
  if (!remotePath) {
    cloudCache.clear();
    return;
  }
  for (const key of cloudCache.keys()) {
    if (key.endsWith(`:${remotePath}`)) cloudCache.delete(key);
  }
}

async function getBaiduNetdiskCookie(rawCookie: string): Promise<string> {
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

function openlistConnection(cloudConfig?: RuntimeCloudConfig): { origin: string; token: string; password: string } | null {
  const origin = (cloudConfig?.openlistBaseUrl || '').replace(/\/+$/, '');
  if (!origin) return null;
  return {
    origin,
    token: cloudConfig?.openlistToken || '',
    password: cloudConfig?.openlistPassword || '',
  };
}

/**
 * Inspect OpenList root (`/`) to find a real writable mounted storage path (e.g. `/baidu`, `/quark`).
 * Returns null if OpenList has no storages mounted yet.
 */
async function findOpenlistWritableMount(conn: { origin: string; token: string; password: string }): Promise<string | null> {
  try {
    const res = await fetch(`${conn.origin}/api/fs/list`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(conn.token ? { Authorization: conn.token } : {}),
      },
      body: JSON.stringify({ path: '/', password: conn.password, page: 1, per_page: 20, refresh: false }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      code?: number;
      data?: { content?: Array<{ name: string; is_dir: boolean }> | null };
    };
    if (json.code !== 200 || !json.data?.content?.length) return null;
    const dirs = json.data.content.filter(item => item.is_dir && item.name);
    if (!dirs.length) return null;
    // Prefer a mount named kaogong/baidu/questions, else first mounted drive.
    const preferred =
      dirs.find(d => /kaogong|questions|baidu/i.test(d.name)) ||
      dirs[0];
    return `/${preferred.name.replace(/^\/+|\/+$/g, '')}`;
  } catch {
    return null;
  }
}

async function ensureOpenlistDir(conn: { origin: string; token: string }, dirPath: string): Promise<void> {
  const segments = dirPath.split('/').filter(Boolean);
  let cur = '';
  for (const seg of segments) {
    cur += `/${seg}`;
    // Skip root mount segment itself; create subdirectories cleanly.
    if (cur.split('/').filter(Boolean).length <= 1) continue;
    try {
      await fetch(`${conn.origin}/api/fs/mkdir`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(conn.token ? { Authorization: conn.token } : {}),
        },
        body: JSON.stringify({ path: cur }),
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      // Directory may already exist
    }
  }
}

/**
 * Upload machine-readable `kaogong-questions/v1` `.kgq.json` to cloud storage:
 * 1) Prefer OpenList `/api/fs/put` (works with any mounted drive: Baidu/Quark/UC/Aliyun/123Pan)
 * 2) Automatically fall back to Baidu PCS direct upload when OpenList has no storage mounted yet
 * 3) Fall back to `storage: 'local'` only if no cloud drive is configured at all.
 */
export async function uploadQuestionBankToCloud(
  payload: CloudQuestionBankFile,
  _adapters: Adapters | undefined,
  cloudConfig?: RuntimeCloudConfig,
): Promise<EpisodeQuestionBankRef> {
  const jsonText = JSON.stringify(payload, null, 2);
  const bodyBuf = Buffer.from(jsonText, 'utf8');
  const fileName = `${safePathToken(payload.episodeId)}.kgq.json`;
  const courseDir = safePathToken(payload.courseId);

  // Channel 1: OpenList /api/fs/put (when OpenList is enabled AND has a mounted cloud drive)
  const ol = openlistConnection(cloudConfig);
  if (ol && ol.token) {
    const mount = await findOpenlistWritableMount(ol);
    if (mount) {
      const targetDir = `${mount}/kaogong-questions/${courseDir}`;
      const remotePath = `${targetDir}/${fileName}`;
      try {
        await ensureOpenlistDir(ol, targetDir);
        const putRes = await fetch(`${ol.origin}/api/fs/put`, {
          method: 'PUT',
          headers: {
            Authorization: ol.token,
            'File-Path': encodeURIComponent(remotePath),
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': String(bodyBuf.byteLength),
          },
          body: bodyBuf,
          signal: AbortSignal.timeout(20_000),
        });
        const putJson = (await putRes.json().catch(() => ({}))) as { code?: number; message?: string };
        if (putRes.ok && putJson.code === 200) {
          cacheSet(`openlist:${remotePath}`, payload);
          return {
            schema: 'kaogong-questions/v1',
            storage: 'openlist',
            remotePath,
            openlistUrl: `${ol.origin}/d${remotePath.split('/').map(encodeURIComponent).join('/')}`,
            sourceHandoutName: payload.sourceHandoutName,
            parseMode: payload.parseMode,
            questionCount: payload.questions.length,
            materialCount: payload.materials?.length ?? 0,
            updatedAt: payload.generatedAt,
          };
        }
      } catch (err) {
        console.warn('[question-bank-cloud] OpenList upload failed, trying Baidu PCS:', (err as Error).message);
      }
    }
  }

  // Channel 2: Baidu PCS direct upload (zero local disk storage; works immediately after Baidu QR scan!)
  if (cloudConfig?.baiduCookie) {
    const remotePath = `/我的资源/kaogong-questions/${courseDir}/${fileName}`;
    try {
      const cookie = await getBaiduNetdiskCookie(cloudConfig.baiduCookie);
      const form = new FormData();
      form.append('file', new Blob([bodyBuf], { type: 'application/json' }), fileName);
      const upUrl = `https://c.pcs.baidu.com/rest/2.0/pcs/file?method=upload&app_id=250528&ondup=overwrite&path=${encodeURIComponent(remotePath)}`;
      const res = await fetch(upUrl, {
        method: 'POST',
        headers: {
          'user-agent': 'netdisk;P2SP;3.0.10.22',
          Cookie: cookie,
        },
        body: form,
        signal: AbortSignal.timeout(20_000),
      });
      if (res.ok) {
        cacheSet(`baidu_pcs:${remotePath}`, payload);
        return {
          schema: 'kaogong-questions/v1',
          storage: 'baidu_pcs',
          remotePath,
          sourceHandoutName: payload.sourceHandoutName,
          parseMode: payload.parseMode,
          questionCount: payload.questions.length,
          materialCount: payload.materials?.length ?? 0,
          updatedAt: payload.generatedAt,
        };
      }
    } catch (err) {
      console.warn('[question-bank-cloud] Baidu PCS upload failed:', (err as Error).message);
    }
  }

  // Fallback when no writable cloud storage is configured
  return {
    schema: 'kaogong-questions/v1',
    storage: 'local',
    remotePath: `local://${courseDir}/${fileName}`,
    sourceHandoutName: payload.sourceHandoutName,
    parseMode: payload.parseMode,
    questionCount: payload.questions.length,
    materialCount: payload.materials?.length ?? 0,
    updatedAt: payload.generatedAt,
  };
}

/**
 * Fetch and hydrate a `.kgq.json` question bank directly from OpenList or Baidu PCS (with 10-min in-memory cache).
 */
export async function loadQuestionBankFromCloud(
  ref: EpisodeQuestionBankRef,
  cloudConfig?: RuntimeCloudConfig,
): Promise<CloudQuestionBankFile> {
  const cacheKey = `${ref.storage}:${ref.remotePath}`;
  const cached = cloudCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.payload;
  }

  let rawText = '';

  if (ref.storage === 'openlist') {
    const ol = openlistConnection(cloudConfig);
    if (!ol) throw new ApiError(502, 'OpenList 未配置，无法读取云端题库文件');
    const getRes = await fetch(`${ol.origin}/api/fs/get`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(ol.token ? { Authorization: ol.token } : {}),
      },
      body: JSON.stringify({ path: ref.remotePath, password: ol.password }),
      signal: AbortSignal.timeout(12_000),
    });
    const getJson = (await getRes.json().catch(() => ({}))) as {
      code?: number;
      data?: { raw_url?: string };
      message?: string;
    };
    if (!getRes.ok || getJson.code !== 200 || !getJson.data?.raw_url) {
      throw new ApiError(502, `无法从 OpenList 读取题库文件 ${ref.remotePath}（${getJson.message || getRes.status}）`);
    }
    const fileRes = await fetch(getJson.data.raw_url, { signal: AbortSignal.timeout(15_000) });
    if (!fileRes.ok) throw new ApiError(502, `下载 OpenList 题库文件失败 (HTTP ${fileRes.status})`);
    rawText = await fileRes.text();
  } else if (ref.storage === 'baidu_pcs') {
    if (!cloudConfig?.baiduCookie) throw new ApiError(401, '缺少百度网盘凭证，无法读取云端题库文件');
    const cookie = await getBaiduNetdiskCookie(cloudConfig.baiduCookie);
    const dlUrl = `https://d.pcs.baidu.com/rest/2.0/pcs/file?method=download&app_id=250528&path=${encodeURIComponent(ref.remotePath)}`;
    let fileRes = await fetch(dlUrl, {
      headers: { 'user-agent': 'pan.baidu.com', Cookie: cookie },
      signal: AbortSignal.timeout(15_000),
    });
    if (!fileRes.ok) {
      const metaUrl = `https://pan.baidu.com/api/filemetas?dlink=1&target=${encodeURIComponent(JSON.stringify([ref.remotePath]))}&web=1&app_id=250528&clienttype=0`;
      const metaRes = await fetch(metaUrl, {
        headers: { 'user-agent': 'Mozilla/5.0', Cookie: cookie, Referer: 'https://pan.baidu.com/disk/main' },
        signal: AbortSignal.timeout(10_000),
      });
      const metaJson = (await metaRes.json().catch(() => ({}))) as { info?: Array<{ dlink?: string }> };
      const dlink = metaJson.info?.[0]?.dlink;
      if (dlink) {
        fileRes = await fetch(dlink, {
          headers: { 'user-agent': 'pan.baidu.com', Cookie: cookie, Referer: 'https://pan.baidu.com/disk/main' },
          signal: AbortSignal.timeout(15_000),
        });
      }
    }
    if (!fileRes.ok) throw new ApiError(502, `从百度网盘读取题库文件失败 (HTTP ${fileRes.status})`);
    rawText = await fileRes.text();
  } else {
    throw new ApiError(404, '该题库未配置云端路径');
  }

  let parsed: CloudQuestionBankFile;
  try {
    parsed = JSON.parse(rawText) as CloudQuestionBankFile;
  } catch {
    throw new ApiError(502, '云端题库文件格式损坏，非有效 JSON');
  }
  if (parsed.schema !== 'kaogong-questions/v1' || !Array.isArray(parsed.questions)) {
    throw new ApiError(502, '云端题库文件 schema 不匹配（需为 kaogong-questions/v1）');
  }
  cacheSet(cacheKey, parsed);
  return parsed;
}
