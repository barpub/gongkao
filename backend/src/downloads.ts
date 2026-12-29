import { createHash } from 'node:crypto';
import { createReadStream, type Stats } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import { z } from 'zod';
import { ApiError } from './model.js';
import type { ClientDownload } from './types.js';

const packages = [
  { platform: 'android-arm64', name: 'kaogong-arm64-v8a.apk' },
  { platform: 'android-arm', name: 'kaogong-armeabi-v7a.apk' },
  { platform: 'linux-x64', name: 'kaogong-linux-amd64.deb' },
] as const;

const releaseInfo = z.object({
  platform: z.enum(['android-arm64', 'android-arm', 'linux-x64']),
  version: z.string().max(64).regex(/^\d+\.\d+\.\d+$/),
  buildNumber: z.int().positive().max(2147483647),
  size: z.int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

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

  // Only hash a package when it changes. Incomplete uploads and older releases
  // still have their normal download link, but cannot trigger an app update.
  const digests = new Map<string, { stamp: string; hash: string }>();
  async function release(path: string, file: Stats, platform: ClientDownload['platform']) {
    const metadata = path + '.json';
    const info = await stat(metadata);
    if (!info.isFile() || info.size > 4096) return;
    const data = releaseInfo.parse(JSON.parse(await readFile(metadata, 'utf8')));
    if (data.platform !== platform || data.size !== file.size) return;
    const stamp = [file.ino, file.size, file.mtimeMs, file.ctimeMs].join(':');
    let digest = digests.get(path);
    if (digest?.stamp !== stamp) {
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(path)) hash.update(chunk);
      digest = { stamp, hash: hash.digest('hex') };
      digests.set(path, digest);
    }
    if (digest.hash !== data.sha256) return;
    return { version: data.version, buildNumber: data.buildNumber, sha256: data.sha256 };
  }

  let cache: Promise<ClientDownload[]> | undefined;
  let expires = 0;
  function list() {
    if (!cache || expires < Date.now()) {
      expires = Date.now() + 15_000;
      cache = Promise.all(packages.map(async ({ name, platform }) => {
        const path = join(directory, name);
        const file = await stat(path).catch(() => undefined);
        if (!file?.isFile() || !file.size) return [];
        const update = await release(path, file, platform).catch(() => undefined);
        return [{ platform, size: file.size, url: '/api/downloads/' + name, ...update }];
      })).then(results => results.flat());
    }
    return cache;
  }
  return { router, list };
}
