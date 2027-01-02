import test from 'node:test';
import assert from 'node:assert/strict';
import { json as bodyJson } from 'node:stream/consumers';
import { createAdapters } from '../dist/adapters/index.js';
import { parseShareUrl } from '../dist/adapters/share.js';
import { fixture, listen, origins, providers } from './helpers.mjs';

const credentials = {
  BAIDU_COOKIE: 'site=baidu', QUARK_COOKIE: 'site=quark', UC_COOKIE: 'site=uc',
  ALIYUN_COOKIE: 'site=aliyun', ALIYUN_ACCESS_TOKEN: 'access-ali',
  PAN123_COOKIE: 'site=123pan', PAN123_ACCESS_TOKEN: 'access-123',
};

function source(provider, key = '1springTraining') {
  return { provider, shareUrl: origins[provider] + '/s/' + key, folderPath: '/课程', extractCode: 'kg26' };
}

test('五种网盘的未配置模式和演示链接不发起远端请求，拒绝伪造分享域名', async t => {
  const offline = createAdapters({});
  const configured = createAdapters({ ...credentials, OPENLIST_BASE_URL: 'http://no-network.test:8010' });
  const request = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected metadata request'); });
  const file = { id: 'a', name: '行测.mp4', size: 62, modifiedAt: '2026-12-01' };
  for (const provider of providers) {
    for (const [adapter, config] of [[configured[provider], source(provider, 'demo')], [offline[provider], source(provider)]]) {
      const result = await adapter.listFiles(config, [file]);
      assert.deepEqual(result, { liveMode: 'demo_fallback', files: [file] });
      assert.equal(parseShareUrl(config.shareUrl).provider, provider);
      assert.equal(adapter.transferLink({ url: config.shareUrl }).provider, provider);
    }
    assert.throws(() => parseShareUrl(origins[provider] + '.attacker.test/s/key'));
    assert.throws(() => parseShareUrl(origins[provider] + '/s/key', provider === 'quark' ? 'uc' : 'quark'));
  }
  assert.equal(request.mock.callCount(), 0);
});

for (const provider of providers) {
  test(`${provider} 站端凭证协议：验证分享、查找子目录、元数据去密和按需解析单集直链`, async t => {
    const adapter = createAdapters(credentials)[provider];
    const config = source(provider);
    const targets = {
      baidu: 'https://cdn.baidupcs.com/v?a=1', quark: 'https://cdn.quark.cn/v?a=1', uc: 'https://cdn.uc.cn/v?a=1',
      aliyun: 'https://cdn.alipan.com/v?a=1', '123pan': 'https://cdn.123pan.com/v?a=1',
    };
    const link = targets[provider];
    const requests = [];
    const fileName = '01 基础课.mp4';
    let downloads = 0;
    const errors = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      const path = url.pathname;
      const headers = init.headers;
      const query = url.searchParams;
      requests.push(path);
      try {
        assert.equal(init.redirect, 'error');
        assert.ok(headers.get('cookie').includes('site=' + provider));
        if (provider === 'baidu') {
          assert.equal(url.hostname, 'pan.baidu.com');
          if (path === '/share/verify') {
            assert.equal(new URLSearchParams(init.body).get('pwd'), config.extractCode);
            assert.equal(query.get('surl'), 'springTraining');
            return Response.json({ errno: 0, randsk: 'session-value' });
          }
          assert.ok(headers.get('cookie').includes('BDCLND=session-value'));
          if (path.startsWith('/s/')) {
            return new Response('<script>locals.mset({"share_uk":"400","shareid":23,"timestamp":11350,"sign":"abc"})</script>',
              { headers: { 'Content-Type': 'text/html' } });
          }
          if (path === '/share/list') {
            assert.equal(query.get('shareid'), '23');
            assert.equal(query.get('uk'), '400');
            if (query.get('root')) return Response.json({ errno: 0, list: [{ fs_id: 1, server_filename: '课程', path: '/内部/课程', isdir: 1 }] });
            assert.equal(query.get('dir'), '/内部/课程');
            return new Response('{"errno":0,"list":[{"fs_id":987654321012345678,"server_filename":"01 基础课.mp4","isdir":0,"size":"100","server_mtime":60}]}',
              { headers: { 'Content-Type': 'application/json' } });
          }
          assert.equal(path, '/api/sharedownload');
          assert.equal(new URLSearchParams(init.body).get('fid_list'), '[987654321012345678]');
          downloads++;
          return Response.json({ errno: 0, list: [{ dlink: link }] });
        }
        const body = init.body ? JSON.parse(init.body) : {};
        if (provider === 'quark' || provider === 'uc') {
          assert.equal(url.hostname, provider === 'quark' ? 'drive.quark.cn' : 'pc-api.uc.cn');
          assert.equal(query.get('pr'), provider === 'quark' ? 'ucpro' : 'UCBrowser');
          if (path.endsWith('/token')) {
            assert.deepEqual(body, { pwd_id: '1springTraining', passcode: config.extractCode });
            return Response.json({ data: { stoken: 'session-value' } });
          }
          if (path.endsWith('/detail')) {
            assert.equal(query.get('stoken'), 'session-value');
            const dir = query.get('pdir_fid');
            const item = dir === '0' ? { fid: 1, file_name: '课程', dir: true, video_duration: 0 }
              : { fid: 2, file_name: fileName, dir: false, size: 100, share_fid_token: 'private-value', updated_at: 60 };
            return Response.json({ data: { list: [item] }, metadata: { _total: 1 } });
          }
          assert.ok(path.endsWith('/sharepage/download'));
          assert.deepEqual(body.fids, ['2']);
          assert.deepEqual(body.fid_token_list, ['private-value']);
          downloads++;
          return Response.json({ data: [{ download_url: link }] });
        }
        if (provider === 'aliyun') {
          assert.equal(url.hostname, 'api.alipan.com');
          assert.equal(headers.get('Authorization'), 'Bearer access-ali');
          if (path.endsWith('/get_share_token')) {
            assert.equal(body.share_pwd, config.extractCode);
            return Response.json({ share_token: 'session-value' });
          }
          assert.equal(headers.get('x-share-token'), 'session-value');
          if (path.endsWith('/list')) {
            const item = body.parent_file_id === 'root' ? { name: '课程', file_id: '1', type: 'folder' }
              : { name: fileName, drive_id: 'drive', file_id: '2', type: 'file', size: 100, updated_at: '60' };
            return Response.json({ items: [item], next_marker: '' });
          }
          assert.ok(path.endsWith('/get_share_link_download_url'));
          assert.equal(body.file_id, '2');
          assert.equal(body.drive_id, 'drive');
          downloads++;
          return Response.json({ download_url: link });
        }
        assert.equal(url.hostname, 'yun.123pan.com');
        assert.equal(headers.get('Authorization'), 'Bearer access-123');
        if (path.endsWith('/share/get')) {
          assert.equal(query.get('SharePwd'), config.extractCode);
          const item = query.get('parentFileId') === '0' ? { FileName: '课程', Type: 1, FileId: 1 }
            : { FileId: 2, FileName: fileName, Size: 100, Type: 0, Etag: 'etag', S3KeyFlag: 'flag', UpdateAt: '60' };
          return Response.json({ code: 0, data: { InfoList: [item], Next: '-1' } });
        }
        assert.ok(path.endsWith('/share/download/info'));
        assert.equal(body.etag, 'etag');
        assert.equal(body.s3keyFlag, 'flag');
        downloads++;
        const encoded = encodeURIComponent(Buffer.from(link).toString('base64'));
        return Response.json({ code: 0, data: { DownloadURL: `https://www.123pan.com/download?params=${encoded}` } });
      } catch (error) {
        errors.push(error);
        throw error;
      }
    });
    try {
      const info = await adapter.listFiles(config, []);
      assert.equal(info.liveMode, 'live_share');
      assert.equal(downloads, 0);
      assert.deepEqual(info.files, [{
        id: provider === 'baidu' ? '987654321012345678' : '2', name: fileName, modifiedAt: '60', size: 100, durationSec: undefined,
      }]);
      const resolved = await adapter.resolveStreamUrl(config, info.files[0]);
      assert.equal(resolved.url, link);
      assert.equal(downloads, 1);
      assert.ok(requests.length >= 5);
      assert.doesNotMatch(JSON.stringify({ info, resolved }), /session-value|private-value|access-ali|access-123|site=/);
    } catch (failure) {
      throw errors[0] ?? failure;
    }
  });
}

test('AList 环境变量兼容五盘，按提供方和分享标识区分挂载，演示分享跳过桥接', async t => {
  const calls = [];
  const endpoint = await listen(t, async (req, res) => {
    const body = await bodyJson(req);
    calls.push(body);
    assert.equal(req.headers.authorization, 'service-token');
    assert.equal(body.password, 'mount-password');
    const data = req.url === '/api/fs/list'
      ? { content: [{ name: '新课.mp4', is_dir: false, size: 42, modified: '2026-10-10', duration: 300 }], total: 1 }
      : { raw_url: 'https://cdn.quark.cn/sample' };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 200, data }));
  });
  const adapters = createAdapters({
    ALIST_URL: endpoint, ALIST_TOKEN: 'service-token', ALIST_ROOT: '/shares/{provider}/{shareId}', ALIST_PASSWORD: 'mount-password',
  });
  for (const provider of providers) {
    const adapter = adapters[provider];
    assert.equal((await adapter.listFiles(source(provider, 'class_demo'), [])).liveMode, 'demo_fallback');
    const directory = await adapter.listFiles(source(provider), []);
    assert.equal(directory.files[0].durationSec, 300);
    assert.equal(directory.liveMode, 'live_share');
    assert.equal(calls.at(-1).path, `/shares/${provider}/1springTraining/课程`);
    const link = await adapter.resolveStreamUrl(source(provider), directory.files[0]);
    assert.equal(link.url, 'https://cdn.quark.cn/sample');
    assert.equal(calls.at(-1).path, `/shares/${provider}/1springTraining/课程/新课.mp4`);
  }
  assert.equal(calls.length, providers.length * 2);
});

test('真实笔记发布桥接接受标准包，仅向用户返回匹配目标网盘的分享链接', async t => {
  let url;
  let request;
  const endpoint = await listen(t, async (req, res) => {
    request = await bodyJson(req);
    assert.equal(req.headers.authorization, 'Bearer publish-token');
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ transferUrl: url, extractCode: 'test' }));
  });
  const api = await fixture(t, { NOTE_SHARE_API_URL: endpoint, NOTE_SHARE_API_TOKEN: 'publish-token' });
  const { token } = await api.login();
  for (const provider of providers) {
    url = origins[provider] + '/s/shared-key';
    const result = await api.json('/notes/transfer', { method: 'POST', token, body: { provider } });
    assert.deepEqual(result.payload, request.payload);
    assert.equal(request.provider, provider);
    assert.equal(request.expiresInSec, 600);
    assert.equal(result.transferUrl, url + '?pwd=test');
    assert.doesNotMatch(JSON.stringify(result), /publish-token/);
  }
  url = 'https://malicious.example/s/fake';
  await api.json('/notes/transfer', { method: 'POST', token, body: { provider: 'baidu' } }, 502);
});

test('夸克 v2/play 转发 Set-Cookie 中的 Video-Auth 与刷新后的 __puus 到 M3U8 和 MP4 播放链路', async t => {
  const realFetch = globalThis.fetch;
  let seenM3u8Cookie = '';
  t.after(() => { globalThis.fetch = realFetch; });

  globalThis.fetch = async (input, init) => {
    const href = String(input);
    if (href.startsWith('https://drive-pc.quark.cn/1/clouddrive/file/v2/play')) {
      const headers = new Headers({ 'Content-Type': 'application/json' });
      headers.append('set-cookie', '__puus=fresh_puus_token; Path=/; HttpOnly');
      headers.append('set-cookie', 'Video-Auth=video_auth_sig_99; Path=/; HttpOnly');
      return new Response(
        JSON.stringify({
          code: 0,
          message: 'ok',
          data: {
            video_list: [
              { resolution: 'normal', video_info: { format: 'mp4', success: true, url: 'https://video-play-m4-zb.drive.quark.cn/v.mp4?auth_key=1' } },
              { resolution: 'low', video_info: { format: 'm3u8', success: true, url: 'https://video-h-ekwe-zb.drive.quark.cn/index.m3u8?auth_key=2' } },
            ],
          },
        }),
        { status: 200, headers },
      );
    }
    if (href.startsWith('https://video-h-ekwe-zb.drive.quark.cn/index.m3u8')) {
      seenM3u8Cookie = String(new Headers(init?.headers).get('cookie') || '');
      if (!seenM3u8Cookie.includes('Video-Auth=video_auth_sig_99') || !seenM3u8Cookie.includes('__puus=fresh_puus_token')) {
        return new Response('412 Precondition Failed', { status: 412 });
      }
      return new Response('#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:6.0,\nseg0.ts\n#EXT-X-ENDLIST\n', { status: 200 });
    }
    throw new Error(`Unexpected fetch in Quark Video-Auth test: ${href}`);
  };

  const adapters = createAdapters({ QUARK_COOKIE: '__pus=old_pus; __puus=old_puus; other=1' });
  const src = source('quark');
  const file = { id: 'fid_quark_1', name: '01.法理学.mp4', size: 123456, modifiedAt: '2026-12-29T00:00:00Z' };

  const playlist = await adapters.quark.resolveM3u8(src, file, 'M3U8_AUTO_480');
  assert.match(seenM3u8Cookie, /__puus=fresh_puus_token/);
  assert.match(seenM3u8Cookie, /Video-Auth=video_auth_sig_99/);
  assert.match(seenM3u8Cookie, /__pus=old_pus/);
  assert.match(playlist.cookie || '', /Video-Auth=video_auth_sig_99/);
  assert.match(playlist.playlist, /#EXTM3U/);

  const mp4 = await adapters.quark.resolveStreamUrl(src, file);
  assert.equal(mp4.url, 'https://video-play-m4-zb.drive.quark.cn/v.mp4?auth_key=1');
  assert.match(mp4.cookie || '', /__puus=fresh_puus_token/);
  assert.match(mp4.cookie || '', /Video-Auth=video_auth_sig_99/);

  const qualities = await adapters.quark.listQualities(src, file);
  assert.equal(qualities.length, 2);
  assert.equal(qualities[0].format, 'mp4');
  assert.equal(qualities[1].format, 'hls');
});

test('夸克多档纯 MP4 视频按 qualityOverride 精准选择对应分辨率', async t => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });

  globalThis.fetch = async (input) => {
    const href = String(input);
    if (href.startsWith('https://drive-pc.quark.cn/1/clouddrive/file/v2/play')) {
      return Response.json({
        code: 0,
        message: 'ok',
        data: {
          video_list: [
            { resolution: 'super', video_info: { format: 'mp4', width: 1920, height: 1080, success: true, url: 'https://video-play.drive.quark.cn/1080.mp4' } },
            { resolution: 'high', video_info: { format: 'mp4', width: 960, height: 540, success: true, url: 'https://video-play.drive.quark.cn/540.mp4' } },
            { resolution: 'low', video_info: { format: 'mp4', width: 480, height: 270, success: true, url: 'https://video-play.drive.quark.cn/270.mp4' } },
          ],
        },
      });
    }
    throw new Error(`Unexpected fetch: ${href}`);
  };

  const adapters = createAdapters({ QUARK_COOKIE: '__pus=ok; __puus=ok' });
  const src = source('quark');
  const file = { id: 'fid_multi_mp4', name: 'intro.mp4', size: 28000000, modifiedAt: '2027-01-02T00:00:00Z' };

  const opts = await adapters.quark.listQualities(src, file);
  assert.deepEqual(opts.map(o => [o.id, o.height, o.format]), [
    ['M3U8_AUTO_1080', 1080, 'mp4'],
    ['M3U8_AUTO_480', 540, 'mp4'],
    ['M3U8_AUTO_360', 270, 'mp4'],
  ]);

  assert.equal((await adapters.quark.resolveStreamUrl(src, file, 'M3U8_AUTO_1080')).url, 'https://video-play.drive.quark.cn/1080.mp4');
  assert.equal((await adapters.quark.resolveStreamUrl(src, file, 'M3U8_AUTO_480')).url, 'https://video-play.drive.quark.cn/540.mp4');
  assert.equal((await adapters.quark.resolveStreamUrl(src, file, 'M3U8_AUTO_360')).url, 'https://video-play.drive.quark.cn/270.mp4');
});
