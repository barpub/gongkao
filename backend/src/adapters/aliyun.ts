import { z } from 'zod';
import { ApiError } from '../model.js';
import { BaseShareAdapter, type NativeItem, type ShareSession } from './base.js';
import { bearer, fileSize, modified, readJson, remoteId } from './metadata.js';

const tokenSchema = z.object({ share_token: z.string().min(1) });
const listSchema = z.object({
  items: z.array(z.object({
    file_id: remoteId, drive_id: remoteId.optional(), name: z.string(), type: z.enum(['file', 'folder']),
    size: fileSize, updated_at: modified, video_media_metadata: z.object({ duration: z.coerce.number().nonnegative().optional() }).nullish(),
  })),
  next_marker: z.string().optional(),
});
const linkSchema = z.object({ download_url: z.string().min(1) });

export class AliyunShareAdapter extends BaseShareAdapter {
  readonly provider = 'aliyun';

  protected async open(shareId: string, password: string): Promise<ShareSession> {
    const api = 'https://api.alipan.com';
    const referer = 'https://www.alipan.com/';
    const auth = {
      ...bearer(this.currentToken()), Cookie: this.currentCookie(), Referer: referer, 'X-Canary': 'client=web,app=share,version=v2.3.1',
    };
    const { share_token } = await readJson(api + '/v2/share_link/get_share_token', tokenSchema, {
      headers: auth, body: { share_id: shareId, share_pwd: password },
    });
    const headers = { ...auth, 'x-share-token': share_token };
    const children = async (parent: string) => {
      let marker = '';
      const rows: NativeItem[] = [];
      for (let page = 1; page <= 100; page++) {
        const response = await readJson(api + '/adrive/v3/file/list', listSchema, {
          headers, body: { share_id: shareId, parent_file_id: parent, marker, limit: 100, order_by: 'name', order_direction: 'ASC' },
        });
        for (const file of response.items) {
          rows.push({
            id: file.file_id, name: file.name, directory: file.type === 'folder', size: file.size, modifiedAt: file.updated_at,
            durationSec: file.video_media_metadata?.duration || undefined,
            download: async () => {
              const response = await readJson(api + '/v2/file/get_share_link_download_url', linkSchema, {
                headers, body: { share_id: shareId, drive_id: file.drive_id, file_id: file.file_id, expire_sec: 600 },
              });
              return { url: response.download_url, referer };
            },
          });
        }
        if (!response.next_marker) return rows;
        if (response.next_marker === marker) break;
        marker = response.next_marker;
      }
      throw new ApiError(502, '阿里云盘目录分页不完整');
    };
    return { root: 'root', children };
  }
}
