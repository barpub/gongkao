import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import { ApiError } from './model.js';
import type { ClientDownload } from './types.js';

const packages = [
  { platform: 'android-arm64', name: 'kaogong-arm64-v8a.apk' },
  { platform: 'android-arm', name: 'kaogong-armeabi-v7a.apk' },
  { platform: 'linux-x64', name: 'kaogong-linux-amd64.deb' },
] as const;

export function clientDownloads(directory = fileURLToPath(new URL('../../downloads/', import.meta.url))) {
  const router = Router();
  for (const { name } of packages) {
    router.get('/downloads/' + name, (_req, res, next) => {
      res.set('Cache-Control', 'public, max-age=0, must-revalidate, no-transform');
      res.download(join(directory, name), name, error => {
        if (error) next((error as NodeJS.ErrnoException).code === 'ENOENT' ? new ApiError(404, '安装包尚未发布') : error);
      });
    });
  }
  let cache: Promise<ClientDownload[]> | undefined;
  let expires = 0;
  function list() {
    if (!cache || expires < Date.now()) {
      expires = Date.now() + 15_000;
      cache = Promise.all(packages.map(async ({ name, platform }) => {
        const file = await stat(join(directory, name)).catch(() => undefined);
        if (!file?.isFile() || !file.size) return [];
        return [{ platform, size: file.size, url: '/api/downloads/' + name }];
      })).then(results => results.flat());
    }
    return cache;
  }
  return { router, list };
}
