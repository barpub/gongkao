import { z } from 'zod';
import { ApiError, type RemoteFile } from '../model.js';
import type { BaiduM3u8Quality } from '../types.js';
import { BaseShareAdapter, type NativeItem, type ShareSession } from './base.js';
import { browserAgent, fileSize, modified, readJson, remoteId } from './metadata.js';
import { parseShareUrl, type AdapterQualityOption, type M3u8Playlist, type SourceConfig, type StreamTarget } from './share.js';

const tokenSchema = z.object({ data: z.object({ stoken: z.string().min(1) }) });
const detailSchema = z.object({
  data: z.object({
    list: z.array(z.object({
      fid: remoteId, file_name: z.string(), dir: z.boolean().optional(), file_type: z.number().optional(),
      size: fileSize, updated_at: modified, share_fid_token: z.string().nullish(),
      video_duration: z.number().nonnegative().nullish(), download_url: z.string().nullish(),
    })),
  }),
  metadata: z.object({ _total: z.coerce.number().optional() }).optional(),
});
const link = z.object({ download_url: z.string().min(1) });
const linkSchema = z.object({ data: z.union([link, z.array(link).min(1)]) });

const QUARK_PC_API = 'https://drive-pc.quark.cn';
const QUARK_TEMP_DIR_NAME = 'kaogong_stream_cache';

function mergeSetCookies(baseCookie: string, setCookies: string[]): string {
  if (!setCookies.length) return baseCookie;
  const jar = new Map<string, string>();
  for (const part of baseCookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      if (k) jar.set(k, part.slice(idx + 1).trim());
    }
  }
  for (const raw of setCookies) {
    const pair = raw.split(';')[0] || '';
    const idx = pair.indexOf('=');
    if (idx > 0) {
      const k = pair.slice(0, idx).trim();
      if (k) jar.set(k, pair.slice(idx + 1).trim());
    }
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function readSetCookies(headers: Headers): string[] {
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie();
  }
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

abstract class CloudDriveAdapter extends BaseShareAdapter {
  protected abstract readonly api: string;
  protected abstract readonly publicApi: string;
  protected abstract readonly client: string;
  protected abstract readonly referer: string;

  async checkShareAlive(source: SourceConfig): Promise<{ alive: boolean; reason?: string }> {
    const { shareId, password, demo } = parseShareUrl(source.shareUrl, this.provider);
    if (demo) return { alive: false, reason: '内置演示占位链接（非真实网盘分享）' };
    const passcode = source.extractCode || password || '';
    const res = await fetch(
      `${this.publicApi}/1/clouddrive/share/sharepage/token?pr=${this.client}&fr=pc&uc_param_str=`,
      {
        method: 'POST',
        headers: {
          'User-Agent': browserAgent,
          'Content-Type': 'application/json',
          Referer: this.referer,
          Origin: this.referer.replace(/\/$/, ''),
        },
        body: JSON.stringify({ pwd_id: shareId, passcode }),
        signal: AbortSignal.timeout(12_000),
      },
    );
    const json = (await res.json().catch(() => ({}))) as { code?: number; message?: string; data?: { stoken?: string } };
    if (json.code === 0 && json.data?.stoken) {
      return { alive: true };
    }
    // Quark/UC expired or cancelled share codes (e.g. 41004/41008/41010/41011)
    if (json.code && [41004, 41008, 41010, 41011, 41003].includes(json.code)) {
      return { alive: false, reason: `${this.provider === 'quark' ? '夸克' : 'UC'}网盘分享链接已失效或已取消（${json.message || `code=${json.code}`}）` };
    }
    if (json.message && /(失效|不存在|取消|过期|删除|违规)/.test(json.message)) {
      return { alive: false, reason: `${this.provider === 'quark' ? '夸克' : 'UC'}网盘分享链接已失效：${json.message}` };
    }
    return { alive: true };
  }

  protected async open(shareId: string, password: string): Promise<ShareSession> {
    const headers = { Cookie: this.currentCookie(), Referer: this.referer };
    const params = { pr: this.client, fr: 'pc' };
    const base = this.api + '/1/clouddrive/share/sharepage';
    const token = await readJson(base + '/token', tokenSchema, {
      headers, params, body: { pwd_id: shareId, passcode: password },
    });
    const auth = { pwd_id: shareId, stoken: token.data.stoken };
    const children = async (parent: string) => {
      const rows: NativeItem[] = [];
      for (let page = 1; page <= 100; page++) {
        const result = await readJson(base + '/detail', detailSchema, {
          headers, params: {
            ...params, ...auth, pdir_fid: parent, _page: String(page), _size: '100', _fetch_total: '1',
            _sort: 'file_type:asc,file_name:asc', force: '0',
          },
        });
        for (const item of result.data.list) {
          rows.push({
            id: item.fid, name: item.file_name, size: item.size, modifiedAt: item.updated_at,
            durationSec: item.video_duration || undefined, directory: item.dir ?? item.file_type === 0,
            download: async () => {
              if (item.download_url) return { url: item.download_url, referer: this.referer };
              const { data } = await readJson(base + '/download', linkSchema, {
                headers, params, body: { ...auth, fids: [item.fid], fid_token_list: [item.share_fid_token ?? ''] },
              });
              return { url: (Array.isArray(data) ? data[0] : data).download_url, referer: this.referer };
            },
          });
        }
        const total = result.metadata?._total;
        if (total !== undefined ? rows.length >= total : result.data.list.length < 100) return rows;
        if (!result.data.list.length) break;
      }
      throw new ApiError(502, '网盘目录分页不完整');
    };
    return { root: '0', children };
  }
}

export class QuarkShareAdapter extends CloudDriveAdapter {
  readonly provider = 'quark';
  protected readonly api = 'https://drive.quark.cn';
  protected readonly publicApi = 'https://drive-h.quark.cn';
  protected readonly client = 'ucpro';
  protected readonly referer = 'https://pan.quark.cn/';

  private tempDirCache?: { cookieKey: string; fid: string; expiresAt: number };
  private savedFidCache = new Map<string, { fid: string; expiresAt: number }>();
  private playListCache = new Map<
    string,
    {
      expiresAt: number;
      result: {
        code?: number;
        playCookie: string;
        list: Array<{
          resolution?: string;
          video_info?: { url?: string; format?: string; width?: number; height?: number; size?: number; success?: boolean };
        }>;
      };
    }
  >();

  canM3u8(source: SourceConfig): boolean {
    const parsed = parseShareUrl(source.shareUrl, this.provider);
    return !parsed.demo && Boolean(this.currentCookie());
  }

  private quarkHeaders(): Record<string, string> {
    return {
      'User-Agent': browserAgent,
      'Content-Type': 'application/json',
      Referer: this.referer,
      Origin: 'https://pan.quark.cn',
      Cookie: this.currentCookie(),
    };
  }

  private async ensureTempDirFid(): Promise<string> {
    const ck = this.currentCookie().slice(0, 48);
    if (this.tempDirCache && this.tempDirCache.cookieKey === ck && this.tempDirCache.expiresAt > Date.now()) {
      return this.tempDirCache.fid;
    }
    const listRes = await fetch(
      `${QUARK_PC_API}/1/clouddrive/file/sort?pr=ucpro&fr=pc&pdir_fid=0&_page=1&_size=100&_fetch_total=1&_sort=file_type:asc,updated_at:desc`,
      { headers: this.quarkHeaders(), signal: AbortSignal.timeout(10_000) },
    );
    const listJson = (await listRes.json().catch(() => ({}))) as {
      data?: { list?: Array<{ fid?: string; file_name?: string; dir?: boolean }> };
    };
    const existing = listJson.data?.list?.find(item => item.dir && item.file_name === QUARK_TEMP_DIR_NAME);
    if (existing?.fid) {
      this.tempDirCache = { cookieKey: ck, fid: existing.fid, expiresAt: Date.now() + 30 * 60_000 };
      return existing.fid;
    }
    const mkRes = await fetch(`${QUARK_PC_API}/1/clouddrive/file?pr=ucpro&fr=pc`, {
      method: 'POST',
      headers: this.quarkHeaders(),
      body: JSON.stringify({ pdir_fid: '0', file_name: QUARK_TEMP_DIR_NAME, dir_path: '', dir_init_lock: false }),
      signal: AbortSignal.timeout(10_000),
    });
    const mkJson = (await mkRes.json().catch(() => ({}))) as { data?: { fid?: string } };
    const fid = mkJson.data?.fid;
    if (!fid) throw new ApiError(502, '夸克网盘创建临时流媒体目录失败，请检查 Cookie 是否有效');
    this.tempDirCache = { cookieKey: ck, fid, expiresAt: Date.now() + 30 * 60_000 };
    return fid;
  }

  private async lookupShareFidToken(
    shareId: string,
    passcode: string,
    targetFid: string,
    folderPath?: string,
  ): Promise<{ stoken: string; fidToken: string } | null> {
    const tokRes = await fetch(
      `${QUARK_PC_API}/1/clouddrive/share/sharepage/token?pr=ucpro&fr=pc`,
      {
        method: 'POST',
        headers: this.quarkHeaders(),
        body: JSON.stringify({ pwd_id: shareId, passcode }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    const tokJson = (await tokRes.json().catch(() => ({}))) as { data?: { stoken?: string } };
    const stoken = tokJson.data?.stoken;
    if (!stoken) return null;

    const listDir = async (pdirFid: string) => {
      const items: Array<{ fid: string; file_name: string; dir?: boolean; file_type?: number; share_fid_token?: string }> = [];
      for (let page = 1; page <= 20; page++) {
        const u = new URL(`${QUARK_PC_API}/1/clouddrive/share/sharepage/detail`);
        u.searchParams.set('pr', 'ucpro');
        u.searchParams.set('fr', 'pc');
        u.searchParams.set('pwd_id', shareId);
        u.searchParams.set('stoken', stoken);
        u.searchParams.set('pdir_fid', pdirFid);
        u.searchParams.set('_page', String(page));
        u.searchParams.set('_size', '100');
        u.searchParams.set('_fetch_total', '1');
        const r = await fetch(u, { headers: this.quarkHeaders(), signal: AbortSignal.timeout(10_000) });
        const j = (await r.json().catch(() => ({}))) as {
          data?: { list?: typeof items };
          metadata?: { _total?: number };
        };
        const batch = j.data?.list || [];
        items.push(...batch);
        const total = Number(j.metadata?._total);
        if ((Number.isFinite(total) && items.length >= total) || batch.length < 100 || batch.length === 0) break;
      }
      return items;
    };

    // Walk along folderPath segments first so we hit the target directory directly in O(depth) calls
    const segs = (folderPath || '').split('/').filter(Boolean);
    let curFid = '0';
    for (const seg of segs) {
      const children = await listDir(curFid);
      const hit = children.find(c => c.fid === targetFid);
      if (hit?.share_fid_token) return { stoken, fidToken: hit.share_fid_token };
      const sub = children.find(c => (c.dir ?? c.file_type === 0) && c.file_name === seg);
      if (!sub) break;
      curFid = sub.fid;
    }

    // BFS up to 2 levels under curFid (handles subdirectories inside course branch)
    const queue: Array<{ fid: string; depth: number }> = [{ fid: curFid, depth: 0 }];
    while (queue.length > 0) {
      const { fid, depth } = queue.shift()!;
      const children = await listDir(fid);
      const hit = children.find(c => c.fid === targetFid);
      if (hit?.share_fid_token) return { stoken, fidToken: hit.share_fid_token };
      if (depth < 2) {
        for (const c of children) {
          if (c.dir ?? c.file_type === 0) queue.push({ fid: c.fid, depth: depth + 1 });
        }
      }
    }
    return null;
  }

  private async ensureOwnDriveFid(source: SourceConfig, file: RemoteFile): Promise<string> {
    const { shareId, password } = parseShareUrl(source.shareUrl, this.provider);
    const cacheKey = `${shareId}:${file.id}`;
    const cached = this.savedFidCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.fid;

    const pdirFid = await this.ensureTempDirFid();
    const shareInfo = await this.lookupShareFidToken(
      shareId,
      source.extractCode || password || '',
      file.id,
      file.fullPath ? file.fullPath.slice(0, file.fullPath.lastIndexOf('/')) : source.folderPath,
    );
    if (!shareInfo) throw new ApiError(502, '无法定位夸克分享文件标识，请确认分享链接有效');

    const saveRes = await fetch(`${QUARK_PC_API}/1/clouddrive/share/sharepage/save?pr=ucpro&fr=pc`, {
      method: 'POST',
      headers: this.quarkHeaders(),
      body: JSON.stringify({
        fid_list: [file.id],
        fid_token_list: [shareInfo.fidToken],
        to_pdir_fid: pdirFid,
        pwd_id: shareId,
        stoken: shareInfo.stoken,
        pdir_fid: '0',
        scene: 'link',
      }),
      signal: AbortSignal.timeout(12_000),
    });
    const saveJson = (await saveRes.json().catch(() => ({}))) as {
      code?: number;
      message?: string;
      data?: { task_id?: string };
    };
    const taskId = saveJson.data?.task_id;
    if (!taskId) {
      throw new ApiError(502, `夸克云端预载播放失败：${saveJson.message || `code=${saveJson.code}`}`);
    }

    // Poll async save task (usually completes in 0.4–1.2s)
    for (let i = 0; i < 12; i++) {
      const tRes = await fetch(
        `${QUARK_PC_API}/1/clouddrive/task?pr=ucpro&fr=pc&task_id=${encodeURIComponent(taskId)}&retry_index=${i}`,
        { headers: this.quarkHeaders(), signal: AbortSignal.timeout(8_000) },
      );
      const tJson = (await tRes.json().catch(() => ({}))) as {
        data?: { status?: number; save_as?: { save_as_top_fids?: string[] } };
      };
      const savedFid = tJson.data?.save_as?.save_as_top_fids?.[0];
      if (tJson.data?.status === 2 && savedFid) {
        if (this.savedFidCache.size > 120) this.savedFidCache.delete(this.savedFidCache.keys().next().value!);
        this.savedFidCache.set(cacheKey, { fid: savedFid, expiresAt: Date.now() + 30 * 60_000 });
        return savedFid;
      }
      await new Promise(r => setTimeout(r, 400));
    }
    throw new ApiError(502, '夸克云端转码预载超时，请稍后重试');
  }

  private hasRealQuarkSession(): boolean {
    const ck = this.currentCookie();
    return /__pus=|__puus=/.test(ck);
  }

  private async fetchPlayList(fid: string, bypassCache = false): Promise<{
    code?: number;
    playCookie: string;
    list: Array<{
      resolution?: string;
      video_info?: { url?: string; format?: string; width?: number; height?: number; size?: number; success?: boolean };
    }>;
  }> {
    const cacheKey = `${this.currentCookie().slice(0, 48)}:${fid}`;
    if (!bypassCache) {
      const cached = this.playListCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.result;
      }
    }
    const res = await fetch(`${QUARK_PC_API}/1/clouddrive/file/v2/play?pr=ucpro&fr=pc`, {
      method: 'POST',
      headers: this.quarkHeaders(),
      body: JSON.stringify({
        fid,
        resolutions: 'low,normal,high,super',
        supports: 'fmp4,m3u8',
      }),
      signal: AbortSignal.timeout(12_000),
    });
    // Quark's v2/play rotates __puus and issues a required Video-Auth cookie via Set-Cookie.
    // Without forwarding these cookies, Quark's video CDN rejects playback with HTTP 412.
    const playCookie = mergeSetCookies(this.currentCookie(), readSetCookies(res.headers));
    const json = (await res.json().catch(() => ({}))) as {
      code?: number;
      data?: {
        video_list?: Array<{
          resolution?: string;
          video_info?: { url?: string; format?: string; width?: number; height?: number; size?: number; success?: boolean };
        }>;
      };
    };
    const result = {
      code: json.code,
      playCookie,
      list: (json.data?.video_list || []).filter(v => v.video_info?.url && v.video_info?.success !== false),
    };
    if (result.code === 0 && result.list.length > 0) {
      if (this.playListCache.size > 120) this.playListCache.delete(this.playListCache.keys().next().value!);
      this.playListCache.set(cacheKey, { result, expiresAt: Date.now() + 25_000 });
    }
    return result;
  }

  private static mapQuarkItemQualityId(
    resolution?: string,
    height?: number,
  ): BaiduM3u8Quality {
    const h = Number(height) || 0;
    if (h > 0) {
      if (h >= 900) return 'M3U8_AUTO_1080';
      if (h >= 640) return 'M3U8_AUTO_720';
      if (h >= 400) return 'M3U8_AUTO_480';
      return 'M3U8_AUTO_360';
    }
    if (resolution === 'super') return 'M3U8_AUTO_1080';
    if (resolution === 'high') return 'M3U8_AUTO_720';
    if (resolution === 'normal') return 'M3U8_AUTO_480';
    return 'M3U8_AUTO_360';
  }

  private static formatQuarkShortRes(resolution?: string, height?: number): string {
    const h = Number(height) || 0;
    if (h >= 1000) return '1080P';
    if (h >= 700) return '720P';
    if (h >= 500) return `${h}P`;
    if (h >= 440) return '480P';
    if (h > 0) return `${h}P`;
    if (resolution === 'super') return '1080P';
    if (resolution === 'high') return '720P';
    if (resolution === 'normal') return '480P';
    return '270P';
  }

  private static buildQualityOptions(
    list: Array<{
      resolution?: string;
      video_info?: { url?: string; format?: string; width?: number; height?: number; size?: number; success?: boolean };
    }>,
  ): AdapterQualityOption[] {
    if (!list.length) return [];
    const sorted = [...list].sort((a, b) => {
      const ha = Number(a.video_info?.height) || 0;
      const hb = Number(b.video_info?.height) || 0;
      if (hb !== ha) return hb - ha;
      const rank = (r?: string) => (r === 'super' ? 4 : r === 'high' ? 3 : r === 'normal' ? 2 : 1);
      return rank(b.resolution) - rank(a.resolution);
    });

    const maxHeight = Math.max(...sorted.map(i => Number(i.video_info?.height) || 0));
    const usedIds = new Set<BaiduM3u8Quality>();
    const allSlots: BaiduM3u8Quality[] = ['M3U8_AUTO_1080', 'M3U8_AUTO_720', 'M3U8_AUTO_480', 'M3U8_AUTO_360'];
    const options: AdapterQualityOption[] = [];

    for (const item of sorted) {
      const vi = item.video_info;
      if (!vi?.url) continue;
      const format: 'hls' | 'mp4' = vi.format === 'm3u8' ? 'hls' : 'mp4';
      const height = Number(vi.height) || undefined;
      const width = Number(vi.width) || undefined;
      let id = QuarkShareAdapter.mapQuarkItemQualityId(item.resolution, height);
      if (usedIds.has(id)) {
        const free = allSlots.find(slot => !usedIds.has(slot));
        if (!free) continue;
        id = free;
      }
      usedIds.add(id);
      const shortRes = QuarkShareAdapter.formatQuarkShortRes(item.resolution, height);
      const isHighestOriginal = format === 'mp4' && ((height || 0) >= maxHeight || options.length === 0);
      const label =
        format === 'hls'
          ? `省流 ${shortRes}`
          : isHighestOriginal
            ? `原画 ${shortRes}`
            : (height || 0) >= 480
              ? `高清 ${shortRes}`
              : `省流 ${shortRes}`;
      options.push({
        id,
        label,
        shortLabel: isHighestOriginal ? `原画·${shortRes}` : shortRes,
        width,
        height,
        format,
      });
    }
    return options;
  }

  async listQualities(source: SourceConfig, file: RemoteFile): Promise<AdapterQualityOption[]> {
    if (!this.hasRealQuarkSession()) return [];
    const isVideo = /\.(mp4|m4v|webm|mov|mkv|flv|ts|avi|wmv)$/i.test(file.name);
    if (!isVideo) return [];
    const direct = await this.fetchPlayList(file.id).catch(() => null);
    if (direct && direct.code === 0 && direct.list.length > 0) {
      return QuarkShareAdapter.buildQualityOptions(direct.list);
    }
    const { shareId } = parseShareUrl(source.shareUrl, this.provider);
    const cachedSaved = this.savedFidCache.get(`${shareId}:${file.id}`);
    if (cachedSaved && cachedSaved.expiresAt > Date.now()) {
      const saved = await this.fetchPlayList(cachedSaved.fid).catch(() => null);
      if (saved && saved.code === 0 && saved.list.length > 0) {
        return QuarkShareAdapter.buildQualityOptions(saved.list);
      }
    }
    return [];
  }

  private async requestPlayM3u8(
    fid: string,
    qualityOverride?: BaiduM3u8Quality,
  ): Promise<{ playlist?: M3u8Playlist; existsInOwnDrive: boolean }> {
    const { code, list, playCookie } = await this.fetchPlayList(fid);
    const existsInOwnDrive = code === 0;
    const m3u8Items = list.filter(v => v.video_info?.format === 'm3u8');
    if (!m3u8Items.length) return { existsInOwnDrive };

    const q = qualityOverride ?? this.runtimeConfig?.baiduM3u8Quality ?? 'M3U8_AUTO_480';
    const prefOrder =
      q === 'M3U8_AUTO_1080'
        ? ['super', 'high', 'normal', 'low']
        : q === 'M3U8_AUTO_720'
          ? ['high', 'normal', 'super', 'low']
          : ['low', 'normal', 'high', 'super'];

    let picked = m3u8Items[0];
    for (const r of prefOrder) {
      const hit = m3u8Items.find(v => v.resolution === r);
      if (hit) {
        picked = hit;
        break;
      }
    }

    const m3u8Url = picked.video_info!.url!;
    const plRes = await fetch(m3u8Url, {
      headers: {
        'User-Agent': browserAgent,
        Referer: this.referer,
        Cookie: playCookie,
      },
      signal: AbortSignal.timeout(20_000),
    });
    const text = await plRes.text();
    if (!plRes.ok || !text.trimStart().startsWith('#EXTM3U')) return { existsInOwnDrive };

    return {
      existsInOwnDrive,
      playlist: {
        playlist: text,
        baseUrl: m3u8Url,
        referer: this.referer,
        cookie: playCookie,
        actualQuality: QuarkShareAdapter.mapQuarkItemQualityId(picked.resolution, picked.video_info?.height),
      },
    };
  }

  private async requestPlayMp4(fid: string, qualityOverride?: BaiduM3u8Quality): Promise<StreamTarget | null> {
    const { code, list, playCookie } = await this.fetchPlayList(fid);
    if (code !== 0) return null;
    const mp4Items = list.filter(v => v.video_info?.format !== 'm3u8');
    if (!mp4Items.length) return null;
    // Match exact mapped quality slot first (supports multi-MP4 Quark videos like 1080P/540P/270P),
    // falling back to preference order when only 1 MP4 (original resolution) exists.
    if (qualityOverride) {
      const options = QuarkShareAdapter.buildQualityOptions(list);
      const matchedOpt = options.find(o => o.id === qualityOverride && o.format === 'mp4');
      if (matchedOpt) {
        const exact = mp4Items.find(
          v => (Number(v.video_info?.height) || undefined) === matchedOpt.height &&
               (Number(v.video_info?.width) || undefined) === matchedOpt.width,
        );
        if (exact?.video_info?.url) {
          return { url: exact.video_info.url, referer: this.referer, cookie: playCookie };
        }
      }
    }
    const prefOrder =
      qualityOverride === 'M3U8_AUTO_360'
        ? ['low', 'normal', 'high', 'super']
        : qualityOverride === 'M3U8_AUTO_480'
          ? ['normal', 'high', 'low', 'super']
          : qualityOverride === 'M3U8_AUTO_720'
            ? ['high', 'super', 'normal', 'low']
            : ['super', 'high', 'normal', 'low'];
    let picked = mp4Items[0];
    for (const r of prefOrder) {
      const hit = mp4Items.find(v => v.resolution === r);
      if (hit) {
        picked = hit;
        break;
      }
    }
    return {
      url: picked.video_info!.url!,
      referer: this.referer,
      cookie: playCookie,
    };
  }

  private async requestOwnDownloadUrl(fid: string): Promise<StreamTarget | null> {
    const dlRes = await fetch(`${QUARK_PC_API}/1/clouddrive/file/download?pr=ucpro&fr=pc`, {
      method: 'POST',
      headers: this.quarkHeaders(),
      body: JSON.stringify({ fids: [fid] }),
      signal: AbortSignal.timeout(12_000),
    });
    const dlCookie = mergeSetCookies(this.currentCookie(), readSetCookies(dlRes.headers));
    const dlJson = (await dlRes.json().catch(() => ({}))) as {
      code?: number;
      data?: Array<{ download_url?: string }>;
    };
    const dlUrl = dlJson.code === 0 ? dlJson.data?.[0]?.download_url : undefined;
    if (!dlUrl) return null;
    return { url: dlUrl, referer: this.referer, cookie: dlCookie };
  }

  async resolveM3u8(source: SourceConfig, file: RemoteFile, qualityOverride?: BaiduM3u8Quality): Promise<M3u8Playlist> {
    if (!this.currentCookie()) {
      throw new ApiError(401, '尚未配置站端夸克网盘 Cookie，请在管理后台扫码登录夸克网盘');
    }
    // 1. Try direct own-drive play first (instant for owner's own Quark shares)
    const direct = await this.requestPlayM3u8(file.id, qualityOverride).catch(() => ({
      existsInOwnDrive: false,
      playlist: undefined,
    }));
    if (direct.playlist) {
      this.runtimeConfig?.clearAuthError();
      return direct.playlist;
    }
    // If file is already in user's own drive but has no M3U8 (only native MP4), let StreamProxy fall through to native MP4 Range playback!
    if (direct.existsInOwnDrive) {
      throw new ApiError(502, '该夸克视频仅提供原生 MP4 流，自动切换原生流播放');
    }
    // 2. Third-party share: save pointer to temp folder & request M3U8
    const ownFid = await this.ensureOwnDriveFid(source, file);
    const saved = await this.requestPlayM3u8(ownFid, qualityOverride);
    if (saved.playlist) {
      this.runtimeConfig?.clearAuthError();
      return saved.playlist;
    }
    throw new ApiError(502, '夸克网盘暂未返回该视频的 M3U8 转码流');
  }

  async resolveStreamUrl(source: SourceConfig, file: RemoteFile, qualityOverride?: BaiduM3u8Quality): Promise<StreamTarget> {
    // Fast own-drive path for real Quark sessions (handles both 800MB+ MP4 via v2/play and PDF handouts via file/download)
    if (this.hasRealQuarkSession()) {
      const isVideo = /\.(mp4|m4v|webm|mov|mkv|flv|ts|avi|wmv)$/i.test(file.name);
      if (isVideo) {
        const mp4 = await this.requestPlayMp4(file.id, qualityOverride).catch(() => null);
        if (mp4) return mp4;
      } else {
        const directDl = await this.requestOwnDownloadUrl(file.id).catch(() => null);
        if (directDl) return directDl;
      }
    }

    try {
      return await super.resolveStreamUrl(source, file);
    } catch (err) {
      if (!this.hasRealQuarkSession()) throw err;
      // Fallback for third-party Quark shares: save pointer to temp folder then play MP4 or download PDF
      const ownFid = await this.ensureOwnDriveFid(source, file);
      const isVideo = /\.(mp4|m4v|webm|mov|mkv|flv|ts|avi|wmv)$/i.test(file.name);
      if (isVideo) {
        const mp4 = await this.requestPlayMp4(ownFid, qualityOverride).catch(() => null);
        if (mp4) return mp4;
      }
      const dl = await this.requestOwnDownloadUrl(ownFid).catch(() => null);
      if (dl) return dl;
      throw err;
    }
  }
}

export class UCShareAdapter extends CloudDriveAdapter {
  readonly provider = 'uc';
  protected readonly api = 'https://pc-api.uc.cn';
  protected readonly publicApi = 'https://pc-api.uc.cn';
  protected readonly client = 'UCBrowser';
  protected readonly referer = 'https://drive.uc.cn/';
}

