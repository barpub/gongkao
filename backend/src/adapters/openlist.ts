import { z } from 'zod';
import type { RuntimeCloudConfig } from '../cloud-config.js';
import { ApiError, sha256, type RemoteFile } from '../model.js';
import { parseShareUrl, providerHost, safeSegment, type SourceConfig, type StreamTarget } from './share.js';
import { fileSize, modified, readJson, remoteId } from './metadata.js';

const itemSchema = z.object({
  id: z.union([remoteId, z.literal('')]).nullish(), name: z.string(), is_dir: z.boolean(), size: fileSize, modified,
  duration: z.number().nonnegative().nullish(),
});
const listSchema = z.object({
  code: z.literal(200),
  data: z.object({ content: z.array(itemSchema).nullable(), total: z.number().int().nonnegative().optional() }),
});
const getSchema = z.object({
  code: z.literal(200),
  data: z.object({ raw_url: z.string().min(1), header: z.record(z.string(), z.union([z.string(), z.array(z.string())])).nullish() }),
});

export class OpenList {
  private readonly envConfig?: NodeJS.ProcessEnv;
  private readonly runtime?: RuntimeCloudConfig;

  constructor(source: NodeJS.ProcessEnv | RuntimeCloudConfig) {
    if ('openlistBaseUrl' in source && typeof source.openlistBaseUrl === 'string') {
      this.runtime = source as RuntimeCloudConfig;
    } else {
      this.envConfig = source as NodeJS.ProcessEnv;
    }
  }

  private get origin(): string {
    if (this.runtime) return this.runtime.openlistBaseUrl;
    const env = this.envConfig!;
    return (env.OPENLIST_BASE_URL || env.ALIST_BASE_URL || env.OPENLIST_URL || env.ALIST_URL || '').replace(/\/+$/, '');
  }

  private get root(): string {
    if (this.runtime) return this.runtime.openlistRoot;
    const env = this.envConfig!;
    return env.OPENLIST_ROOT || env.ALIST_ROOT || '/kaogong/{provider}/{shareId}';
  }

  private get headers(): Record<string, string> {
    const token = this.runtime
      ? this.runtime.openlistToken
      : (this.envConfig!.OPENLIST_TOKEN || this.envConfig!.ALIST_TOKEN || '');
    return token ? { Authorization: token } : {};
  }

  private get password(): string {
    if (this.runtime) return this.runtime.openlistPassword;
    const env = this.envConfig!;
    return env.OPENLIST_PASSWORD || env.ALIST_PASSWORD || '';
  }

  get enabled() {
    return Boolean(this.origin);
  }

  get use302Direct() {
    return this.runtime ? this.runtime.openlistUse302 : this.envConfig?.OPENLIST_USE_302 === 'true';
  }

  private directory(source: SourceConfig) {
    const { shareId } = parseShareUrl(source.shareUrl, source.provider);
    const mount = this.root.replaceAll('{provider}', source.provider).replaceAll('{shareId}', shareId);
    return ('/' + mount + '/' + source.folderPath).replace(/\/{2,}/g, '/').replace(/\/$/, '') || '/';
  }

  async testConnection(): Promise<{ ok: boolean; entryCount: number; message: string }> {
    if (!this.enabled) {
      throw new ApiError(400, '尚未填写 OpenList 服务地址');
    }
    const res = await fetch(this.origin + '/api/fs/list', {
      method: 'POST',
      headers: { ...this.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: '/', password: this.password, page: 1, per_page: 20, refresh: false }),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json()) as { code?: number; message?: string; data?: { content?: unknown[] | null } };
    if (json.code === 200) {
      const count = json.data?.content?.length ?? 0;
      return { ok: true, entryCount: count, message: `OpenList 连接成功！根目录可见 ${count} 个挂载项。` };
    }
    if (json.code === 500 && /add a storage|no storage|empty/i.test(json.message || '')) {
      return { ok: true, entryCount: 0, message: 'OpenList 连接成功！当前尚未添加存储挂载，可在上方一键挂载百度网盘。' };
    }
    throw new ApiError(502, `OpenList 响应异常：${json.message || `code=${json.code}`}`);
  }

  async list(source: SourceConfig): Promise<RemoteFile[]> {
    const files: RemoteFile[] = [];
    const path = this.directory(source);
    const perPage = 200;
    let received = 0;
    for (let page = 1; page <= 100; page++) {
      const { data } = await readJson(this.origin + '/api/fs/list', listSchema, {
        headers: this.headers, body: { path, password: this.password, page, per_page: perPage, refresh: true },
      });
      const rows = data.content ?? [];
      received += rows.length;
      for (const row of rows) {
        if (row.is_dir) continue;
        files.push({
          id: row.id || sha256(`${path}/${row.name}`).slice(0, 32), name: row.name, size: row.size,
          modifiedAt: row.modified, durationSec: row.duration || undefined,
        });
      }
      if (data.total !== undefined ? received >= data.total : rows.length < perPage) return files;
      if (rows.length === 0) break;
    }
    throw new ApiError(502, 'OpenList 目录分页不完整');
  }

  async resolve(source: SourceConfig, file: RemoteFile): Promise<StreamTarget> {
    if (!safeSegment(file.name)) throw new ApiError(400, '网盘文件名无效');
    const rel = file.relativeFolder
      ? file.relativeFolder.split('/').filter(Boolean).filter(safeSegment).join('/')
      : '';
    const baseDir = this.directory(source).replace(/\/$/, '');
    const path = rel ? `${baseDir}/${rel}/${file.name}` : `${baseDir}/${file.name}`;
    const { data } = await readJson(this.origin + '/api/fs/get', getSchema, {
      headers: this.headers, body: { path, password: this.password },
    });
    const headers = new Headers();
    for (const [name, value] of Object.entries(data.header ?? {})) {
      const first = Array.isArray(value) ? value[0] : value;
      if (first && /^(referer|user-agent|cookie)$/i.test(name)) headers.set(name, first);
    }
    // Only a provider's own HTTPS host may receive a playback cookie explicitly requested by OpenList.
    const target = URL.parse(data.raw_url);
    const sameProvider = target?.protocol === 'https:' && !target.port && providerHost(source.provider, target.hostname);
    return {
      url: data.raw_url, referer: headers.get('referer') || undefined, userAgent: headers.get('user-agent') || undefined,
      cookie: sameProvider ? headers.get('cookie') || undefined : undefined,
    };
  }
}
