import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { initialDatabase } from '../dist/content/seed.js';
import { JsonStore } from '../dist/store.js';

test('大库答题和播放活动以可恢复的原子快照落盘，只在正常排空时重写整库', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'kaogong-store-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'store.json');
  const database = initialDatabase();
  const sample = database.accounts[0].notes[0];
  database.accounts[0].notes = Array.from({ length: 240 }, (_, index) => ({
    ...sample,
    id: 'large-note-' + index,
    content: '同步作答'.repeat(3000),
  }));
  const original = JSON.stringify(database);
  assert.ok(Buffer.byteLength(original) > 4 * 1024 * 1024);
  await writeFile(file, original);
  const before = createHash('sha256').update(await readFile(file)).digest('hex');
  const store = await JsonStore.open(file, initialDatabase);
  await store.updateActivity('accounts', draft => {
    draft.accounts[0].user.nickname = '活动快照已恢复';
  });
  assert.equal(createHash('sha256').update(await readFile(file)).digest('hex'), before);
  assert.equal(store.data.accounts[0].user.nickname, '活动快照已恢复');
  assert.ok((await readdir(directory)).includes('store.json.activity.json'));

  const restarted = await JsonStore.open(file, initialDatabase);
  assert.equal(restarted.data.accounts[0].user.nickname, '活动快照已恢复');
  await restarted.drain();
  assert.equal((await readdir(directory)).includes('store.json.activity.json'), false);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).accounts[0].user.nickname, '活动快照已恢复');
});
