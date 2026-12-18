import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rmdir, unlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../dist/app.js';

export const providers = ['baidu', 'quark', 'uc', 'aliyun', '123pan'];
export const origins = {
  baidu: 'https://pan.baidu.com', quark: 'https://pan.quark.cn', uc: 'https://drive.uc.cn',
  aliyun: 'https://alipan.com', '123pan': 'https://123pan.com',
};
export const demoSource = {
  title: '专属练习课', examCategory: '事业编', subject: 'xingce', subjectLabel: '职测', module: '策略制定', teacher: '陈老师',
  provider: 'quark', shareUrl: 'https://pan.quark.cn/s/2026shiyebian_demo', folderPath: '/职测精讲', extractCode: 'kg26',
};

export async function listen(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    if (!server.listening) return;
    const closing = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closing;
  });
  return `http://127.0.0.1:${server.address().port}`;
}

export async function fixture(t, env = {}, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'kaogong-test-'));
  const storeFile = join(dir, 'store.json');
  const { SystemRoot, HANDOUT_FONT_PATH, HANDOUT_FONT_FAMILY } = process.env;
  const defaults = {
    SystemRoot,
    HANDOUT_FONT_PATH,
    HANDOUT_FONT_FAMILY,
    AUTH_DEMO_MODE: 'true',
    AUTH_DISABLE_RATE_LIMIT: 'true',
    ALLOW_OPEN_ADMIN: env.ADMIN_PHONES ? 'false' : 'true',
    STREAM_DISABLE_RATE_LIMIT: 'true',
  };
  const instance = await createApp({ env: { ...defaults, ...env }, storeFile, ...options });
  const base = await listen(t, instance.app);
  t.after(async () => {
    await instance.close();
    await unlink(storeFile);
    await rmdir(dir);
  });
  const request = async (path, { method = 'GET', body, token, headers, signal } = {}) => {
    return fetch(base + '/api' + path, {
      method, signal: signal ?? AbortSignal.timeout(10000),
      headers: {
        'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  };
  const json = async (path, options = {}, expected = 200) => {
    const response = await request(path, options);
    const result = await response.json();
    assert.equal(response.status, expected, `${options.method || 'GET'} ${path} - ${response.status} ${result.error ?? ''}`);
    if (expected >= 400) assert.ok(result.error);
    return result;
  };
  const login = async (phone = '13800138920') => {
    const sent = await json('/auth/send-code', { method: 'POST', body: { phone } });
    return json('/auth/login', { method: 'POST', body: { phone, code: sent.demoCode } });
  };
  return { base, request, json, login, dir, storeFile, ...instance };
}

export async function events(t, api) {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
  const response = await api.request('/events/stream', { signal });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  async function next(expected) {
    for (;;) {
      const boundary = pending.indexOf('\n\n');
      if (boundary === -1) {
        const item = await reader.read();
        assert.equal(item.done, false);
        pending += item.value;
        continue;
      }
      const frame = pending.slice(0, boundary);
      pending = pending.slice(boundary + 2);
      if (frame.startsWith(':')) {
        if (expected === 'heartbeat') return frame;
        continue;
      }
      let eventName = '';
      let dataLine = '';
      let eventId;
      for (const line of frame.split('\n')) {
        if (line.startsWith('event: ')) eventName = line.slice(7);
        else if (line.startsWith('data: ')) dataLine = line.slice(6);
        else if (line.startsWith('id: ')) eventId = Number(line.slice(4));
      }
      assert.equal(eventName, expected);
      assert.ok(dataLine.length > 0);
      const parsed = JSON.parse(dataLine);
      if (eventId !== undefined) parsed._eventId = eventId;
      return parsed;
    }
  }
  const connected = await next('connected');
  assert.ok(connected.clientId && Date.parse(connected.serverTime));
  const close = () => controller.abort();
  t.after(close);
  return { connected, next, close };
}

export async function eventually(predicate, timeout = 2500) {
  const end = Date.now() + timeout;
  while (!predicate()) {
    assert.ok(Date.now() < end, 'condition did not become true');
    await delay(20);
  }
}
