import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fixture } from './helpers.mjs';

test('Android and Linux packages appear in the site announcement and download as exact files', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'kaogong-downloads-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packages = new Map([
    ['kaogong-arm64-v8a.apk', Buffer.from('test-arm64-apk')],
    ['kaogong-armeabi-v7a.apk', Buffer.from('test-arm32-apk')],
    ['kaogong-linux-amd64.deb', Buffer.from('test-linux-deb')],
  ]);
  for (const [index, [name, body]] of [...packages].entries()) {
    await writeFile(join(directory, name), body);
    const platform = name.includes('arm64-v8a') ? 'android-arm64'
      : name.includes('armeabi-v7a') ? 'android-arm' : 'linux-x64';
    await writeFile(join(directory, name + '.json'), JSON.stringify({
      platform, version: '1.0.2', buildNumber: index + 3, size: body.length,
      sha256: createHash('sha256').update(body).digest('hex'),
    }));
  }
  const app = await fixture(t, { CLIENT_DOWNLOAD_DIR: directory });
  const { downloads } = await app.json('/site/overview');
  assert.deepEqual(downloads.map(file => file.platform), ['android-arm64', 'android-arm', 'linux-x64']);
  assert.deepEqual(downloads.map(file => file.version), ['1.0.2', '1.0.2', '1.0.2']);
  assert.deepEqual(downloads.map(file => file.buildNumber), [3, 4, 5]);
  for (const file of downloads) {
    const response = await app.request(file.url.replace(/^\/api/, ''));
    assert.equal(response.status, 200);
    assert.equal(Number(response.headers.get('content-length')), file.size);
    const name = file.url.split('/').at(-1);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), packages.get(name));
  }
  const missing = await app.request('/downloads/kaogong-macos.dmg');
  assert.equal(missing.status, 404);
});
