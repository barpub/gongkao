import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { json as bodyJson } from 'node:stream/consumers';
import { readFile, readdir } from 'node:fs/promises';
import { demoSource, events, eventually, fixture, listen } from './helpers.mjs';

const video = (id, name = id + '.mp4', size = 32) => ({ id, name, is_dir: false, size, modified: '2026-12-10T12:00:00Z' });

async function liveCourse(t, items, env = {}, overrides = {}) {
  const bridge = { items, requests: [], urls: new Map(), fail: false };
  const endpoint = await listen(t, async (req, res) => {
    assert.equal(req.method, 'POST');
    assert.equal(req.headers.authorization, 'server-secret');
    const body = await bodyJson(req);
    bridge.requests.push({ route: req.url, ...body });
    let data;
    if (req.url === '/api/fs/list') {
      const start = (body.page - 1) * body.per_page;
      data = { content: bridge.items.slice(start, start + body.per_page), total: bridge.items.length };
    } else {
      assert.equal(req.url, '/api/fs/get');
      data = {
        raw_url: bridge.urls.get(body.path.split('/').at(-1)),
        header: { 'User-Agent': ['fixture-test'], Referer: 'https://pan.quark.cn/', Cookie: 'must-never-forward' },
      };
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(bridge.fail ? { code: 401, message: 'sensitive debug' } : { code: 200, data }));
  });
  const api = await fixture(t, { OPENLIST_BASE_URL: endpoint, OPENLIST_TOKEN: 'server-secret', ...env });
  const body = { ...demoSource, shareUrl: 'https://pan.quark.cn/s/real-share', folderPath: '/讲解', ...overrides };
  const result = await api.json('/admin/sources', { method: 'POST', body });
  assert.equal(result.source.liveMode, 'live_share');
  const path = '/admin/sources/' + result.source.id;
  const sync = status => api.json(path + '/sync', { method: 'POST' }, status);
  const stream = id => `/stream/proxy/${result.source.id}/${encodeURIComponent(id)}`;
  return { ...api, ...result, path, sync, stream, bridge };
}

test('OpenList 分页、自然排序、文件增删改名和手动同步，目录失败保留上一快照', async t => {
  const files = [video('10', '第10讲.mp4'), video('2', '第2讲.mkv'), video('1', '第1讲.MP4')];
  const other = Array.from({ length: 200 }, (_, i) => video('doc' + i, i + '.pdf'));
  const api = await liveCourse(t, [...other, ...files, { ...video('dir'), is_dir: true }]);
  const { source, course, bridge, sync } = api;
  assert.equal(bridge.requests[0].path, '/kaogong/quark/real-share/讲解');
  assert.equal(bridge.requests.length, 2);
  assert.ok(bridge.requests.every(r => r.refresh));
  assert.equal(source.fileCount, 3);
  assert.deepEqual(course.episodes.map(e => e.remoteFileId), ['1', '2', '10']);
  const original = course.episodes[1];
  const { course: demo } = await api.json('/courses/c1');
  const questions = demo.episodes[0].questions;
  await api.json(`/admin/courses/${course.id}/episodes/${original.id}/questions`, { method: 'PUT', body: { questions } });
  const client = await events(t, api);
  bridge.items = files.toReversed();
  assert.equal((await sync()).changed, false);
  bridge.items = [video('2', '导学新名称.mp4'), video('12', '重难点.mov')];
  const result = await sync();
  assert.equal(result.changed, true);
  assert.match(result.changeSummary, /新增 1 集/);
  assert.match(result.changeSummary, /重命名 1 集/);
  assert.match(result.changeSummary, /移除 2 集/);
  const updated = result.course.episodes.find(ep => ep.remoteFileId === '2');
  assert.equal(updated.id, original.id);
  assert.equal(updated.title, '导学新名称');
  assert.deepEqual(updated.questions, questions);
  assert.deepEqual((await client.next('share_updated')).course, result.course);
  assert.equal((await sync()).changed, false);
  bridge.items[0].modified = '2026-12-20T01:32:00Z';
  assert.equal((await sync()).changed, true);
  const changedTime = await client.next('share_updated');
  assert.notEqual(changedTime.course.shareSource.fingerprint, result.source.fingerprint);
  bridge.items[0].size++;
  assert.equal((await sync()).changed, true);
  const changedSize = await client.next('share_updated');
  assert.notEqual(changedSize.course.shareSource.fingerprint, changedTime.course.shareSource.fingerprint);
  bridge.fail = true;
  const failure = await sync(502);
  assert.doesNotMatch(failure.error, /server-secret|sensitive debug/);
  const retained = (await api.json('/courses/' + course.id)).course;
  assert.deepEqual(retained.episodes, changedSize.course.episodes);
  assert.equal(retained.shareSource.syncStatus, 'error');
  bridge.fail = false;
  assert.equal((await sync()).changed, false);
  bridge.items = [];
  const removed = await sync();
  assert.deepEqual(removed.course.episodes, []);
  assert.equal(removed.source.fileCount, 0);
  assert.equal(removed.source.liveMode, 'live_share');
  assert.equal((await client.next('share_updated')).course.episodes.length, 0);
  assert.ok(bridge.requests.every(r => r.route === '/api/fs/list'));
  await api.json(api.stream('2'), {}, 404);
});

test('ShareLinkWatcher 定期检查目录，自动向两个客户端推送新增选集，未调用直链接口', async t => {
  const api = await liveCourse(t, [video('100')], {}, { autoPollSeconds: 1 });
  const a = await events(t, api);
  const b = await events(t, api);
  api.bridge.items.push(video('200', '资料分析专题.mp4'));
  const [eventA, eventB] = await Promise.all([a.next('share_updated'), b.next('share_updated')]);
  assert.deepEqual(eventA, eventB);
  assert.equal(eventA.course.episodes.length, 2);
  assert.equal(eventA.course.shareSource.fileCount, 2);
  assert.ok(eventA.course.isSeries);
  assert.equal((await api.json('/courses/' + api.course.id)).course.episodes.length, 2);
  assert.ok(api.bridge.requests.length > 1 && api.bridge.requests.every(r => r.route === '/api/fs/list'));
});

test('重新排序和重命名后保留学习关联，移除远端视频后仍可恢复早期 v1 备份', async t => {
  const api = await liveCourse(t, [video('a', '第2讲.mp4'), video('b', '第1讲.mp4')]);
  const { token } = await api.login('13600000028');
  const ep = api.course.episodes[1];
  const ref = { courseId: api.course.id, episodeId: ep.id };
  const body = { ...ref, timestampSec: 20, questionId: 1, tag: '答题思路', content: '保留备份' };
  const { item } = await api.json('/notes', { method: 'POST', token, body });
  await api.json('/history', { method: 'POST', token, body: { ...ref, currentSec: 100, durationSec: 180, lastQuestionLabel: '第一题' } });
  api.bridge.items = [{ ...video('a', '新标题.mp4'), duration: 80 }];
  const { course } = await api.sync();
  assert.equal(course.episodes[0].id, ep.id);
  const [history] = (await api.json('/history', { token })).items;
  assert.equal(history.episodeCode, 'P1');
  assert.equal(history.episodeTitle, '新标题');
  assert.equal(history.currentSec, 80);
  const payload = await api.json('/notes/export?format=json', { token });
  assert.equal(payload.notes[0].episodeCode, 'P1');
  assert.equal(payload.notes[0].episodeTitle, '新标题');
  api.bridge.items = [];
  await api.sync();
  await api.json('/notes/' + item.id, { method: 'DELETE', token });
  const result = await api.json('/notes/import', { method: 'POST', token, body: payload });
  assert.equal(result.importedCount, 1);
  assert.equal(result.items[0].content, body.content);
  assert.equal(result.items[0].episodeId, ep.id);
});

// The real proxy still validates redirects, DNS, headers and pins the vetted public address.
// Only the final socket is replaced to keep deterministic HTTP tests entirely offline.
function routeSockets(t, endpoint, dnsAnswers = {}) {
  const lookupCalls = [];
  const opened = [];
  const original = http.request;
  t.mock.method(dns, 'lookup', async (host, options) => {
    assert.equal(options.all, true);
    lookupCalls.push(host);
    const addresses = dnsAnswers[host] || ['8.8.8.8'];
    return addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 }));
  });
  t.mock.method(http, 'request', (url, options) => {
    assert.equal(options.agent, false);
    assert.equal(options.family, 4);
    options.lookup(url.hostname, {}, (err, ip, family) => {
      assert.equal(err, null);
      assert.equal(ip, '8.8.8.8');
      assert.equal(family, 4);
    });
    opened.push(url.host);
    const local = new URL(url.pathname + url.search, endpoint);
    return original(local, { ...options, lookup: undefined, headers: { ...options.headers, host: url.host } });
  });
  return { lookupCalls, opened };
}

test('Range 实际 HTTP 分片流、首块到达时上游仍未结束、跨主机跳转与断开回收', async t => {
  let finish;
  let aborted = false;
  const calls = [];
  const endpoint = await listen(t, (req, res) => {
    calls.push({ url: req.url, headers: req.headers });
    if (req.url === '/signed?key=private') {
      res.writeHead(302, { Location: 'http://cdn.baidupcs.com/part' }).end();
    } else if (req.url === '/cut') {
      res.once('close', () => { aborted = true; });
      res.writeHead(200, { 'Content-Type': 'video/mp4' });
      res.write('test-chunk');
    } else if (req.headers.range === 'bytes=99-') {
      res.writeHead(416, { 'Content-Range': 'bytes */32' }).end();
    } else if (req.headers.range === 'bytes=-3') {
      res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Range': 'bytes 29-31/32', 'Content-Length': 3 });
      res.end('xyz');
    } else {
      res.writeHead(206, {
        'Content-Type': 'video/mp4', 'Content-Range': 'bytes 2-7/32', 'Content-Length': 6,
        'Set-Cookie': 'upstream=never', 'X-Secret': 'upstream secret',
      });
      res.write('abc');
      finish = () => res.end('def');
    }
  });
  const { lookupCalls, opened } = routeSockets(t, endpoint);
  const api = await liveCourse(t, [video('f01'), video('f02')], { STREAM_ALLOWED_HOSTS: 'edge.courses.test' });
  api.bridge.urls.set('f01.mp4', 'http://edge.courses.test/signed?key=private');
  api.bridge.urls.set('f02.mp4', 'http://edge.courses.test/cut');
  assert.equal(opened.length, 0);
  const info = await api.json(`/courses/${api.course.id}/episodes/${api.course.episodes[0].id}/stream-info`);
  assert.equal(info.mode, 'proxy_stream');
  assert.equal(info.streamUrl.startsWith('/api' + api.stream('f01')), true);
  assert.doesNotMatch(JSON.stringify(info), /edge\.courses|private|server-secret/);
  const response = await fetch(api.base + info.streamUrl, {
    signal: AbortSignal.timeout(4000), headers: { Range: 'bytes=2-7', Cookie: 'personal=never', Authorization: 'Bearer ignored' },
  });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 2-7/32');
  assert.equal(response.headers.get('accept-ranges'), 'bytes');
  assert.equal(response.headers.get('content-length'), '6');
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(response.headers.get('x-secret'), null);
  const reader = response.body.getReader();
  assert.equal(Buffer.from((await reader.read()).value).toString(), 'abc');
  finish();
  assert.equal(Buffer.from((await reader.read()).value).toString(), 'def');
  assert.equal((await reader.read()).done, true);
  assert.deepEqual(lookupCalls, ['edge.courses.test', 'cdn.baidupcs.com']);
  assert.deepEqual(lookupCalls, opened);
  assert.equal(calls[0].headers['user-agent'], 'fixture-test');
  assert.equal(calls[0].headers.referer, 'https://pan.quark.cn/');
  assert.ok(calls.every(r => !r.headers.authorization && !r.headers.cookie && r.headers.range === 'bytes=2-7'));
  const suffix = await api.request(api.stream('f01'), { headers: { Range: 'bytes=-3' } });
  assert.equal(suffix.status, 206);
  assert.equal(await suffix.text(), 'xyz');
  const invalid = await api.request(api.stream('f01'), { headers: { Range: 'bytes=99-' } });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get('content-range'), 'bytes */32');
  assert.equal(api.bridge.requests.filter(r => r.route === '/api/fs/get').length, 1);
  const count = opened.length;
  for (const range of ['bytes=50-1', 'bytes=-', 'bytes=0-1,5-7', 'invalid']) {
    await api.json(api.stream('f01'), { headers: { Range: range } }, 416);
  }
  assert.equal(opened.length, count);
  const stop = new AbortController();
  const stream = await api.request(api.stream('f02'), { signal: stop.signal });
  await stream.body.getReader().read();
  stop.abort();
  await eventually(() => aborted);
  assert.deepEqual(await readdir(api.dir), ['store.json']);
  const persisted = await readFile(api.storeFile, 'utf8');
  assert.doesNotMatch(persisted, /key=private|server-secret|must-never-forward|test-chunk/);
});

test('SSRF 防护覆盖直链、混合 DNS、IP 变体、恶意重定向、参数注入和信任边界', async t => {
  const endpoint = await listen(t, (_req, res) => {
    res.writeHead(302, { Location: 'http://127.0.0.1/private' }).end();
  });
  const { opened } = routeSockets(t, endpoint, {
    'mixed.baidupcs.com': ['8.8.8.8', '10.1.2.3'], 'internal.quark.cn': ['192.168.10.3'],
    'meta.alipan.com': ['169.254.169.254'], 'private.uc.cn': ['::ffff:127.0.0.1'],
    'private.123pan.com': ['fd00::1'], 'reserved.baidupcs.com': ['100.64.0.11'],
  });
  const unsafe = [
    'http://127.0.0.1/path', 'http://localhost', 'https://169.254.169.254/', 'https://192.168.1.3/',
    'https://10.0.0.8/', 'http://172.16.7.8/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/',
    'http://2130706433/', 'http://0x7f000001/', 'http://0177.0.0.1/', 'file:///C:/Windows/',
    'http://pan.baidu.com@127.0.0.1/', 'http://127.0.0.1@pan.baidu.com/', 'http://pan.baidu.com.attacker.test/',
    'http://notbaidupcs.com/', 'http://pan.baidu.com:8080', 'http://mixed.baidupcs.com/',
    'http://internal.quark.cn/', 'http://meta.alipan.com/', 'http://private.uc.cn/', 'http://private.123pan.com/',
    'http://reserved.baidupcs.com/', 'data:text/html,test',
  ];
  const api = await liveCourse(t, [...unsafe.map((_, i) => video(String(i))), video('redirect')], {
    STREAM_ALLOWED_HOSTS: '127.0.0.1,localhost,169.254.169.254,192.168.1.3,10.0.0.8,172.16.7.8,[::1],[::ffff:7f00:1]',
  });
  for (const [index, target] of unsafe.entries()) {
    api.bridge.urls.set(index + '.mp4', target);
    await api.json(api.stream(String(index)), {}, 403);
  }
  assert.equal(opened.length, 0);
  api.bridge.urls.set('redirect.mp4', 'http://cdn.baidupcs.com/redirect');
  await api.json(api.stream('redirect'), {}, 403);
  assert.deepEqual(opened, ['cdn.baidupcs.com']);
  await api.json(api.stream('redirect') + '?url=http://localhost', {}, 400);
  await api.json(api.stream('http://127.0.0.1/secret'), {}, 404);
  await api.json('/stream/proxy/absent/redirect', {}, 404);
  const before = api.bridge.requests.length;
  for (const shareUrl of ['http://127.0.0.1/s/a', 'https://pan.quark.cn.evil.test/s/a', 'https://foo@pan.quark.cn/s/a']) {
    await api.json(api.path, { method: 'PUT', body: { shareUrl } }, 400);
  }
  for (const folderPath of ['../', '/A/../../B', '/%2e%2e', '/%252F..', '/a\\..\\b']) {
    await api.json(api.path, { method: 'PUT', body: { folderPath } }, 400);
  }
  assert.equal(api.bridge.requests.length, before);
});

test('上游忽略 Range 时按已知长度流式裁剪，支持 HEAD 并拦截伪媒体和不一致分段', async t => {
  const calls = [];
  const endpoint = await listen(t, (req, res) => {
    calls.push([req.method, req.headers.range]);
    if (req.url === '/html') {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<script>bad()</script>');
    } else if (req.url === '/partial') {
      res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Range': 'bytes 1-5/6', 'Content-Length': 5 }).end('12345');
    } else {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': 10 });
      res.write('01234');
      setImmediate(() => res.end('56789'));
    }
  });
  routeSockets(t, endpoint);
  const api = await liveCourse(t, [video('full'), video('html'), video('partial')]);
  for (const id of ['full', 'html', 'partial']) api.bridge.urls.set(id + '.mp4', 'http://media.baidupcs.com/' + id);
  const path = api.stream('full');
  const head = await api.request(path, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), '10');
  assert.equal((await head.text()).length, 0);
  assert.deepEqual(calls[0], ['HEAD', undefined]);
  const full = await api.request(path);
  assert.equal(full.status, 200);
  assert.equal(await full.text(), '0123456789');
  for (const [range, contentRange, data] of [
    ['bytes=3-6', 'bytes 3-6/10', '3456'], ['bytes=6-', 'bytes 6-9/10', '6789'],
    ['bytes=-2', 'bytes 8-9/10', '89'], ['bytes=0-0', 'bytes 0-0/10', '0'], ['bytes=8-20', 'bytes 8-9/10', '89'],
  ]) {
    const part = await api.request(path, { headers: { Range: range } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), contentRange);
    assert.equal(await part.text(), data);
  }
  await api.json(path, { headers: { Range: 'bytes=10-' } }, 416);
  await api.json(path + '?v=expired', {}, 409);
  await api.json(api.stream('html'), {}, 502);
  await api.json(api.stream('partial'), { headers: { Range: 'bytes=2-5' } }, 502);
  assert.deepEqual(await readdir(api.dir), ['store.json']);
});

test('播放签名失效时重新解析一次，连续分片复用新直链，目录变化后换用新索引', async t => {
  const requests = [];
  const endpoint = await listen(t, (req, res) => {
    requests.push(req.url);
    if (req.url === '/expired') {
      res.writeHead(403).end();
      return;
    }
    res.writeHead(206, { 'Content-Range': 'bytes 0-2/9', 'Content-Type': 'video/mp4' }).end('abc');
  });
  routeSockets(t, endpoint);
  const api = await liveCourse(t, [video('x')]);
  api.bridge.urls.set('x.mp4', 'http://cdn.baidupcs.com/expired');
  const infoPath = `/courses/${api.course.id}/episodes/${api.course.episodes[0].id}/stream-info`;
  const info = await api.json(infoPath);
  api.bridge.urls.set('x.mp4', 'http://cdn.baidupcs.com/fresh');
  for (let i = 0; i < 2; i++) {
    const res = await fetch(api.base + info.streamUrl, { headers: { Range: 'bytes=0-2' } });
    assert.equal(res.status, 206);
    assert.equal(await res.text(), 'abc');
  }
  assert.deepEqual(requests, ['/expired', '/fresh', '/fresh']);
  assert.equal(api.bridge.requests.filter(r => r.route.endsWith('/get')).length, 2);
  api.bridge.items[0].size++;
  await api.sync();
  const current = await api.json(infoPath);
  assert.notEqual(info.streamUrl, current.streamUrl);
  assert.equal((await fetch(api.base + info.streamUrl)).status, 409);
  assert.equal(api.bridge.requests.filter(r => r.route.endsWith('/get')).length, 3);
});

test('站端桥接的播放 Cookie 仅限本网盘 HTTPS 主机，重定向及白名单外部主机隔离', async t => {
  const headers = [];
  const endpoint = await listen(t, (req, res) => {
    headers.push(req.headers);
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: 'https://media.example.org/file' }).end();
    } else {
      res.writeHead(200, { 'Content-Type': 'video/mp4' }).end('abc');
    }
  });
  routeSockets(t, endpoint);
  t.mock.method(https, 'request', (url, options) => http.request(url, options));
  const api = await liveCourse(t, [video('signed'), video('external')], { STREAM_ALLOWED_HOSTS: 'media.example.org' });
  api.bridge.urls.set('signed.mp4', 'https://drive.quark.cn/redirect');
  api.bridge.urls.set('external.mp4', 'https://media.example.org/file');
  for (const id of ['signed', 'external']) {
    const response = await api.request(api.stream(id), { headers: { Cookie: 'private=browser' } });
    assert.equal(await response.text(), 'abc');
    assert.equal(response.headers.get('set-cookie'), null);
  }
  assert.equal(headers[0].cookie, 'must-never-forward');
  assert.equal(headers[1].cookie, undefined);
  assert.equal(headers[2].cookie, undefined);
  assert.doesNotMatch(await readFile(api.storeFile, 'utf8'), /must-never-forward|private=browser/);
});
