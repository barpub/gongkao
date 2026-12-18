import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { demoSource, fixture } from './helpers.mjs';

test('用 TypeScript 对比前后端的全量公开模型，字段和可选性一致', () => {
  const paths = ['../../frontend/src/types/index.ts', '../src/types.ts'].map(path => fileURLToPath(new URL(path, import.meta.url)));
  const program = ts.createProgram(paths, { noEmit: true, strict: true, target: ts.ScriptTarget.ESNext, types: [] });
  const checker = program.getTypeChecker();
  const [client, server] = paths.map(path => {
    const module = checker.getSymbolAtLocation(program.getSourceFile(path));
    const types = checker.getExportsOfModule(module).filter(symbol => symbol.flags & ts.SymbolFlags.Type);
    return new Map(types.map(symbol => [symbol.name, checker.getDeclaredTypeOfSymbol(symbol)]));
  });
  assert.deepEqual(new Set(client.keys()), new Set(server.keys()));
  assert.ok(client.size > 15);
  for (const [name, type] of client) {
    const expected = server.get(name);
    assert.ok(checker.isTypeAssignableTo(type, expected), name);
    assert.ok(checker.isTypeAssignableTo(expected, type), name);
    assert.deepEqual(new Set(type.getProperties().map(p => p.name)), new Set(expected.getProperties().map(p => p.name)), name);
  }
});

test('直接运行现有 frontend/src/services/api.ts 的完整 HTTP 请求流程', async t => {
  const backend = await fixture(t);
  const service = await readFile(new URL('../../frontend/src/services/api.ts', import.meta.url), 'utf8');
  const js = ts.transpileModule(service, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const storage = new Map();
  const client = {};
  vm.runInNewContext(js.outputText, {
    exports: client, URLSearchParams,
    fetch: (url, init) => fetch(backend.base + url, init),
    localStorage: {
      setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k), getItem: k => storage.get(k) ?? null,
    },
  });
  const { api } = client;
  await assert.rejects(api.getMe(), /登录/);
  const phone = '13800138920';
  const auth = await api.login(phone, (await api.sendLoginCode(phone)).demoCode);
  client.setAuthToken(auth.token);
  await api.updateProfile({ nickname: '备考同学' });
  assert.equal((await api.getMe()).user.nickname, '备考同学');
  const { items } = await api.listCourses({ exam: '国考', subject: '行测', module: '资料分析', seriesOnly: true, sort: 'hot' });
  const { course } = await api.getCourse(items[0].id);
  const ep = course.episodes[0];
  const ref = { courseId: course.id, episodeId: ep.id };
  assert.equal((await api.getEpisodeStreamInfo(course.id, ep.id)).mode, 'demo_canvas');
  assert.equal((await api.transferHandout(course.id, ep.id, 'local')).ok, true);
  const saved = await api.saveHistory({ ...ref, currentSec: 90, durationSec: ep.durationSec, lastQuestionLabel: '第1题' });
  assert.equal((await api.listHistory()).items[0].id, saved.item.id);
  await api.deleteHistory(saved.item.id);
  await api.clearHistory();
  const note = await api.createNote({ ...ref, timestampSec: 70, questionId: 1, tag: '个人讲解', content: '服务调用测试' });
  const result = await api.transferNotes({ ...ref, provider: 'quark' });
  await api.deleteNote(note.item.id);
  assert.equal((await api.importNotes(result.payload)).importedCount, 1);
  assert.equal((await api.listNotes({ ...ref, q: '服务调用' })).items[0].content, note.item.content);
  const q = ep.questions[1];
  const wrong = await api.addWrongbook({
    ...ref, courseTitle: course.title, episodeCode: ep.code, subject: ep.subject, subjectLabel: ep.subjectLabel,
    module: q.module, source: q.source, videoTimeSec: q.startSec, stem: q.stem, options: q.options,
    wrongPick: 'A', correct: q.correct, analysis: q.analysis, mastered: false,
  });
  await api.updateWrongbook(wrong.item.id, { mastered: true });
  const list = await api.listWrongbook({ subject: 'xingce', onlyUnmastered: true });
  assert.equal(list.items.some(item => item.id === wrong.item.id), false);
  await api.deleteWrongbook(wrong.item.id);
  assert.equal((await api.getUserBackup()).schema, 'kaogong-user-backup/v1');
  const created = await api.createSource(demoSource);
  assert.ok((await api.listTasks()).items.some(task => task.id === created.task.id));
  assert.ok((await api.listSources()).items.some(source => source.id === created.source.id));
  const updated = await api.updateSource(created.source.id, { simulateNewEpisodeTitle: '新课' });
  assert.equal(updated.course.episodes.at(-1).title, '新课');
  assert.equal((await api.syncSource(created.source.id)).changed, false);
  const entry = await api.saveCalibratedQuestions(course.id, ep.id, { questions: ep.questions });
  assert.deepEqual(entry.episode.questions, ep.questions);
  client.setAuthToken(null);
  await assert.rejects(api.getMe(), /登录/);
});
