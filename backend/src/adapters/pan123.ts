import { z } from 'zod';
import { ApiError } from '../model.js';
import { BaseShareAdapter, type NativeItem, type ShareSession } from './base.js';
import { bearer, fileSize, modified, readJson, remoteId } from './metadata.js';

const filesSchema = z.object({
  code: z.literal(0),
  data: z.object({
    InfoList: z.array(z.object({
      FileId: remoteId, FileName: z.string(), Type: z.number(), Size: fileSize, UpdateAt: modified,
      Etag: z.string().optional(), S3KeyFlag: z.string().optional(),
    })),
    Next: remoteId.optional(),
  }),
});
const urlSchema = z.object({ code: z.literal(0), data: z.object({ DownloadURL: z.string().min(1) }) });

export class Pan123ShareAdapter extends BaseShareAdapter {
  readonly provider = '123pan';

  protected async open(shareId: string, password: string): Promise<ShareSession> {
    const origin = 'https://yun.123pan.com';
    const api = origin + '/b/api/share';
    const headers = {
      ...bearer(this.currentToken()), Cookie: this.currentCookie(), Referer: origin + '/', Origin: origin, platform: 'web', 'app-version': '3',
    };
    const share = { shareKey: shareId, SharePwd: password };
    const children = async (parent: string) => {
      const rows: NativeItem[] = [];
      for (let page = 1; page <= 100; page++) {
        const { data } = await readJson(api + '/get', filesSchema, {
          headers, params: {
            ...share, parentFileId: parent, Page: String(page), limit: '100', next: '0', orderBy: 'file_id', orderDirection: 'desc',
          },
        });
        for (const file of data.InfoList) {
          rows.push({
            id: file.FileId, name: file.FileName, directory: file.Type === 1, size: file.Size, modifiedAt: file.UpdateAt,
            download: async () => {
              const result = await readJson(api + '/download/info', urlSchema, {
                headers, body: { ...share, fileId: file.FileId, size: file.Size, etag: file.Etag, s3keyFlag: file.S3KeyFlag },
              });
              // Some 123 responses wrap the signed CDN URL in a base64 query parameter.
              // Both forms still go through the same proxy destination and DNS checks.
              const url = new URL(result.data.DownloadURL);
              const encoded = url.searchParams.get('params');
              const direct = encoded && Buffer.from(encoded.replaceAll(' ', '+'), 'base64').toString('utf8');
              return { url: direct && /^https?:\/\//i.test(direct) ? direct : url.href, referer: origin + '/' };
            },
          });
        }
        if (data.Next === '-1' || !data.InfoList.length || (data.Next === undefined && data.InfoList.length < 100)) return rows;
      }
      throw new ApiError(502, '123 云盘目录分页不完整');
    };
    return { root: '0', children };
  }
}
