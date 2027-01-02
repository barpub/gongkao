import { z } from 'zod';
import { exchangeNetdiskCookie, parseCookieString } from '../baidu-qr.js';
import type { RuntimeCloudConfig } from '../cloud-config.js';
import { ApiError, type RemoteFile } from '../model.js';
import type { BaiduM3u8Quality } from '../types.js';
import { BaseShareAdapter, type NativeItem, type ShareSession } from './base.js';
import { browserAgent, fileSize, modified, readJson, readMetadata, remoteId } from './metadata.js';
import type { OpenList } from './openlist.js';
import { parseShareUrl, type M3u8Playlist, type SourceConfig } from './share.js';

const verifySchema = z.object({ errno: z.literal(0), randsk: z.string().min(1) });
const fileSchema = z.object({
  fs_id: remoteId, server_filename: z.string(), isdir: z.coerce.number(), size: fileSize, server_mtime: modified,
  path: z.string().optional(), dlink: z.string().optional(),
});
const listSchema = z.object({ errno: z.literal(0), list: z.array(fileSchema) });
const linkSchema = z.object({ errno: z.literal(0), list: z.array(z.object({ dlink: z.string().min(1) })).min(1) });

interface BaiduShareContext {
  origin: string;
  referer: string;
  headers: Record<string, string>;
  uk: string;
  shareid: string;
  sign?: string;
  timestamp?: string;
  sekey: string;
}

const EXPIRED_SHARE_PATTERNS = [
  /<title[^>]*>[^<]*链接不存在[^<]*<\/title>/i,
  /分享的文件已经被取消/,
  /啊哦，你来晚了/,
  /该分享文件已过期/,
  /此链接分享内容可能因为涉及侵权/,
  /分享链接已失效/,
  /页面不存在/,
];

function isExpiredBaiduShareHtml(html: string): boolean {
  return EXPIRED_SHARE_PATTERNS.some(re => re.test(html));
}

export class BaiduShareAdapter extends BaseShareAdapter {
  readonly provider = 'baidu';
  private netdiskCookieCache: { bduss: string; cookie: string; expiresAt: number } | null = null;

  constructor(
    cookie: string,
    bridge: OpenList,
    private readonly publicListFlag = false,
    private readonly runtime?: RuntimeCloudConfig,
  ) {
    super(cookie, bridge);
  }

  protected override currentCookie(): string {
    return this.runtime ? this.runtime.baiduCookie : this.cookie;
  }

  /**
   * Ensure the configured Baidu cookie carries a genuine pan.baidu.com STOKEN + PANPSC
   * (passport QR login returns a passport-scoped STOKEN which pan.baidu.com /api/streaming rejects).
   */
  private async ensureNetdiskCookie(forceRefresh = false): Promise<string> {
    const raw = this.currentCookie();
    if (!raw) return '';
    const jar = parseCookieString(raw);
    const bduss = jar.get('BDUSS') || jar.get('BDUSS_BFESS') || '';
    if (!bduss || bduss.length < 40) return raw;
    if (!forceRefresh && jar.has('PANPSC') && jar.has('STOKEN')) {
      return raw;
    }
    if (!forceRefresh && this.netdiskCookieCache && this.netdiskCookieCache.bduss === bduss && this.netdiskCookieCache.expiresAt > Date.now()) {
      return this.netdiskCookieCache.cookie;
    }
    try {
      const exchanged = await exchangeNetdiskCookie(raw);
      if (exchanged && exchanged.includes('STOKEN=')) {
        this.netdiskCookieCache = {
          bduss,
          cookie: exchanged,
          expiresAt: Date.now() + 6 * 3600_000,
        };
        return exchanged;
      }
    } catch {
      // Keep raw cookie if exchange fails transiently
    }
    return raw;
  }

  protected override canListPublic(): boolean {
    return this.runtime ? this.runtime.baiduPublicList : this.publicListFlag;
  }

  canM3u8(source: SourceConfig): boolean {
    const { demo } = parseShareUrl(source.shareUrl, this.provider);
    return !demo && Boolean(this.currentCookie());
  }

  async checkShareAlive(source: SourceConfig): Promise<{ alive: boolean; reason?: string }> {
    const { shareId, demo } = parseShareUrl(source.shareUrl, this.provider);
    if (demo) return { alive: false, reason: '内置演示占位链接（非真实网盘分享）' };
    const url = `https://pan.baidu.com/s/${shareId}`;
    const res = await fetch(url, {
      headers: { 'user-agent': browserAgent },
      redirect: 'follow',
      signal: AbortSignal.timeout(12_000),
    });
    if (res.status === 404 || res.status === 410) {
      return { alive: false, reason: `百度网盘分享链接已失效 (HTTP ${res.status})` };
    }
    const html = await res.text();
    if (isExpiredBaiduShareHtml(html)) {
      return { alive: false, reason: '百度网盘分享链接已失效或已被取消（链接不存在）' };
    }
    return { alive: true };
  }

  private async guestCookie(referer: string): Promise<string> {
    const res = await fetch(referer, {
      headers: { 'user-agent': browserAgent }, redirect: 'manual', signal: AbortSignal.timeout(10_000),
    });
    await res.body?.cancel();
    const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    return cookies.map(c => c.split(';')[0]).filter(Boolean).join('; ');
  }

  private async establishContext(shareId: string, password: string): Promise<BaiduShareContext> {
    const origin = 'https://pan.baidu.com';
    const referer = `${origin}/s/${shareId}`;
    const params = { web: '1', clienttype: '0', app_id: '250528', channel: 'chunlei' };
    const configuredCookie = this.currentCookie();
    const baseCookie = configuredCookie || (this.canListPublic() ? await this.guestCookie(referer) : '');
    const headers: Record<string, string> = { Cookie: baseCookie, Referer: referer };
    let sekey = '';
    if (password) {
      const verify = await readJson(origin + '/share/verify', verifySchema, {
        headers, params: { ...params, surl: shareId.replace(/^1/, '') }, form: { pwd: password, vcode: '', vcode_str: '' },
      });
      sekey = decodeURIComponent(verify.randsk);
      headers.Cookie = baseCookie ? `${baseCookie}; BDCLND=${encodeURIComponent(sekey)}` : `BDCLND=${encodeURIComponent(sekey)}`;
    }
    // Read only the share page's scalar metadata. Never execute scripts from the page.
    const page = await readMetadata(referer, { headers, html: true });
    if (isExpiredBaiduShareHtml(page)) {
      throw new ApiError(410, '百度网盘分享链接已失效或已被取消（链接不存在）');
    }
    // Real Baidu pages include "uk":0 for anonymous viewers before "share_uk":"<owner>". Prioritize share_uk and non-zero IDs.
    const uk = page.match(/['"](?:share_uk|SHARE_UK|shareUk)['"]\s*:\s*['"]?([1-9]\d*)/)?.[1]
      || page.match(/['"]uk['"]\s*:\s*['"]?([1-9]\d*)/)?.[1];
    const shareid = page.match(/['"](?:shareid|share_id|SHARE_ID)['"]\s*:\s*['"]?([1-9]\d*)/)?.[1];
    const sign = page.match(/['"]sign['"]\s*:\s*['"]([^'"]+)['"]/)?.[1];
    const timestamp = page.match(/['"]timestamp['"]\s*:\s*['"]?(\d+)/)?.[1];
    if (!uk || !shareid) throw new ApiError(502, '百度分享页未提供有效目录标识，请检查分享链接和站端凭证');
    return { origin, referer, headers, uk, shareid, sign, timestamp, sekey };
  }

  protected async open(shareId: string, password: string): Promise<ShareSession> {
    const { origin, referer, headers, uk, shareid, sign, timestamp, sekey } = await this.establishContext(shareId, password);
    const params = { web: '1', clienttype: '0', app_id: '250528', channel: 'chunlei' };
    const children = async (parent: string) => {
      const rows: NativeItem[] = [];
      for (let index = 1; index <= 100; index++) {
        const path: Record<string, string> = parent === '/' ? { root: '1' } : { dir: parent };
        const { list } = await readJson(origin + '/share/list', listSchema, {
          headers, params: { ...params, ...path, uk, shareid, order: 'name', desc: '0', page: String(index), num: '100' },
        });
        for (const file of list) {
          rows.push({
            id: file.isdir ? file.path ?? `${parent}/${file.server_filename}` : file.fs_id,
            name: file.server_filename, directory: Boolean(file.isdir), size: file.size, modifiedAt: file.server_mtime,
            fullPath: file.path,
            download: async () => {
              if (file.dlink) return { url: file.dlink, referer };
              if (!sign || !timestamp || !/^\d+$/.test(file.fs_id)) throw new ApiError(502, '百度网盘未返回播放签名');
              const result = await readJson(origin + '/api/sharedownload', linkSchema, {
                headers, params: { ...params, sign, timestamp },
                form: {
                  encrypt: '0', product: 'share', primaryid: shareid, uk, fid_list: `[${file.fs_id}]`,
                  extra: JSON.stringify({ sekey }),
                },
              });
              return { url: result.list[0].dlink, referer };
            },
          });
        }
        if (list.length < 100) return rows;
      }
      throw new ApiError(502, '百度网盘目录分页不完整');
    };
    return { root: '/', children };
  }

  private async requestM3u8Endpoint(
    endpoint: string,
    query: URLSearchParams,
    headers: Record<string, string>,
    actualQuality?: BaiduM3u8Quality,
  ): Promise<{ playlist?: M3u8Playlist; errno?: number; errmsg?: string }> {
    const fetchOnce = async () => {
      const url = `${endpoint}?${query.toString()}`;
      const res = await fetch(url, {
        headers: { 'user-agent': browserAgent, ...headers },
        redirect: 'error',
        signal: AbortSignal.timeout(12_000),
      });
      const text = await res.text();
      return { url, ok: res.ok, text };
    };

    let attempt = await fetchOnce();
    if (attempt.ok && attempt.text.trimStart().startsWith('#EXTM3U')) {
      return {
        playlist: {
          playlist: attempt.text,
          baseUrl: attempt.url,
          referer: headers.Referer,
          cookie: headers.Cookie,
          actualQuality,
        },
      };
    }

    try {
      const parsed = JSON.parse(attempt.text) as { errno?: number; errmsg?: string; adToken?: string };
      // Baidu returns errno=133 with an adToken when playback requires the 2-step token handshake.
      if (parsed.adToken) {
        query.set('adToken', parsed.adToken);
        attempt = await fetchOnce();
        if (attempt.ok && attempt.text.trimStart().startsWith('#EXTM3U')) {
          return {
            playlist: {
              playlist: attempt.text,
              baseUrl: attempt.url,
              referer: headers.Referer,
              cookie: headers.Cookie,
              actualQuality,
            },
          };
        }
        try {
          const parsed2 = JSON.parse(attempt.text) as { errno?: number; errmsg?: string };
          return { errno: parsed2.errno, errmsg: parsed2.errmsg };
        } catch {
          return {};
        }
      }
      return { errno: parsed.errno, errmsg: parsed.errmsg };
    } catch {
      return {};
    }
  }

  async resolveM3u8(source: SourceConfig, file: RemoteFile, qualityOverride?: BaiduM3u8Quality): Promise<M3u8Playlist> {
    if (!this.currentCookie()) {
      throw new ApiError(401, '尚未配置站端 BAIDU_COOKIE，无法抓取百度 M3U8 流');
    }
    if (!/^\d+$/.test(file.id)) {
      throw new ApiError(400, '该选集缺少有效的百度文件 ID (fs_id)');
    }
    const preferred = qualityOverride ?? this.runtime?.baiduM3u8Quality ?? 'M3U8_AUTO_480';
    const qualities: BaiduM3u8Quality[] = Array.from(
      new Set([preferred, 'M3U8_AUTO_480', 'M3U8_AUTO_360', 'M3U8_FLV_264_480', 'M3U8_AUTO_720'] as BaiduM3u8Quality[]),
    );

    let lastErr = '百度网盘未返回有效 M3U8 播放列表（可能是 Cookie 已过期或触发风控）';

    // Strategy 1: Owner's own Baidu Pan file via /api/streaming?path=<fullPath> (works for all self-shared courses without /share/streaming errno=71).
    // If the folder was moved in Baidu Netdisk (errno=31066/-9/2), look up the real current path by fs_id via /api/filemetas and retry!
    {
      let netdiskCookie = await this.ensureNetdiskCookie(false);
      const tryOwnerPath = async (targetPath: string): Promise<{ playlist?: M3u8Playlist; notFound?: boolean }> => {
        let retriedAuth = false;
        for (let i = 0; i < qualities.length; i++) {
          const type = qualities[i];
          const query = new URLSearchParams({
            path: targetPath,
            type,
            isplayer: '1',
            check_blue: '1',
            ehps: '0',
            adToken: '',
            web: '1',
            clienttype: '0',
            app_id: '250528',
            channel: 'chunlei',
          });
          const result = await this.requestM3u8Endpoint(
            'https://pan.baidu.com/api/streaming',
            query,
            { Cookie: netdiskCookie, Referer: 'https://pan.baidu.com/disk/main' },
            type,
          );
          if (result.playlist) {
            this.runtime?.clearAuthError();
            return { playlist: result.playlist };
          }
          if (result.errno === -6 && !retriedAuth) {
            retriedAuth = true;
            netdiskCookie = await this.ensureNetdiskCookie(true);
            i--;
            continue;
          }
          if (result.errno === 31066 || result.errno === -9 || result.errno === 2) {
            return { notFound: true };
          }
          if (result.errno !== undefined) {
            lastErr = `百度 M3U8 接口返回错误 (errno=${result.errno}${result.errmsg ? `: ${result.errmsg}` : ''})`;
          }
        }
        return {};
      };

      let needFsidLookup = !file.fullPath || !file.fullPath.startsWith('/');
      if (file.fullPath && file.fullPath.startsWith('/')) {
        const res1 = await tryOwnerPath(file.fullPath);
        if (res1.playlist) return res1.playlist;
        if (res1.notFound) needFsidLookup = true;
      }

      if (needFsidLookup && /^\d+$/.test(file.id)) {
        try {
          const fsidUrl = `https://pan.baidu.com/api/filemetas?fsids=${encodeURIComponent(`[${file.id}]`)}&web=1&app_id=250528&clienttype=0`;
          const metaRes = await fetch(fsidUrl, {
            headers: { 'user-agent': browserAgent, Cookie: netdiskCookie, Referer: 'https://pan.baidu.com/disk/main' },
            signal: AbortSignal.timeout(10_000),
          });
          const metaJson = (await metaRes.json().catch(() => ({}))) as { info?: Array<{ path?: string }> };
          const currentPath = metaJson.info?.[0]?.path;
          if (currentPath && currentPath.startsWith('/') && currentPath !== file.fullPath) {
            const res2 = await tryOwnerPath(currentPath);
            if (res2.playlist) return res2.playlist;
          }
        } catch {
          // fall through to Strategy 2
        }
      }
    }

    // Strategy 2: Third-party share fallback via /share/streaming.
    const { shareId, password } = parseShareUrl(source.shareUrl, this.provider);
    const ctx = await this.establishContext(shareId, source.extractCode || password);
    for (const type of qualities) {
      const query = new URLSearchParams({
        uk: ctx.uk,
        shareid: ctx.shareid,
        fid: file.id,
        type,
        isplayer: '1',
        check_blue: '1',
        ehps: '0',
        adToken: '',
        web: '1',
        clienttype: '0',
        app_id: '250528',
        channel: 'chunlei',
      });
      if (ctx.sign) query.set('sign', ctx.sign);
      if (ctx.timestamp) query.set('timestamp', ctx.timestamp);
      const result = await this.requestM3u8Endpoint(`${ctx.origin}/share/streaming`, query, ctx.headers, type);
      if (result.playlist) {
        this.runtime?.clearAuthError();
        return result.playlist;
      }
      if (result.errno === -6 || result.errno === 2 || result.errno === 31066) {
        lastErr = `百度凭证已失效或权限不足 (errno=${result.errno})，请在管理后台更新 BAIDU_COOKIE 或改用 OpenList`;
        this.runtime?.recordAuthError(lastErr);
        break;
      }
      if (result.errno !== undefined) {
        lastErr = `百度 M3U8 接口返回错误 (errno=${result.errno}${result.errmsg ? `: ${result.errmsg}` : ''})`;
      }
    }
    throw new ApiError(502, lastErr);
  }
}
