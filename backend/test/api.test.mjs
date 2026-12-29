import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, rename, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../dist/app.js';
import { demoSource, events, eventually, fixture, listen, origins, providers } from './helpers.mjs';

test('课程筛选、六大分类、多网盘、选集、题目时间轴与申论整卷', async t => {
  const { json } = await fixture(t);
  const all = await json('/courses?sort=hot');
  assert.equal(all.total, all.items.length);
  assert.ok(all.total >= 12);
  assert.deepEqual(new Set(all.items.map(c => c.shareSource.provider)), new Set(providers));
  assert.ok(all.items.every((c, i) => !i || c.views <= all.items[i - 1].views));
  for (const exam of ['国考', '省考', '事业编', '选调生', '三支一扶', '军队文职']) {
    const list = await json(`/courses?exam=${exam}`);
    assert.ok(list.total >= 1);
    assert.ok(list.items.every(c => c.examCategory === exam));
  }
  for (const course of all.items) {
    assert.equal(course.shareSourceId, course.shareSource.id);
    assert.equal(course.shareSource.fileCount, course.episodes.length);
    assert.equal(course.shareSource.autoPollSeconds, 30);
    assert.equal(course.shareSource.liveMode, 'demo_fallback');
    for (const ep of course.episodes) {
      assert.ok(ep.questions.length >= 3 && ep.handoutLinks.length === 6);
      let end = 0;
      for (const q of ep.questions) {
        assert.equal(q.startSec, end);
        end = q.endSec;
        assert.ok(q.anchors.every(a => a.timeSec >= q.startSec && a.timeSec < end));
        if (ep.subject === 'xingce') {
          assert.deepEqual(q.options.map(o => o.key), ['A', 'B', 'C', 'D']);
          assert.ok(q.options.some(o => o.key === q.correct) && q.analysis);
          assert.ok(!q.options.some(o => /\.\d{8}/.test(o.text)));
        } else {
          assert.ok(q.keyPoints.length && q.requirement && q.scoreBadge);
        }
      }
      assert.equal(end, ep.durationSec);
      if (ep.subject === 'shenlun') {
        assert.equal(ep.materials.length, 6);
        assert.equal(ep.questions.reduce((sum, q) => sum + Number.parseInt(q.scoreBadge), 0), 100);
        for (const [i, m] of ep.materials.entries()) {
          assert.equal(m.fullTitle, `给定资料 ${i + 1}`);
          assert.ok(m.paragraphs.length >= 4 && m.paragraphs.join('').length > 300);
          assert.ok(!/<[^>]+>|\*\*|采分点|高亮/.test(m.paragraphs.join('')));
        }
      }
    }
  }
  const { items } = await json('/courses?exam=国考&subject=行测&module=资料分析&seriesOnly=true&q=林老师');
  assert.deepEqual(items.map(c => c.id), ['c1']);
  assert.ok((await json('/courses?subject=xingce')).items.every(c => c.subject === 'xingce'));
  assert.equal((await json('/courses?exam=省考&subject=职测')).total, 0);
  const byCount = (await json('/courses?sort=questions')).items.map(c => c.episodes.flatMap(e => e.questions).length);
  assert.deepEqual(byCount, byCount.toSorted((a, b) => b - a));
  const { course } = await json('/courses/c2');
  assert.equal(course.subject, 'shenlun');
  const info = await json(`/courses/c2/episodes/${course.episodes[0].id}/stream-info`);
  assert.equal(info.mode, 'demo_canvas');
  assert.equal(info.shareUrl, course.shareSource.shareUrl);
  assert.equal(info.remoteFileName, course.episodes[0].remoteFileName);
  await json('/courses/unknown', {}, 404);
  await json('/courses/c1/episodes/unknown/stream-info', {}, 404);
});

test('首页按合集和年份分页，排序变化时重新返回已显示的课程', async t => {
  const { json } = await fixture(t);
  const first = await json('/courses?view=home&limit=2');
  assert.equal(first.items.length, 2);
  const next = await json('/courses?view=home&limit=2&offset=2&order=' + first.order);
  assert.equal(next.start, 2);
  assert.deepEqual(first.items.concat(next.items), (await json('/courses?view=cards&pageSize=4')).items);
  const body = { ...demoSource, title: '【合集甲·练习】专项训练', folderPath: '/2027/职测' };
  const { course } = await json('/admin/sources', { method: 'POST', body });
  const changed = await json('/courses?view=home&limit=2&offset=2&order=' + first.order);
  assert.equal(changed.start, 0);
  assert.equal(changed.items.length, 4);
  assert.deepEqual(changed.collections, [{ name: '合集甲', count: 1 }]);
  const filtered = await json('/courses?view=home&collection=合集甲&year=2027');
  assert.deepEqual(filtered.items.map(item => item.id), [course.id]);
  assert.equal((await json('/courses?view=home&collection=合集甲&year=2026')).total, 0);
  const rest = await json('/courses?view=home&limit=all&offset=4&order=' + changed.order);
  assert.equal(rest.items.length + 4, changed.total);
});

test('Flutter 共用精简课程接口与登录后同步答案，修订题目不再显示旧答题记录', async t => {
  const api = await fixture(t);
  const cards = await api.json('/courses?view=cards&page=1&pageSize=2&compact=true');
  assert.equal(cards.items.length, 2);
  assert.ok(cards.items[0].firstEpisode.id);
  assert.equal(cards.items[0].episodes, undefined);
  const { token } = await api.login('13700000222');
  const { course } = await api.json('/courses/c1');
  const ep = course.episodes.find(item => item.questions.some(question => question.options));
  const q = ep.questions.find(item => item.options);
  const initial = await api.json('/answers', { token, method: 'PUT', body: {
    courseId: course.id, episodeId: ep.id, questionId: q.id, answer: q.correct, stem: q.stem,
  } });
  assert.equal(initial.incorrect, false);
  assert.equal((await api.json('/answers?courseId=' + course.id + '&episodeId=' + ep.id, { token })).items[0].answer, q.correct);
  const wrongPick = q.options.find(option => option.key !== q.correct).key;
  const retried = await api.json('/answers', { token, method: 'PUT', body: {
    courseId: course.id, episodeId: ep.id, questionId: q.id, answer: wrongPick, stem: q.stem,
  } });
  assert.equal(retried.incorrect, true);
  assert.equal((await api.json('/wrongbook', { token })).items.length, 1);
  assert.deepEqual(await api.json('/wrongbook?view=count', { token }), { count: 1 });
  await api.json('/admin/courses/' + course.id + '/episodes/' + ep.id + '/questions', { method: 'PUT', body: {
    questions: ep.questions.map(item => item.id === q.id ? { ...item, stem: item.stem + ' 修订版' } : item),
  } });
  assert.equal((await api.json('/answers?courseId=' + course.id + '&episodeId=' + ep.id, { token })).items.length, 0);
  await api.json('/answers', { token: 'invalid', method: 'PUT', body: {
    courseId: course.id, episodeId: ep.id, questionId: q.id, answer: q.correct, stem: q.stem,
  } }, 401);
});

test('演示码登录、个人资料持久化、备份与账号隔离', async t => {
  const api = await fixture(t);
  const phone = '13800138920';
  const { json } = api;
  await json('/user/me', {}, 401);
  await json('/user/backup', { token: 'bad' }, 401);
  await json('/auth/send-code', { method: 'POST', body: { phone: 'abc' } }, 400);
  const code = await json('/auth/send-code', { method: 'POST', body: { phone } });
  assert.equal(code.ok, true);
  assert.match(code.demoCode, /^\d{6}$/);
  await json('/auth/login', { method: 'POST', body: { phone, code: '000000' } }, 401);
  const { token, user } = await json('/auth/login', { method: 'POST', body: { phone, code: code.demoCode } });
  // 一次性验证码不可复用
  await json('/auth/login', { method: 'POST', body: { phone, code: code.demoCode } }, 401);
  assert.equal(user.phone, phone);
  assert.equal((await json('/user/me', { token })).user.id, user.id);
  const profile = { nickname: '云端练习生', examGoal: '省考 2027', autoSync: false };
  const result = await json('/user/profile', { token, method: 'PUT', body: profile });
  assert.deepEqual(result.user, { ...user, ...profile });
  await json('/user/profile', { token, method: 'PUT', body: { phone: '13900000000' } }, 400);
  const backup = await json('/user/backup', { token });
  assert.equal(backup.schema, 'kaogong-user-backup/v1');
  assert.equal(backup.user.nickname, profile.nickname);
  assert.ok(backup.history.length && backup.notes.length && backup.wrongbook.length);
  assert.ok(!JSON.stringify(backup).includes('sessions'));
  const another = await api.login('13610000002');
  assert.notEqual(another.user.id, user.id);
  assert.deepEqual((await json('/notes', { token: another.token })).items, []);
  await json(`/wrongbook/${backup.wrongbook[0].id}`, { token: another.token, method: 'PATCH', body: { mastered: true } }, 404);
  assert.ok(!(await readFile(api.storeFile, 'utf8')).includes(token));
  await api.close();
  const reopened = await createApp({ storeFile: api.storeFile, env: {} });
  t.after(() => reopened.close());
  const base = await listen(t, reopened.app);
  const me = await fetch(base + '/api/user/me', { headers: { Authorization: `Bearer ${token}` } });
  assert.deepEqual((await me.json()).user, result.user);
});

test('观看记录以用户和选集为键，更新、删除与清空', async t => {
  const { json, login } = await fixture(t);
  const { token } = await login();
  const { course } = await json('/courses/c1');
  const episode = course.episodes[1];
  const body = {
    courseId: course.id, episodeId: episode.id, currentSec: 112, durationSec: episode.durationSec, lastQuestionLabel: '第一题',
  };
  await json('/history', { method: 'POST', body }, 401);
  await json('/history', { method: 'POST', token, body: { ...body, currentSec: -2 } }, 400);
  const saved = await json('/history', { method: 'POST', token, body: { ...body, handoutSaved: true } });
  const changed = await json('/history', { method: 'POST', token, body: { ...body, currentSec: 211 } });
  assert.equal(saved.item.id, changed.item.id);
  assert.equal(changed.item.handoutSaved, true);
  assert.equal(changed.item.providerLabel, '百度网盘');
  const all = await json('/history', { token });
  assert.equal(all.items[0].currentSec, 211);
  assert.equal(all.items.filter(h => h.episodeId === episode.id).length, 1);
  await json('/history/' + saved.item.id, { token, method: 'DELETE' });
  assert.ok(!(await json('/history', { token })).items.some(h => h.id === saved.item.id));
  await json('/history', { token, method: 'DELETE' });
  assert.deepEqual((await json('/history', { token })).items, []);
});

test('错题本新增、幂等重试、筛选、分模块统计、掌握状态和备注', async t => {
  const { json, login } = await fixture(t);
  const { token } = await login('13700000003');
  const { course } = await json('/courses/c3');
  const ep = course.episodes[0];
  const q = ep.questions[0];
  const body = {
    courseId: course.id, episodeId: ep.id, courseTitle: course.title, episodeCode: ep.code,
    subject: ep.subject, subjectLabel: ep.subjectLabel, module: q.module, source: q.source,
    videoTimeSec: q.startSec, stem: q.stem, options: q.options, wrongPick: 'A', correct: q.correct, analysis: q.analysis, mastered: false,
  };
  const { item } = await json('/wrongbook', { method: 'POST', token, body });
  const repeat = await json('/wrongbook', { method: 'POST', token, body });
  assert.equal(item.id, repeat.item.id);
  const { stats, items } = await json('/wrongbook?subject=xingce&onlyUnmastered=true&q=决赛', { token });
  assert.deepEqual(stats, { total: 1, mastered: 0, byModule: { 判断推理: 1 } });
  assert.deepEqual(items, [item]);
  const path = '/wrongbook/' + item.id;
  await json(path, { method: 'PATCH', token, body: { mastered: true } });
  const edit = await json(path, { method: 'PATCH', token, body: { note: '充分条件' } });
  assert.ok(edit.item.mastered && edit.item.note === '充分条件');
  assert.equal((await json('/wrongbook?onlyUnmastered=true', { token })).items.length, 0);
  assert.equal((await json('/wrongbook?subject=shenlun', { token })).items.length, 0);
  assert.equal((await json('/wrongbook', { token })).stats.mastered, 1);
  assert.deepEqual(await json('/wrongbook?view=count', { token }), { count: 0 });
  await json(path, { method: 'DELETE', token });
  assert.equal((await json('/wrongbook', { token })).stats.total, 0);
});

test('考公笔记编辑、JSON 与 Markdown 下载、兼容两种前端 v1 笔记包、导入回滚', async t => {
  const { json, login, request } = await fixture(t);
  const { token } = await login();
  const { course } = await json('/courses/c1');
  const ep = course.episodes[1];
  const target = { courseId: course.id, episodeId: ep.id };
  const content = '考前回顾\n两期比重';
  const data = { ...target, timestampSec: 125, questionId: 2, tag: '高频坑点', content };
  const { item } = await json('/notes', { method: 'POST', token, body: data });
  const edit = await json('/notes/' + item.id, { method: 'PATCH', token, body: { tag: '答题思路' } });
  const scope = new URLSearchParams(target).toString();
  const listing = await json(`/notes?${scope}&tag=答题思路&q=回顾`, { token });
  assert.deepEqual(listing.items, [edit.item]);
  assert.ok(!(await json('/notes', {})).items.some(n => n.id === item.id));
  const exported = await request(`/notes/export?format=json&${scope}`, { token });
  assert.match(exported.headers.get('content-disposition'), /\.kgnotes\.json/);
  const payload = await exported.json();
  assert.equal(payload.schema, 'kaogong-notes/v1');
  assert.equal(payload.total, 1);
  assert.equal(payload.notes[0].timeLabel, '02:05');
  assert.equal(payload.episode.code, ep.code);
  const md = await request(`/notes/export?format=md&${scope}`, { token });
  assert.match(md.headers.get('content-disposition'), /\.md/);
  assert.match(md.headers.get('content-type'), /text\/markdown/);
  const markdown = await md.text();
  assert.ok(markdown.includes('02:05') && markdown.includes(content) && markdown.includes('kaogong-notes/v1'));
  await json('/notes/export?format=csv', { token }, 400);
  await json('/notes/' + item.id, { method: 'DELETE', token });
  assert.equal((await json('/notes?' + scope, { token })).items.length, 0);
  const submit = (body, expected) => json('/notes/import', { method: 'POST', token, body }, expected);
  const profile = { schema: payload.schema, notes: payload.notes, owner: '测试用户' };
  const restored = await submit(profile);
  assert.equal(restored.importedCount, 1);
  assert.deepEqual(restored.items, [edit.item]);
  assert.equal((await submit(profile)).importedCount, 0);
  const row = { tag: '速记口诀', questionId: 1, timestampSec: 28, content: '播放器笔记' };
  const player = { schema: payload.schema, episode: payload.episode, notes: [row] };
  assert.equal((await submit(player)).items[0].episodeId, ep.id);
  const override = await submit({ ...player, courseId: 'c1', episodeId: course.episodes[2].id });
  assert.equal(override.items[0].episodeId, course.episodes[2].id);
  const invalid = { ...profile, notes: [{ ...row, ...target }, { ...row, ...target, episodeId: 'missing' }] };
  await submit(invalid, 404);
  await submit({ ...player, schema: 'notes/v2' }, 400);
  assert.equal((await json('/notes?' + scope, { token })).items.length, 2);
});

test('笔记和讲义可选择五个网盘，临时笔记下载可用，讲义禁止本地 PDF 直接下载', async t => {
  const { json, login, dir } = await fixture(t);
  const { token } = await login();
  const { course } = await json('/courses/c2');
  const ep = course.episodes[0];
  const handout = `/courses/c2/episodes/${ep.id}/handout-transfer`;
  for (const provider of providers) {
    const prepared = await json(handout, { method: 'POST', body: { provider } });
    assert.equal(prepared.provider, provider);
    assert.equal(prepared.fileName, ep.handoutFileName);
    assert.ok((await (await fetch(prepared.transferUrl)).text()).includes(new URL(origins[provider]).host));
    const result = await json('/notes/transfer', { method: 'POST', token, body: { provider, courseId: 'c2', episodeId: ep.id } });
    assert.equal(result.provider, provider);
    assert.equal(result.noteCount, 1);
    assert.equal(result.payload.schema, 'kaogong-notes/v1');
    assert.ok(!result.transferUrl.includes(token));
    const page = await fetch(result.transferUrl);
    assert.ok((await page.text()).includes(new URL(origins[provider]).host));
    const actual = await fetch(result.transferUrl + '?download=1');
    assert.match(actual.headers.get('content-disposition'), /\.kgnotes\.json/);
    assert.deepEqual(await actual.json(), result.payload);
    assert.equal((await fetch(result.transferUrl + 'a')).status, 404);
  }
  await json(handout, { method: 'POST', body: { provider: 'bad' } }, 400);
  await json(handout, { method: 'POST', body: { provider: 'local' } }, 403);
  await json(`/courses/c2/episodes/${ep.id}/handout`, {}, 403);
  assert.deepEqual(await readdir(dir), ['store.json']);
});

test('新增分享源、指定讲义、解析任务及校准整卷，重新同步保留校准结果', async t => {
  const api = await fixture(t);
  const client = await events(t, api);
  const links = providers.map(provider => ({ provider, url: origins[provider] + '/s/handout123', extractCode: '1234' }));
  const body = { ...demoSource, subject: 'shenlun', subjectLabel: '综应', module: '综合应用A类', handoutLinks: links };
  const { course, source, task } = await api.json('/admin/sources', { method: 'POST', body });
  const pending = await client.next('parse_progress');
  assert.equal(pending.taskId, task.id);
  assert.ok(pending.progress < 100 && pending.status === 'parsing');
  const taskEvent = await client.next('parse_progress');
  assert.equal(taskEvent.taskId, task.id);
  assert.equal(taskEvent.courseId, course.id);
  assert.equal(taskEvent.progress, 100);
  assert.equal((await client.next('share_updated')).sourceId, source.id);
  assert.ok((await api.json('/admin/tasks')).items.some(t => t.id === task.id));
  assert.ok((await api.json('/admin/sources')).items.some(s => s.id === source.id));
  assert.equal((await api.json('/courses?sort=latest')).items[0].id, course.id);
  const ep = course.episodes[0];
  for (const link of links) {
    const reply = await api.json(`/courses/${course.id}/episodes/${ep.id}/handout-transfer`, { method: 'POST', body: { provider: link.provider } });
    assert.equal(reply.transferUrl, link.url);
    assert.equal(reply.extractCode, link.extractCode);
  }
  const path = `/admin/courses/${course.id}/episodes/${ep.id}/questions`;
  ep.questions[0].stem = '请根据资料概括本次应急处置中存在的问题。';
  ep.materials[0].paragraphs[0] = '经核实，这场暴雨发生在六月初。';
  const saved = await api.json(path, { method: 'PUT', body: { questions: ep.questions, materials: ep.materials } });
  assert.deepEqual(saved.episode.materials, ep.materials);
  const again = await api.json(path, { method: 'PUT', body: { questions: ep.questions } });
  assert.deepEqual(again.episode.materials, ep.materials);
  await api.json(path, { method: 'PUT', body: { questions: [{ ...ep.questions[0], endSec: 0 }] } }, 400);
  const result = await api.json(`/admin/sources/${source.id}`, { method: 'PUT', body: { simulateNewEpisodeTitle: '演练复盘' } });
  assert.deepEqual(result.course.episodes[0], again.episode);
  assert.equal(result.course.episodes.at(-1).handoutLinks[0].url, links[0].url);
});

test('SSE 双客户端心跳、链接更新、并发增集、指纹幂等及断开清理', async t => {
  const api = await fixture(t, {}, { heartbeatMs: 60 });
  const a = await events(t, api);
  const b = await events(t, api);
  assert.notEqual(a.connected.clientId, b.connected.clientId);
  assert.equal(api.hub.size, 2);
  assert.match(await a.next('heartbeat'), /heartbeat/);
  const { course } = await api.json('/courses/c1');
  const path = `/admin/sources/${course.shareSourceId}`;
  const shareUrl = 'https://pan.baidu.com/s/1ChangedShare';
  const update = body => api.json(path, { method: 'PUT', body });
  const first = await update({ shareUrl });
  assert.ok(first.changed);
  assert.notEqual(first.source.fingerprint, course.shareSource.fingerprint);
  for (const client of [a, b]) {
    const event = await client.next('share_updated');
    assert.equal(event.shareUrl, shareUrl);
    assert.deepEqual(event.course, first.course);
    assert.equal(event.courseId, course.id);
  }
  assert.equal((await api.json(path + '/sync', { method: 'POST' })).changed, false);
  assert.equal((await update({ shareUrl })).changed, false);
  a.close();
  await eventually(() => api.hub.size === 1);
  await Promise.all(['甲', '乙'].map(name => update({ simulateNewEpisodeTitle: '新增课堂' + name })));
  const next = await b.next('share_updated');
  const last = await b.next('share_updated');
  assert.equal(next.course.episodes.length, course.episodes.length + 1);
  assert.equal(last.course.episodes.length, course.episodes.length + 2);
  const latest = await api.json(path + '/sync', { method: 'POST' });
  assert.equal(latest.changed, false);
  assert.equal((await update({ simulateNewEpisodeTitle: '新增课堂甲' })).changed, false);
  assert.equal(latest.source.fingerprint, last.course.shareSource.fingerprint);
  assert.deepEqual(new Set(latest.course.episodes.slice(-2).map(ep => ep.title)), new Set(['新增课堂甲', '新增课堂乙']));
  const moved = await update({ shareUrl: 'https://drive.uc.cn/s/switch_demo' });
  assert.equal(moved.source.provider, 'uc');
  assert.equal((await b.next('share_updated')).provider, 'uc');
  b.close();
  await eventually(() => api.hub.size === 0);
});

test('并发写入没有丢失，原子替换失败时回滚内存和清理临时文件', async t => {
  const api = await fixture(t);
  const { token } = await api.login('13700000006');
  const { course } = await api.json('/courses/c1');
  const body = { courseId: course.id, episodeId: course.episodes[0].id, tag: '个人讲解', questionId: 1, timestampSec: 123 };
  const post = (i, status = 200) => api.json('/notes', { token, method: 'POST', body: { ...body, content: '并发笔记' + i } }, status);
  await Promise.all(Array.from({ length: 10 }, (_, i) => post(i)));
  const saved = JSON.parse(await readFile(api.storeFile, 'utf8'));
  assert.equal(saved.accounts.at(-1).notes.length, 10);
  const previous = join(api.dir, 'before.json');
  await rename(api.storeFile, previous);
  await mkdir(api.storeFile);
  try {
    await post(11, 500);
    assert.equal((await api.json('/notes', { token })).items.length, 10);
    assert.deepEqual((await readdir(api.dir)).sort(), ['before.json', 'store.json']);
  } finally {
    await rmdir(api.storeFile);
    await rename(previous, api.storeFile);
  }
  await post(11);
  assert.equal((await api.json('/notes', { token })).items.length, 11);
});

test('可选的管理手机号名单、非法 JSON、错误课程和无凭证分享降级', async t => {
  const api = await fixture(t, { ADMIN_PHONES: '13800138920' });
  await api.json('/admin/sources', {}, 401);
  const regular = await api.login('13600000029');
  await api.json('/admin/tasks', { token: regular.token }, 403);
  const { token } = await api.login();
  const body = { ...demoSource, provider: 'uc', shareUrl: 'drive.uc.cn/s/class135?pwd=abc1', extractCode: '' };
  const { source, course } = await api.json('/admin/sources', { token, method: 'POST', body });
  assert.equal(source.extractCode, 'abc1');
  assert.equal(source.liveMode, 'demo_fallback');
  assert.equal(source.shareUrl, 'https://drive.uc.cn/s/class135?pwd=abc1');
  assert.ok(course.episodes.length >= 2);
  await api.json('/admin/sources/unknown/sync', { token, method: 'POST' }, 404);
  await api.json('/admin/sources', { token, method: 'POST', body: { ...body, examCategory: '其他考试' } }, 400);
  const invalid = await fetch(api.base + '/api/auth/login', {
    method: 'POST', body: '{', headers: { 'Content-Type': 'application/json' },
  });
  assert.equal(invalid.status, 400);
  assert.ok((await invalid.json()).error);
});

test('临时笔记分享与账号隔离，10 分钟过期，转存快照保持生成时的内容', async t => {
  const api = await fixture(t);
  const { token } = await api.login();
  const result = await api.json('/notes/transfer', { method: 'POST', token, body: { provider: 'baidu' } });
  const url = result.transferUrl + '?download=1';
  assert.equal((await fetch(url.replace('/baidu/', '/uc/'))).status, 404);
  await api.json('/notes/' + result.payload.notes[0].id, { method: 'DELETE', token });
  const response = await fetch(url);
  assert.deepEqual(await response.json(), result.payload);
  const expired = Date.now() + 601_000;
  t.mock.method(Date, 'now', () => expired);
  assert.equal((await fetch(url)).status, 404);
  assert.equal((await fetch(result.transferUrl)).status, 404);
});

test('安全回归：未配管理员默认 403、OTP 5次锁定、登出吊销、公开脱敏、多集笔记防覆盖与 SSE 断线补发', async t => {
  // C2: 未配置 ADMIN_PHONES 且未开启 ALLOW_OPEN_ADMIN 时默认 403
  const locked = await fixture(t, { ALLOW_OPEN_ADMIN: 'false', ADMIN_PHONES: '' });
  await locked.json('/admin/sources', {}, 403);

  // C3 & M16: 随机 OTP 错误 5 次自动失效 + 登出立即吊销 token
  const phone = '13911112222';
  const sent = await locked.json('/auth/send-code', { method: 'POST', body: { phone } });
  assert.match(sent.demoCode, /^\d{6}$/);
  const wrongCode = sent.demoCode === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) {
    await locked.json('/auth/login', { method: 'POST', body: { phone, code: wrongCode } }, 401);
  }
  await locked.json('/auth/login', { method: 'POST', body: { phone, code: sent.demoCode } }, 401);

  const fresh = await locked.login(phone);
  await locked.json('/user/me', { token: fresh.token }, 200);
  await locked.json('/auth/logout', { method: 'POST', token: fresh.token }, 200);
  await locked.json('/user/me', { token: fresh.token }, 401);

  // M15: 公开课程接口不泄露网盘提取码 extractCode
  const pub = await locked.json('/courses');
  assert.ok(pub.items.every(c => c.shareSource.extractCode === undefined));

  // H8: 多集笔记包在播放页导入时保留每条笔记原本的选集归属
  const open = await fixture(t);
  const user = await open.login('13911113333');
  const { course } = await open.json('/courses/c1');
  const multiBundle = {
    schema: 'kaogong-notes/v1',
    courseId: 'c1',
    episodeId: course.episodes[0].id,
    notes: [
      { id: 'm1', courseId: 'c1', episodeId: course.episodes[0].id, timestampSec: 15, questionId: 1, tag: '答题思路', content: '第一集笔记' },
      { id: 'm2', courseId: 'c1', episodeId: course.episodes[1].id, timestampSec: 45, questionId: 2, tag: '高频坑点', content: '第二集笔记' },
    ],
  };
  const imported = await open.json('/notes/import', { method: 'POST', token: user.token, body: multiBundle });
  assert.equal(imported.importedCount, 2);
  assert.equal(imported.items.find(n => n.id === 'm2').episodeId, course.episodes[1].id);

  // H5: SSE 断线重连携带 Last-Event-ID 自动补发期间遗漏的 share_updated 事件
  const first = await events(t, open);
  const lastId = first.connected.lastEventId ?? 0;
  first.close();
  const sources = await open.json('/admin/sources');
  await open.json(`/admin/sources/${sources.items[0].id}`, {
    method: 'PUT',
    body: { simulateNewEpisodeTitle: '断线期间新增的加餐课' },
  });
  const controller = new AbortController();
  t.after(() => controller.abort());
  const replayRes = await open.request('/events/stream', {
    headers: { 'Last-Event-ID': String(lastId) },
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
  });
  const reader = replayRes.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  while (!buf.includes('event: share_updated')) {
    const chunk = await reader.read();
    assert.equal(chunk.done, false);
    buf += chunk.value;
  }
  assert.ok(buf.includes('断线期间新增的加餐课'));
});

test('管理员密码登录、实时上下架与置顶调控、免登录观看与转存埋点统计看板', async t => {
  const api = await fixture(t, {
    ADMIN_PHONES: '13800138920',
    ADMIN_PASSWORD: 'TestAdmin#2027',
    ALLOW_OPEN_ADMIN: 'false',
  });

  // 未登录时无法访问后台接口，但前台课程与埋点免登录可用
  await api.json('/admin/analytics', {}, 401);
  const pubBefore = await api.json('/courses?compact=true');
  assert.ok(pubBefore.total >= 20);
  const targetCourse = pubBefore.items[5];
  const targetEp = targetCourse.episodes[0];

  // 错误密码 401，正确密码返回管理员会话 token
  await api.json('/auth/admin-login', { method: 'POST', body: { phone: '13800138920', password: 'wrong' } }, 401);
  const admin = await api.json('/auth/admin-login', {
    method: 'POST',
    body: { phone: '13800138920', password: 'TestAdmin#2027' },
  });
  assert.equal(admin.isAdmin, true);
  assert.ok(admin.token.length >= 40);

  // 免登录上报视频观看点击 + 网页转链点击 + 讲义转存
  await api.json('/analytics/event', {
    method: 'POST',
    body: { type: 'video_play', courseId: targetCourse.id, episodeId: targetEp.id, provider: 'baidu' },
  });
  await api.json('/analytics/event', {
    method: 'POST',
    body: { type: 'share_open', courseId: targetCourse.id, episodeId: targetEp.id, provider: 'baidu' },
  });
  await api.json(`/courses/${targetCourse.id}/episodes/${targetEp.id}/handout-transfer`, {
    method: 'POST',
    body: { provider: 'baidu' },
  });

  const stats = await api.json('/admin/analytics', { token: admin.token });
  assert.equal(stats.totals.videoClicks, 2);
  assert.equal(stats.totals.shareRedirects, 1);
  assert.equal(stats.totals.handoutTransfers, 1);
  assert.equal(stats.totals.conversionRate, 50);
  assert.equal(stats.byProvider.baidu, 1);
  assert.equal(stats.daily.length, 14);
  assert.equal(stats.topCourses[0].courseId, targetCourse.id);
  assert.ok(stats.recentEvents.length >= 3);

  // 管理员实时调控：置顶 -> 下架隐藏 -> 上架
  await api.json(`/admin/courses/${targetCourse.id}/control`, {
    method: 'PATCH',
    token: admin.token,
    body: { pinned: true, playbackMode: 'share_redirect' },
  });
  const afterPin = await api.json('/courses?compact=true');
  assert.equal(afterPin.items[0].id, targetCourse.id);
  assert.equal(afterPin.items[0].pinned, true);

  await api.json(`/admin/courses/${targetCourse.id}/control`, {
    method: 'PATCH',
    token: admin.token,
    body: { published: false },
  });
  const afterHide = await api.json('/courses?compact=true');
  assert.equal(afterHide.items.some(c => c.id === targetCourse.id), false);
  await api.json(`/courses/${targetCourse.id}`, {}, 404);
  const adminList = await api.json('/admin/courses', { token: admin.token });
  assert.equal(adminList.items.some(c => c.id === targetCourse.id && c.published === false), true);
});

test('OpenList 热配置连通性测试、302 直链与百度 M3U8 播放列表（含签名分片与防篡改校验）', async t => {
  // 1. 模拟一个本地 OpenList 服务，返回 .m3u8 或直链
  let openlistUrl = 'https://cdn.baidupcs.com/video/lesson1.mp4';
  const mockOpenlist = await listen(t, async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    assert.equal(req.headers.authorization, 'ol-secret-token');
    if (req.url === '/api/fs/list') {
      const content = body.path === '/'
        ? [{ name: 'kaogong', is_dir: true, size: 0, modified: '2026-12-18' }]
        : [{ id: '123456789', name: '01 基础课.mp4', is_dir: false, size: 1024, modified: '2026-12-18' }];
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 200, data: { content, total: content.length } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 200, data: { raw_url: openlistUrl } }));
  });

  const api = await fixture(t, {
    ADMIN_PHONES: '13800138920',
    ADMIN_PASSWORD: 'TestAdmin#2027',
    ALLOW_OPEN_ADMIN: 'false',
  });
  const admin = await api.json('/auth/admin-login', {
    method: 'POST',
    body: { phone: '13800138920', password: 'TestAdmin#2027' },
  });

  // 2. 通过后台接口热更新 OpenList 配置（免重启）并测试连通性
  const savedCfg = await api.json('/admin/cloud-config', {
    method: 'PUT',
    token: admin.token,
    body: {
      openlistBaseUrl: mockOpenlist,
      openlistToken: 'ol-secret-token',
      openlistUse302: true,
      defaultPlaybackMode: 'baidu_m3u8',
    },
  });
  assert.equal(savedCfg.config.openlistBaseUrl, mockOpenlist);
  assert.equal(savedCfg.config.hasOpenlistToken, true);
  const tested = await api.json('/admin/cloud-config/test-openlist', { method: 'POST', token: admin.token });
  assert.equal(tested.ok, true);
  assert.equal(tested.entryCount, 1);

  // 3. 新建百度课程，验证 OpenList 302 直链模式直接返回 CDN URL（零服务器视频带宽）
  const created = await api.json('/admin/sources', {
    method: 'POST',
    token: admin.token,
    body: {
      ...demoSource,
      provider: 'baidu',
      shareUrl: 'https://pan.baidu.com/s/1RealOpenlistShare?pwd=abcd',
      extractCode: 'abcd',
      folderPath: '/课程',
      playbackMode: 'baidu_m3u8',
    },
  });
  const ep = created.course.episodes[0];
  const info302 = await api.json(`/courses/${created.course.id}/episodes/${ep.id}/stream-info`);
  assert.equal(info302.mode, 'direct_url');
  assert.equal(info302.streamUrl, openlistUrl);
  assert.ok(info302.fallbackProxyStreamUrl.startsWith('/api/stream/proxy/'));

  // 4. 切回百度原生 M3U8：清空 OpenList，热更新 BAIDU_COOKIE，拦截百度 /share/streaming 验证 M3U8 重写与签名防篡改
  await api.json('/admin/cloud-config', {
    method: 'PUT',
    token: admin.token,
    body: { openlistBaseUrl: '', baiduCookie: 'BDUSS=test-bduss-value-123456; STOKEN=test-stoken' },
  });
  const view = await api.json('/admin/cloud-config', { token: admin.token });
  assert.equal(view.config.hasBaiduCookie, true);
  assert.match(view.config.baiduCookiePreview, /^BDUSS=test-b\*\*\*/);
  assert.doesNotMatch(JSON.stringify(view), /test-bduss-value-123456/);

  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (href.startsWith('https://pan.baidu.com/share/verify')) {
      return Response.json({ errno: 0, randsk: 'mock-sekey' });
    }
    if (href.startsWith('https://pan.baidu.com/s/')) {
      return new Response('<script>{"uk":0,"share_uk":"88888","shareid":99999,"sign":"sig1","timestamp":1700000000}</script>', {
        headers: { 'Content-Type': 'text/html' },
      });
    }
    if (href.startsWith('https://pan.baidu.com/share/streaming')) {
      return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10.0,\nhttps://qdall01.baidupcs.com/hls/seg1.ts?sign=ok\n#EXT-X-ENDLIST\n', {
        headers: { 'Content-Type': 'application/vnd.apple.mpegurl' },
      });
    }
    return realFetch(input, init);
  });

  const infoHls = await api.json(`/courses/${created.course.id}/episodes/${ep.id}/stream-info`);
  assert.equal(infoHls.mode, 'hls_m3u8');
  assert.match(infoHls.streamUrl, /^\/api\/stream\/hls\/.+\/index\.m3u8\?v=/);

  // 默认 M3U8 保留百度 CDN 直连分片（0 服务器带宽）
  const directM3u8 = await (await fetch(api.base + infoHls.streamUrl)).text();
  assert.ok(directM3u8.includes('https://qdall01.baidupcs.com/hls/seg1.ts?sign=ok'));

  // 带 ?proxySegments=1 时重写为 HMAC 签名分片地址，篡改签名返回 403
  const proxyM3u8 = await (await fetch(api.base + infoHls.fallbackProxyStreamUrl)).text();
  assert.ok(proxyM3u8.includes('/api/stream/hls-seg?t='));
  assert.equal((await fetch(api.base + '/api/stream/hls-seg?t=tampered.token')).status, 403);
});

test('旧分享链接分组管理、批量换链、一键清理演示占位与残留记录、多网盘主用切换', async t => {
  const api = await fixture(t, {
    ADMIN_PHONES: '13800138920',
    ADMIN_PASSWORD: 'TestPassword@2027',
    ALLOW_OPEN_ADMIN: 'false',
  });
  const admin = await api.json('/auth/admin-login', {
    method: 'POST',
    body: { phone: '13800138920', password: 'TestPassword@2027' },
  });

  // 1. 先让 c1 产生观看记录与点击统计，验证后续删除占位时不会残留幽灵课程
  const before = await api.json('/courses');
  const firstCourse = before.items[0];
  await api.json('/history', {
    method: 'POST',
    token: admin.token,
    body: {
      courseId: firstCourse.id,
      episodeId: firstCourse.episodes[0].id,
      currentSec: 42,
      durationSec: 600,
      lastQuestionLabel: '第1题',
      handoutSaved: false,
    },
  });
  await api.json('/analytics/event', {
    method: 'POST',
    body: { type: 'video_play', courseId: firstCourse.id, episodeId: firstCourse.episodes[0].id },
  });

  // 2. 分组总览应识别出内置演示占位课
  const groupsRes = await api.json('/admin/share-groups', { token: admin.token });
  assert.ok(groupsRes.demoCount > 0);
  const oldUrl = firstCourse.shareSource.shareUrl;

  // 3. 批量换链
  const replaced = await api.json('/admin/share-groups/replace', {
    method: 'POST',
    token: admin.token,
    body: { oldShareUrl: oldUrl, newShareUrl: 'https://pan.baidu.com/s/1kg_demo_replaced?pwd=abcd' },
  });
  assert.equal(replaced.updatedCourses, 1);

  // 4. 一键彻底清理全部演示占位，同步清理观看记录与看板残留
  const deleted = await api.json('/admin/share-groups/delete', {
    method: 'POST',
    token: admin.token,
    body: { mode: 'demo_fallback' },
  });
  assert.equal(deleted.removedCourses, groupsRes.demoCount);
  const afterCourses = await api.json('/courses');
  assert.equal(afterCourses.total, 0);
  const afterHistory = await api.json('/history', { token: admin.token });
  assert.equal(afterHistory.items.length, 0);
  const afterAnalytics = await api.json('/admin/analytics', { token: admin.token });
  assert.equal(afterAnalytics.topCourses.length, 0);

  // 5. 多网盘融合热配置 + 切换当前主用网盘
  const updatedCfg = await api.json('/admin/cloud-config', {
    method: 'PUT',
    token: admin.token,
    body: { quarkCookie: 'qk_test_cookie_998877', activeProvider: 'quark', enabledProviders: ['baidu', 'quark'] },
  });
  assert.equal(updatedCfg.config.activeProvider, 'quark');
  assert.deepEqual(updatedCfg.config.enabledProviders, ['baidu', 'quark']);
  const quarkStat = updatedCfg.config.providers.find(p => p.provider === 'quark');
  assert.equal(quarkStat.configured, true);
  assert.doesNotMatch(JSON.stringify(updatedCfg), /qk_test_cookie_998877/);
});

test('百度分享链接失效（链接不存在）时默认自动彻底清除，且支持先隐藏再换链恢复', async t => {
  const realFetch = globalThis.fetch;
  let shareExpired = false;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (href.startsWith('https://pan.baidu.com/s/1expiredTestShare')) {
      if (shareExpired) {
        return new Response('<html><head><title>百度网盘-链接不存在</title></head><body>啊哦，你来晚了，分享的文件已经被取消了</body></html>', {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }
      return new Response('<html><head><title>百度网盘 请输入提取码</title></head><body>{"share_uk":"12345","shareid":67890}</body></html>', {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    if (href.startsWith('https://pan.baidu.com/share/verify')) {
      return Response.json({ errno: 0, randsk: 'mock-sekey' });
    }
    if (href.startsWith('https://pan.baidu.com/share/list')) {
      return Response.json({
        errno: 0,
        list: [{ fs_id: '90001', server_filename: '01 有效测试课.mp4', isdir: 0, size: 10240, server_mtime: 1700000000 }],
      });
    }
    return realFetch(input, init);
  });

  const api = await fixture(t, {
    ADMIN_PHONES: '13800138920',
    ADMIN_PASSWORD: 'TestPassword@2027',
    ALLOW_OPEN_ADMIN: 'false',
    BAIDU_PUBLIC_LIST: 'true',
  });
  const admin = await api.json('/auth/admin-login', {
    method: 'POST',
    body: { phone: '13800138920', password: 'TestPassword@2027' },
  });

  const created = await api.json('/admin/sources', {
    method: 'POST',
    token: admin.token,
    body: {
      title: '2027失效自动清除测试课',
      examCategory: '国考',
      subject: 'xingce',
      subjectLabel: '行测',
      module: '常识判断',
      teacher: '测试老师',
      provider: 'baidu',
      shareUrl: 'https://pan.baidu.com/s/1expiredTestShare?pwd=abcd',
      extractCode: 'abcd',
      folderPath: '/',
      autoPollSeconds: 600,
    },
  });
  assert.equal(created.source.liveMode, 'live_share');

  // 初始有效，前台可见
  const liveBefore = await api.json(`/courses/${created.course.id}`);
  assert.equal(liveBefore.course.id, created.course.id);

  // 1. 模拟百度分享链接失效：显式传 autoDeleteInvalid: false 可仅隐藏
  shareExpired = true;
  const hiddenCheck = await api.json('/admin/share-groups/check', {
    method: 'POST',
    token: admin.token,
    body: { shareUrl: created.source.shareUrl, autoDeleteInvalid: false, autoHideInvalid: true },
  });
  assert.equal(hiddenCheck.invalid, 1);
  assert.equal(hiddenCheck.details[0].action, 'hidden');
  await api.json(`/courses/${created.course.id}`, {}, 404);

  // 2. 默认一键检测（autoDeleteInvalid 默认为 true）应自动彻底清除失效分享链接及课程
  const purgedCheck = await api.json('/admin/share-groups/check', {
    method: 'POST',
    token: admin.token,
    body: { shareUrl: created.source.shareUrl },
  });
  assert.equal(purgedCheck.valid, 0);
  assert.equal(purgedCheck.invalid, 1);
  assert.equal(purgedCheck.details[0].action, 'deleted');

  const adminCourses = await api.json('/admin/courses', { token: admin.token });
  assert.ok(!adminCourses.items.some(c => c.id === created.course.id));
});

test('一键粘贴网盘分享文案智能拆分支并自动对应讲义', async t => {
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (href.startsWith('https://pan.baidu.com/s/1smartPasteDemo')) {
      return new Response('<html><head><title>百度网盘</title></head><body>{"share_uk":"55555","shareid":66666}</body></html>', {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    if (href.startsWith('https://pan.baidu.com/share/verify')) {
      return Response.json({ errno: 0, randsk: 'mock-sekey' });
    }
    if (href.startsWith('https://pan.baidu.com/share/list')) {
      const u = new URL(href);
      const dir = u.searchParams.get('dir') || '';
      if (!dir) {
        return Response.json({
          errno: 0,
          list: [{ fs_id: 1, server_filename: '我的资源', path: '/我的资源', isdir: 1, size: 0, server_mtime: 1700000000 }],
        });
      }
      if (dir === '/我的资源') {
        return Response.json({
          errno: 0,
          list: [{ fs_id: 2, server_filename: '【125】张小龙', path: '/我的资源/【125】张小龙', isdir: 1, size: 0, server_mtime: 1700000000 }],
        });
      }
      if (dir === '/我的资源/【125】张小龙') {
        return Response.json({
          errno: 0,
          list: [{ fs_id: 3, server_filename: '2027张小龙申论一类文模版', path: '/我的资源/【125】张小龙/2027张小龙申论一类文模版', isdir: 1, size: 0, server_mtime: 1700000000 }],
        });
      }
      if (dir === '/我的资源/【125】张小龙/2027张小龙申论一类文模版') {
        return Response.json({
          errno: 0,
          list: [
            { fs_id: 101, server_filename: '01.申论一类文模板精讲.mp4', path: '/我的资源/【125】张小龙/2027张小龙申论一类文模版/01.申论一类文模板精讲.mp4', isdir: 0, size: 500000, server_mtime: 1700000000 },
            { fs_id: 102, server_filename: '2027张小龙申论一类文模板讲义.pdf', path: '/我的资源/【125】张小龙/2027张小龙申论一类文模版/2027张小龙申论一类文模板讲义.pdf', isdir: 0, size: 204800, server_mtime: 1700000000 },
          ],
        });
      }
      return Response.json({ errno: 0, list: [] });
    }
    return realFetch(input, init);
  });

  const api = await fixture(t, {
    ADMIN_PHONES: '13800138920',
    ADMIN_PASSWORD: 'TestPassword@2027',
    ALLOW_OPEN_ADMIN: 'false',
  });
  const admin = await api.json('/auth/admin-login', {
    method: 'POST',
    body: { phone: '13800138920', password: 'TestPassword@2027' },
  });

  const started = await api.json('/admin/smart-import', {
    method: 'POST',
    token: admin.token,
    body: {
      rawText: '复制这段内容后打开百度网盘APP，操作更方便哦。 链接:https://pan.baidu.com/s/1smartPasteDemo?pwd=aoia --来自百度网盘超级会员V1的分享',
    },
  });
  assert.equal(started.job.provider, 'baidu');
  assert.equal(started.job.extractCode, 'aoia');

  let job = started.job;
  for (let i = 0; i < 30 && job.status === 'running'; i++) {
    await new Promise(r => setTimeout(r, 50));
    job = (await api.json(`/admin/smart-import/${job.jobId}`, { token: admin.token })).job;
  }
  assert.equal(job.status, 'done');
  assert.equal(job.importedCourses, 1);
  assert.equal(job.importedEpisodes, 1);
  assert.equal(job.totalHandouts, 1);
  assert.equal(job.matchedEpisodes, 1);
  assert.equal(job.branches[0].subjectLabel, '申论');
  assert.match(job.branches[0].title, /^【张小龙·2027】/);
});

test('夸克网盘分享文案免 Cookie 一键智能扫描分支、识别事业编/综应并自动对应讲义', async t => {
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (href.startsWith('https://drive-h.quark.cn/1/clouddrive/share/sharepage/token')) {
      return Response.json({ status: 200, code: 0, message: 'ok', data: { stoken: 'mock-quark-stoken' } });
    }
    if (href.startsWith('https://drive-h.quark.cn/1/clouddrive/share/sharepage/detail')) {
      const u = new URL(href);
      const fid = u.searchParams.get('pdir_fid');
      if (fid === '0') {
        return Response.json({ code: 0, data: { list: [{ fid: 'f1', file_name: '事业编', dir: true, size: 0, updated_at: 1700000000000 }] }, metadata: { _total: 1 } });
      }
      if (fid === 'f1') {
        return Response.json({ code: 0, data: { list: [{ fid: 'f2', file_name: '【005】事业编课程', dir: true, size: 0, updated_at: 1700000000000 }] }, metadata: { _total: 1 } });
      }
      if (fid === 'f2') {
        return Response.json({ code: 0, data: { list: [{ fid: 'f3', file_name: '2027年事业单位课程', dir: true, size: 0, updated_at: 1700000000000 }] }, metadata: { _total: 1 } });
      }
      if (fid === 'f3') {
        return Response.json({ code: 0, data: { list: [{ fid: 'f4', file_name: '01【综应A】2027超格事业单位综应A理论实战班', dir: true, size: 0, updated_at: 1700000000000 }] }, metadata: { _total: 1 } });
      }
      if (fid === 'f4') {
        return Response.json({
          code: 0,
          data: {
            list: [
              { fid: 'v1', file_name: '01.综应A导学课.mp4', dir: false, size: 123456, updated_at: 1700000000000 },
              { fid: 'p1', file_name: '2027超格综应A理论实战讲义.pdf', dir: false, size: 45678, updated_at: 1700000000000 },
            ],
          },
          metadata: { _total: 2 },
        });
      }
      return Response.json({ code: 0, data: { list: [] }, metadata: { _total: 0 } });
    }
    return realFetch(input, init);
  });

  const api = await fixture(t, {
    ADMIN_PHONES: 'garcin',
    ADMIN_PASSWORD: 'TestPass@2027',
    ALLOW_OPEN_ADMIN: 'false',
  });
  const admin = await api.json('/auth/admin-login', {
    method: 'POST',
    body: { phone: 'garcin', password: 'TestPass@2027' },
  });

  const started = await api.json('/admin/smart-import', {
    method: 'POST',
    token: admin.token,
    body: {
      rawText: '我用夸克网盘给你分享了「事业编」，点击链接或复制整段内容，打开「夸克APP」即可获取。\n/~d88c3d5VOM~:/\n链接：https://pan.quark.cn/s/08c7a7177a81',
    },
  });
  assert.equal(started.job.provider, 'quark');

  let job = started.job;
  for (let i = 0; i < 30 && job.status === 'running'; i++) {
    await new Promise(r => setTimeout(r, 50));
    job = (await api.json(`/admin/smart-import/${job.jobId}`, { token: admin.token })).job;
  }
  assert.equal(job.status, 'done');
  assert.equal(job.importedCourses, 1);
  assert.equal(job.importedEpisodes, 1);
  assert.equal(job.matchedEpisodes, 1);
  assert.equal(job.branches[0].examCategory, '事业编');
  assert.equal(job.branches[0].subjectLabel, '综应');
  assert.equal(job.branches[0].institution, '超格');
  assert.match(job.branches[0].title, /^【超格·2027】/);
});

test('每日凌晨 03:00 (UTC+8) 定时巡检时间计算与手动触发接口', async t => {
  const { computeNextDailyRun } = await import('../dist/watcher.js');

  // 北京时间 02:30 -> 下次应为当天 03:00（30 分钟后）
  const before3am = new Date('2026-12-19T02:30:00+08:00');
  const r1 = computeNextDailyRun(before3am, 3, 0, 8);
  assert.equal(r1.next.toISOString(), new Date('2026-12-19T03:00:00+08:00').toISOString());
  assert.equal(r1.delayMs, 30 * 60_000);

  // 北京时间 03:05 -> 下次应为次日 03:00
  const after3am = new Date('2026-12-19T03:05:00+08:00');
  const r2 = computeNextDailyRun(after3am, 3, 0, 8);
  assert.equal(r2.next.toISOString(), new Date('2026-12-20T03:00:00+08:00').toISOString());

  // 后台状态接口应返回每天 03:00 (UTC+8) 调度信息
  const api = await fixture(t, {
    ADMIN_PHONES: 'garcin',
    ADMIN_PASSWORD: 'TestPass@2027',
    ALLOW_OPEN_ADMIN: 'false',
  });
  const admin = await api.json('/auth/admin-login', {
    method: 'POST',
    body: { phone: 'garcin', password: 'TestPass@2027' },
  });
  const statusRes = await api.json('/admin/daily-sync/status', { token: admin.token });
  assert.equal(statusRes.dailySync.enabled, true);
  assert.equal(statusRes.dailySync.schedule, '每天 03:00 (UTC+8)');
  assert.ok(statusRes.dailySync.nextRunAt);
});

test('无视频纯真题/PDF 分享分支自动归入独立真题区并支持后台上下架、置顶与删除', async t => {
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (href.startsWith('https://drive-h.quark.cn/1/clouddrive/share/sharepage/token')) {
      return Response.json({ status: 200, code: 0, message: 'ok', data: { stoken: 'mock-paper-stoken' } });
    }
    if (href.startsWith('https://drive-h.quark.cn/1/clouddrive/share/sharepage/detail')) {
      const u = new URL(href);
      const fid = u.searchParams.get('pdir_fid');
      if (fid === '0') {
        return Response.json({
          code: 0,
          data: { list: [{ fid: 'pdir1', file_name: '2027国考历年真题汇编', dir: true, size: 0, updated_at: 1700000000000 }] },
          metadata: { _total: 1 },
        });
      }
      if (fid === 'pdir1') {
        return Response.json({
          code: 0,
          data: {
            list: [
              { fid: 'doc1', file_name: '2026国考行测副省级真题卷.pdf', dir: false, size: 1200000, updated_at: 1700000000000 },
              { fid: 'doc2', file_name: '2026国考申论地市级真题及解析.pdf', dir: false, size: 980000, updated_at: 1700000000000 },
            ],
          },
          metadata: { _total: 2 },
        });
      }
      return Response.json({ code: 0, data: { list: [] }, metadata: { _total: 0 } });
    }
    return realFetch(input, init);
  });

  const api = await fixture(t, {
    ADMIN_PHONES: 'garcin',
    ADMIN_PASSWORD: 'TestPass@2027',
    ALLOW_OPEN_ADMIN: 'false',
  });
  const admin = await api.json('/auth/admin-login', {
    method: 'POST',
    body: { phone: 'garcin', password: 'TestPass@2027' },
  });

  const started = await api.json('/admin/smart-import', {
    method: 'POST',
    token: admin.token,
    body: { rawText: '链接：https://pan.quark.cn/s/purepapers999' },
  });
  let job = started.job;
  for (let i = 0; i < 30 && job.status === 'running'; i++) {
    await new Promise(r => setTimeout(r, 50));
    job = (await api.json(`/admin/smart-import/${job.jobId}`, { token: admin.token })).job;
  }
  assert.equal(job.status, 'done');
  assert.equal(job.importedCourses, 0);
  assert.equal(job.importedPapers, 1);
  assert.equal(job.totalPaperFiles, 2);

  // 公开真题区应可见，不混入视频课程区
  const pubPapers = await api.json('/papers');
  assert.equal(pubPapers.total, 1);
  assert.equal(pubPapers.totalFiles, 2);
  const paperId = pubPapers.items[0].id;

  // 管理员下架后前台隐藏，删除后彻底移除
  await api.json(`/admin/papers/${paperId}`, {
    method: 'PATCH',
    token: admin.token,
    body: { published: false, pinned: true },
  });
  assert.equal((await api.json('/papers')).total, 0);
  await api.json(`/admin/papers/${paperId}`, { method: 'DELETE', token: admin.token });
  assert.equal((await api.json('/admin/papers', { token: admin.token })).total, 0);
});

test('网站公告后台可修改实时生效，且公开返回历史访问人数、实时在线人数、历史转存数与历史流量消耗', async t => {
  const api = await fixture(t, {
    ADMIN_PHONES: 'garcin',
    ADMIN_PASSWORD: 'TestPass@2027',
    ALLOW_OPEN_ADMIN: 'false',
  });

  // 1. 公开接口默认返回公告与四项指标
  const init = await api.json('/site/overview');
  assert.equal(init.announcement.enabled, true);
  assert.equal(init.announcement.showMetrics, true);
  assert.ok(init.announcement.title.length > 0);
  assert.equal(typeof init.stats.totalVisitors, 'number');
  assert.equal(typeof init.stats.onlineUsers, 'number');
  assert.equal(typeof init.stats.totalTransfers, 'number');
  assert.ok(init.stats.totalTrafficBytes >= 0);

  // 2. 访问人数去重累加，流量消耗随响应增长
  const v1 = await api.json('/site/visit', { method: 'POST', body: { visitorId: 'visitor-alpha-001' } });
  assert.equal(v1.stats.totalVisitors, 1);
  const v1Dup = await api.json('/site/visit', { method: 'POST', body: { visitorId: 'visitor-alpha-001' } });
  assert.equal(v1Dup.stats.totalVisitors, 1);
  const v2 = await api.json('/site/visit', { method: 'POST', body: { visitorId: 'visitor-beta-002' } });
  assert.equal(v2.stats.totalVisitors, 2);
  assert.ok(v2.stats.totalTrafficBytes > 0);

  // 3. 未登录管理员不可修改公告
  await api.json('/admin/announcement', {
    method: 'PUT',
    body: { title: '非法修改' },
  }, 401);

  // 4. 管理员修改公告后立即对前台与看板生效
  const admin = await api.json('/auth/admin-login', {
    method: 'POST',
    body: { phone: 'garcin', password: 'TestPass@2027' },
  });
  const saved = await api.json('/admin/announcement', {
    method: 'PUT',
    token: admin.token,
    body: {
      enabled: true,
      title: '2027 考季通知',
      content: '今晚 22:00 新增申论冲刺班，请及时转存讲义。',
      showMetrics: true,
    },
  });
  assert.equal(saved.announcement.title, '2027 考季通知');
  assert.equal(saved.announcement.content, '今晚 22:00 新增申论冲刺班，请及时转存讲义。');

  const after = await api.json('/site/overview');
  assert.equal(after.announcement.title, '2027 考季通知');
  assert.equal(after.announcement.content, '今晚 22:00 新增申论冲刺班，请及时转存讲义。');
  assert.equal(after.stats.totalVisitors, 2);
  assert.ok(after.stats.totalTrafficBytes >= v2.stats.totalTrafficBytes);

  const summary = await api.json('/admin/analytics', { token: admin.token });
  assert.equal(summary.totals.totalVisitors, 2);
  assert.ok(summary.totals.totalTrafficBytes > 0);
});
