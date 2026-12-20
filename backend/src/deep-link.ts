import { browserAgent } from './adapters/metadata.js';
import { parseShareUrl, type SourceConfig } from './adapters/share.js';
import type { RuntimeCloudConfig } from './cloud-config.js';
import { buildProviderDeepLink } from './handout-matcher.js';
import type { RemoteFile } from './model.js';

const FOLDER_CACHE_TTL_MS = 6 * 3600_000;
const QUARK_STOKEN_TTL_MS = 15 * 60_000;
const QUARK_PUBLIC_API = 'https://drive-h.quark.cn';

interface BaiduShareRootInfo {
  uk: string;
  roots: Array<{ fsId: string; name: string; fullPath: string }>;
  expiresAt: number;
}

function normalizeDirPath(raw?: string): string {
  if (!raw) return '';
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/+$/, '');
  if (!cleaned || cleaned === '/') return '';
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
}

export function folderOfFilePath(fullPath?: string): string | undefined {
  if (!fullPath) return undefined;
  const cleaned = fullPath.trim().replace(/\\/g, '/').replace(/\/+/g, '/');
  const idx = cleaned.lastIndexOf('/');
  return idx > 0 ? cleaned.slice(0, idx) : '/';
}

export function shortFolderLabel(folderPath?: string): string | undefined {
  const norm = normalizeDirPath(folderPath);
  if (!norm) return undefined;
  const parts = norm.split('/').filter(Boolean);
  return parts[parts.length - 1];
}

export class DeepLinkResolver {
  private readonly quarkStokenCache = new Map<string, { stoken: string; expiresAt: number }>();
  private readonly quarkFolderFidCache = new Map<string, { fid: string; expiresAt: number }>();
  private readonly baiduRootCache = new Map<string, BaiduShareRootInfo>();
  private readonly inFlight = new Map<string, Promise<string>>();

  constructor(private readonly cloudConfig?: RuntimeCloudConfig) {}

  clearCache() {
    this.quarkStokenCache.clear();
    this.quarkFolderFidCache.clear();
    this.baiduRootCache.clear();
  }

  /**
   * Resolve an exact subfolder deep link for Baidu or Quark live shares.
   * Never throws and never makes network calls for demo shares.
   */
  async resolve(source: SourceConfig, folderPath?: string, fallbackFile?: RemoteFile, maxWaitMs?: number): Promise<string> {
    const fallback = fallbackFile ? buildProviderDeepLink(source, fallbackFile) || source.shareUrl : source.shareUrl;
    const { demo, shareId, password } = parseShareUrl(source.shareUrl, source.provider);
    if (demo) return fallback;

    const dir = normalizeDirPath(folderPath || folderOfFilePath(fallbackFile?.fullPath) || source.folderPath);
    if (!dir) return fallback;

    if (source.provider !== 'quark' && source.provider !== 'baidu') {
      return fallback;
    }
    // Respect offline/test boundary for Baidu: only query pan.baidu.com when site Baidu credential or public listing is enabled
    if (source.provider === 'baidu' && !this.cloudConfig?.baiduCookie && !this.cloudConfig?.baiduPublicList) {
      return fallback;
    }

    const passcode = source.extractCode || password || '';
    const key = `${source.provider}:${shareId}:${dir}`;
    let work = this.inFlight.get(key);
    if (!work) {
      work = (async () => {
        try {
          if (source.provider === 'quark') {
            const resolved = await this.resolveQuarkFolderUrl(shareId, passcode, dir);
            return resolved || fallback;
          }
          const resolved = await this.resolveBaiduFolderUrl(source.shareUrl, shareId, passcode, dir);
          return resolved || fallback;
        } catch {
          return fallback;
        } finally {
          this.inFlight.delete(key);
        }
      })();
      this.inFlight.set(key, work);
    }

    if (maxWaitMs && maxWaitMs > 0) {
      return Promise.race([
        work,
        new Promise<string>(resolve => setTimeout(() => resolve(fallback), maxWaitMs).unref()),
      ]);
    }
    return work;
  }

  private async getQuarkStoken(shareId: string, passcode: string): Promise<string | null> {
    const cached = this.quarkStokenCache.get(shareId);
    if (cached && cached.expiresAt > Date.now()) return cached.stoken;

    const res = await fetch(`${QUARK_PUBLIC_API}/1/clouddrive/share/sharepage/token?pr=ucpro&fr=pc&uc_param_str=`, {
      method: 'POST',
      headers: {
        'User-Agent': browserAgent,
        'Content-Type': 'application/json',
        Referer: 'https://pan.quark.cn/',
        Origin: 'https://pan.quark.cn',
      },
      body: JSON.stringify({ pwd_id: shareId, passcode }),
      signal: AbortSignal.timeout(12_000),
    });
    const json = (await res.json().catch(() => ({}))) as { data?: { stoken?: string } };
    const stoken = json.data?.stoken;
    if (!stoken) return null;
    if (this.quarkStokenCache.size > 128) this.quarkStokenCache.delete(this.quarkStokenCache.keys().next().value!);
    this.quarkStokenCache.set(shareId, { stoken, expiresAt: Date.now() + QUARK_STOKEN_TTL_MS });
    return stoken;
  }

  private buildQuarkDeepUrl(shareId: string, passcode: string, folderFid: string): string {
    const base = passcode
      ? `https://pan.quark.cn/s/${shareId}?pwd=${encodeURIComponent(passcode)}`
      : `https://pan.quark.cn/s/${shareId}`;
    return `${base}#/list/share/${folderFid}`;
  }

  private async resolveQuarkFolderUrl(shareId: string, passcode: string, dirPath: string): Promise<string | null> {
    const now = Date.now();
    const directKey = `${shareId}:${dirPath}`;
    const directHit = this.quarkFolderFidCache.get(directKey);
    if (directHit && directHit.expiresAt > now) {
      return this.buildQuarkDeepUrl(shareId, passcode, directHit.fid);
    }

    const segments = dirPath.split('/').filter(Boolean);
    if (!segments.length) return null;

    // Start from the deepest cached ancestor prefix to minimize API hops
    let pdirFid = '0';
    let startIdx = 0;
    for (let i = segments.length - 1; i >= 1; i--) {
      const prefixPath = '/' + segments.slice(0, i).join('/');
      const hit = this.quarkFolderFidCache.get(`${shareId}:${prefixPath}`);
      if (hit && hit.expiresAt > now) {
        pdirFid = hit.fid;
        startIdx = i;
        break;
      }
    }

    const stoken = await this.getQuarkStoken(shareId, passcode);
    if (!stoken) return null;

    let currentPrefix = startIdx > 0 ? '/' + segments.slice(0, startIdx).join('/') : '';
    for (let i = startIdx; i < segments.length; i++) {
      const targetName = segments[i];
      let matchedFid: string | undefined;
      for (let page = 1; page <= 10; page++) {
        const url = `${QUARK_PUBLIC_API}/1/clouddrive/share/sharepage/detail?pr=ucpro&fr=pc&pwd_id=${encodeURIComponent(shareId)}&stoken=${encodeURIComponent(stoken)}&pdir_fid=${encodeURIComponent(pdirFid)}&_page=${page}&_size=200&_fetch_total=1&_sort=file_type:asc,file_name:asc&force=0`;
        const res = await fetch(url, {
          headers: { 'User-Agent': browserAgent, Referer: 'https://pan.quark.cn/' },
          signal: AbortSignal.timeout(12_000),
        });
        const json = (await res.json().catch(() => ({}))) as {
          data?: { list?: Array<{ fid?: string; file_name?: string; dir?: boolean; file_type?: number }> };
          metadata?: { _total?: number };
        };
        const list = json.data?.list || [];
        for (const item of list) {
          const isDir = item.dir ?? item.file_type === 0;
          if (!isDir || !item.fid || !item.file_name) continue;
          const childPath = `${currentPrefix}/${item.file_name}`;
          if (this.quarkFolderFidCache.size > 4000) {
            this.quarkFolderFidCache.delete(this.quarkFolderFidCache.keys().next().value!);
          }
          this.quarkFolderFidCache.set(`${shareId}:${childPath}`, {
            fid: item.fid,
            expiresAt: Date.now() + FOLDER_CACHE_TTL_MS,
          });
          if (item.file_name === targetName) {
            matchedFid = item.fid;
          }
        }
        if (matchedFid) break;
        const total = Number(json.metadata?._total ?? 0);
        if (list.length < 200 || (total > 0 && page * 200 >= total)) break;
      }
      if (!matchedFid) return null;
      pdirFid = matchedFid;
      currentPrefix = `${currentPrefix}/${targetName}`;
    }

    return this.buildQuarkDeepUrl(shareId, passcode, pdirFid);
  }

  private async getBaiduRootInfo(shareId: string, passcode: string): Promise<BaiduShareRootInfo | null> {
    const cached = this.baiduRootCache.get(shareId);
    if (cached && cached.expiresAt > Date.now()) return cached;

    const origin = 'https://pan.baidu.com';
    const referer = `${origin}/s/${shareId}`;
    let cookie = this.cloudConfig?.baiduCookie || '';

    if (!cookie) {
      const guestRes = await fetch(referer, {
        headers: { 'User-Agent': browserAgent },
        redirect: 'manual',
        signal: AbortSignal.timeout(12_000),
      });
      await guestRes.body?.cancel();
      const setCookies = typeof guestRes.headers.getSetCookie === 'function' ? guestRes.headers.getSetCookie() : [];
      cookie = setCookies.map(c => c.split(';')[0]).filter(Boolean).join('; ');
    }

    if (passcode) {
      const vRes = await fetch(
        `${origin}/share/verify?web=1&clienttype=0&app_id=250528&channel=chunlei&surl=${encodeURIComponent(shareId.replace(/^1/, ''))}`,
        {
          method: 'POST',
          headers: {
            'User-Agent': browserAgent,
            'Content-Type': 'application/x-www-form-urlencoded',
            Referer: referer,
            Cookie: cookie,
          },
          body: `pwd=${encodeURIComponent(passcode)}&vcode=&vcode_str=`,
          signal: AbortSignal.timeout(12_000),
        },
      );
      const vJson = (await vRes.json().catch(() => ({}))) as { errno?: number; randsk?: string };
      if (vJson.errno === 0 && vJson.randsk) {
        const sekey = decodeURIComponent(vJson.randsk);
        cookie = cookie ? `${cookie}; BDCLND=${encodeURIComponent(sekey)}` : `BDCLND=${encodeURIComponent(sekey)}`;
      }
    }

    const pageRes = await fetch(referer, {
      headers: { 'User-Agent': browserAgent, Referer: referer, Cookie: cookie },
      signal: AbortSignal.timeout(12_000),
    });
    const html = await pageRes.text();
    const uk =
      html.match(/['"](?:share_uk|SHARE_UK|shareUk)['"]\s*:\s*['"]?([1-9]\d*)/)?.[1] ||
      html.match(/['"]uk['"]\s*:\s*['"]?([1-9]\d*)/)?.[1];
    const shareid = html.match(/['"](?:shareid|share_id|SHARE_ID)['"]\s*:\s*['"]?([1-9]\d*)/)?.[1];
    if (!uk || !shareid) return null;

    const listRes = await fetch(
      `${origin}/share/list?web=1&clienttype=0&app_id=250528&channel=chunlei&root=1&uk=${encodeURIComponent(uk)}&shareid=${encodeURIComponent(shareid)}&page=1&num=100`,
      {
        headers: { 'User-Agent': browserAgent, Referer: referer, Cookie: cookie },
        signal: AbortSignal.timeout(12_000),
      },
    );
    const listJson = (await listRes.json().catch(() => ({}))) as {
      errno?: number;
      list?: Array<{ fs_id?: string | number; server_filename?: string; path?: string; isdir?: number | string }>;
    };
    const roots = (listJson.list || [])
      .filter(item => item.fs_id && item.server_filename)
      .map(item => ({
        fsId: String(item.fs_id),
        name: String(item.server_filename),
        fullPath: normalizeDirPath(item.path || `/${item.server_filename}`),
      }));
    if (!roots.length) return null;

    const info: BaiduShareRootInfo = { uk, roots, expiresAt: Date.now() + FOLDER_CACHE_TTL_MS };
    if (this.baiduRootCache.size > 128) this.baiduRootCache.delete(this.baiduRootCache.keys().next().value!);
    this.baiduRootCache.set(shareId, info);
    return info;
  }

  private async resolveBaiduFolderUrl(
    shareUrl: string,
    shareId: string,
    passcode: string,
    dirPath: string,
  ): Promise<string | null> {
    const base = URL.parse(shareUrl);
    if (!base) return null;
    if (passcode && !base.searchParams.has('pwd')) {
      base.searchParams.set('pwd', passcode);
    }
    base.hash = '';

    const rootInfo = await this.getBaiduRootInfo(shareId, passcode);
    if (!rootInfo) return null;

    const matched =
      rootInfo.roots.find(r => dirPath === r.fullPath || dirPath.startsWith(`${r.fullPath}/`)) ||
      rootInfo.roots.find(r => dirPath === `/${r.name}` || dirPath.startsWith(`/${r.name}/`));
    if (!matched) return null;

    const parentPath = `/sharelink${rootInfo.uk}-${matched.fsId}`;
    const sub =
      dirPath === matched.fullPath || dirPath.startsWith(`${matched.fullPath}/`)
        ? dirPath.slice(matched.fullPath.length)
        : dirPath.slice(matched.name.length + 1);
    const fullSharePath = `${parentPath}/${matched.name}${sub}`;
    return `${base.href}#list/path=${encodeURIComponent(fullSharePath)}&vmode=list&parentPath=${encodeURIComponent(parentPath)}`;
  }
}
