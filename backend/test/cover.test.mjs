import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import sharp from 'sharp';
import { initialDatabase } from '../dist/content/seed.js';
import { serveCourseCover, serveEpisodeCover } from '../dist/cover.js';
import { listen } from './helpers.mjs';

async function covers(t) {
  const data = initialDatabase();
  const entry = data.catalog[0];
  entry.files[0].fullPath = '/课程/第一集.mp4';
  entry.source.liveMode = 'live_share';
  const config = { baiduCookie: 'test=' + encodeURIComponent(t.name) };
  const app = express();
  app.get('/:courseId/cover', (req, res) => serveCourseCover(data, config, req, res));
  app.get('/:courseId/:episodeId/cover', (req, res) => serveEpisodeCover(data, config, req, res));
  const base = await listen(t, app);
  const original = globalThis.fetch;
  const file = entry.files[0];
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname === 'pan.baidu.com') {
      return Response.json({ errno: 0, list: [{ fs_id: file.id, thumbs: { url3: 'https://thumbnail.baidupcs.com/test' } }] });
    }
    assert.equal(url.hostname, 'thumbnail.baidupcs.com');
    calls++;
    return imageResponse();
  });
  let imageResponse;
  return {
    serve: fn => { imageResponse = fn; },
    course: base + '/' + entry.course.id + '/cover',
    episode: base + '/' + entry.course.id + '/' + entry.course.episodes[0].id + '/cover',
    fetch: original, calls: () => calls,
  };
}

test('同一视频的并发封面请求共用 WebP 缩略图，海报单独缩放，并支持条件请求', async t => {
  const server = await covers(t);
  const input = await sharp({ create: { width: 1920, height: 1080, channels: 3, background: '#2c5c7b' } }).jpeg().toBuffer();
  server.serve(() => new Response(input, { headers: { 'content-type': 'image/jpeg' } }));
  const options = { headers: { Accept: 'image/webp' } };
  const responses = await Promise.all([server.course, server.episode].map(url => server.fetch(url + '?size=thumb', options)));
  const [a, b] = await Promise.all(responses.map(async res => Buffer.from(await res.arrayBuffer())));
  assert.equal(responses[0].headers.get('content-type'), 'image/webp');
  assert.deepEqual(a, b);
  assert.equal(server.calls(), 1);
  assert.equal((await sharp(a).metadata()).width, 320);
  assert.ok(a.length < input.length);
  const poster = await server.fetch(server.episode + '?size=poster', { headers: { Accept: 'image/jpeg' } });
  assert.equal(poster.headers.get('content-type'), 'image/jpeg');
  assert.equal((await sharp(Buffer.from(await poster.arrayBuffer())).metadata()).width, 768);
  assert.equal(server.calls(), 2);
  const etag = responses[0].headers.get('etag');
  const validated = await server.fetch(server.course + '?size=thumb', { headers: { Accept: 'image/webp', 'If-None-Match': etag, 'Cache-Control': 'max-age=0' } });
  assert.equal(validated.status, 304);
});

test('超大上游封面自动恢复为矢量封面，并短期缓存失败结果', async t => {
  const server = await covers(t);
  server.serve(() => new Response('unexpected body', { headers: { 'content-type': 'image/jpeg', 'content-length': '3000000' } }));
  const result = await server.fetch(server.course + '?size=card');
  assert.ok(result.headers.get('content-type').startsWith('image/svg'));
  assert.match(await result.text(), /width="480" height="270"/);
  assert.equal((await server.fetch(server.course + '?size=card&raster=1')).status, 204);
  assert.equal(server.calls(), 1);
});
