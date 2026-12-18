import { z } from 'zod';
import { ApiError } from '../model.js';
import { BaseShareAdapter, type NativeItem, type ShareSession } from './base.js';
import { browserAgent, fileSize, modified, readJson, remoteId } from './metadata.js';
import { parseShareUrl, type SourceConfig } from './share.js';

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
}

export class UCShareAdapter extends CloudDriveAdapter {
  readonly provider = 'uc';
  protected readonly api = 'https://pc-api.uc.cn';
  protected readonly publicApi = 'https://pc-api.uc.cn';
  protected readonly client = 'UCBrowser';
  protected readonly referer = 'https://drive.uc.cn/';
}
