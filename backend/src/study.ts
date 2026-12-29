import { randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { providerInfo } from './adapters/share.js';
import { account } from './auth.js';
import { sampleStudy } from './content/seed.js';
import { ApiError, byId, findEpisode, sha256, type Database, type StudyData } from './model.js';
import type { RuntimeCloudConfig } from './cloud-config.js';
import { loadQuestionBankFromCloud } from './question-bank-cloud.js';
import type { JsonStore } from './store.js';
import type { Episode, StudyAnswer, WatchHistoryItem, WrongQuestionItem } from './types.js';
import { longText, matches, options, queryText, reference, seconds, subject, text } from './validation.js';

const watch = reference.extend({
  currentSec: seconds, durationSec: seconds, lastQuestionLabel: z.string().max(1000), handoutSaved: z.boolean().optional(),
});
const wrong = reference.extend({
  courseTitle: z.string().trim().min(1).max(1000), episodeCode: text, subject, subjectLabel: text,
  module: text, source: z.string().trim().min(1).max(1000), videoTimeSec: seconds, stem: longText,
  options: options.optional(), wrongPick: text.optional(), correct: z.string().max(2000), analysis: z.string().max(20_000),
  note: z.string().max(20_000).optional(), mastered: z.boolean().default(false),
});
const updates = z.strictObject({ mastered: z.boolean().optional(), note: wrong.shape.note });
const answerInput = reference.extend({ questionId: z.int().positive(), answer: longText, stem: longText });

function questionVersion(episode: Episode, questionId: number): string | undefined {
  const ref = episode.questionBankRef;
  if (ref && ref.storage !== 'local' && !episode.questions.length) {
    return sha256(JSON.stringify([ref.remotePath, ref.updatedAt, questionId]));
  }
  const question = episode.questions.find(q => q.id === questionId);
  return question && sha256(JSON.stringify([question.stem, question.options, question.correct]));
}

function saveWrongQuestion(owner: StudyData, input: Omit<WrongQuestionItem, 'id' | 'createdAt'>) {
  const old = owner.wrongbook.find(i => i.courseId === input.courseId && i.episodeId === input.episodeId && i.stem === input.stem);
  const value: WrongQuestionItem = {
    ...old, ...input, id: old?.id ?? randomUUID(), createdAt: old?.createdAt ?? new Date().toISOString(),
  };
  owner.wrongbook = [value, ...owner.wrongbook.filter(entry => entry !== old)];
  return value;
}

// Visitors may preview the same examples as the login modal's demo account, never its private edits.
export function studyView(req: Request, db: Database): StudyData {
  return req.get('authorization') === undefined ? sampleStudy(db.catalog) : account(req, db);
}

export function studyRoutes(store: JsonStore, cloudConfig?: RuntimeCloudConfig) {
  const router = Router();
  router.get('/history', (req, res) => {
    const courseId = queryText(req.query.courseId);
    const limit = Number(req.query.limit);
    const { history } = studyView(req, store.data);
    const rows = courseId ? history.filter(item => item.courseId === courseId) : history;
    res.json({ items: Number.isInteger(limit) && limit > 0 ? rows.slice(0, limit) : rows });
  });
  router.post('/history', async (req, res) => {
    const data = watch.parse(req.body);
    const item = await store.updateActivity('accounts', db => {
      const owner = account(req, db);
      const { course, episode, source } = findEpisode(db, data.courseId, data.episodeId);
      const previous = owner.history.find(i => i.courseId === course.id && i.episodeId === episode.id);
      const effectiveDuration = data.durationSec > 0 ? data.durationSec : (episode.durationSec || previous?.durationSec || 0);
      const value: WatchHistoryItem = {
        ...data, id: previous?.id ?? randomUUID(), courseTitle: course.title, episodeCode: episode.code,
        episodeTitle: episode.title, subject: episode.subject, subjectLabel: episode.subjectLabel,
        providerLabel: providerInfo[source.provider].label,
        durationSec: effectiveDuration,
        currentSec: effectiveDuration > 0 ? Math.min(data.currentSec, effectiveDuration) : data.currentSec,
        handoutSaved: data.handoutSaved ?? previous?.handoutSaved ?? false, watchedAt: new Date().toISOString(),
      };
      owner.history = [value, ...owner.history.filter(i => i !== previous)];
      return value;
    });
    res.json({ item });
  });
  router.delete('/history', async (req, res) => {
    await store.updateActivity('accounts', db => { account(req, db).history = []; });
    res.json({ ok: true });
  });
  router.get('/answers', (req, res) => {
    const owner = account(req, store.data);
    const { courseId, episodeId } = reference.parse(req.query);
    const { episode } = findEpisode(store.data, courseId, episodeId);
    const items = (owner.answers ?? []).filter(item => item.courseId === courseId && item.episodeId === episodeId &&
      item.questionVersion === questionVersion(episode, item.questionId))
      .map(({ questionVersion: _version, ...item }) => item);
    res.json({ items });
  });
  router.put('/answers', async (req, res) => {
    account(req, store.data);
    const { courseId, episodeId, questionId, answer, stem } = answerInput.parse(req.body);
    const { episode, course } = findEpisode(store.data, courseId, episodeId);
    if (course.published === false) throw new ApiError(404, '课程已隐藏');
    const version = questionVersion(episode, questionId);
    const ref = episode.questionBankRef;
    const questions = !episode.questions.length && ref && ref.storage !== 'local'
      ? (await loadQuestionBankFromCloud(ref, cloudConfig)).questions : episode.questions;
    const question = questions.find(q => q.id === questionId);
    if (!question || !version) throw new ApiError(404, '题目不存在');
    if (question.stem.trim() !== stem) throw new ApiError(409, '题目已更新，请重新加载');
    if (question.options?.length && !question.options.some(option => option.key === answer)) {
      throw new ApiError(400, '请选择本题的有效选项');
    }
    const incorrect = Boolean(question.options?.length && question.correct && question.correct !== answer);
    const item = await store.updateActivity('accounts', db => {
      const owner = account(req, db);
      const current = findEpisode(db, courseId, episodeId);
      if (current.course.published === false || questionVersion(current.episode, questionId) !== version) {
        throw new ApiError(409, '题目已更新，请重新加载');
      }
      const value: StudyAnswer = { courseId, episodeId, questionId, answer, updatedAt: new Date().toISOString() };
      const items = owner.answers ??= [];
      const idx = items.findIndex(a => a.courseId === courseId && a.episodeId === episodeId && a.questionId === questionId);
      const stored = { ...value, questionVersion: version };
      if (idx < 0) items.push(stored);
      else items[idx] = stored;
      if (incorrect) {
        saveWrongQuestion(owner, {
          courseId, episodeId, courseTitle: current.course.title, episodeCode: current.episode.code,
          subject: question.type, subjectLabel: current.episode.subjectLabel, module: question.module,
          source: question.source, videoTimeSec: question.startSec, stem: question.stem, options: question.options,
          wrongPick: answer, correct: question.correct!, analysis: question.analysis ?? '', mastered: false,
        });
      }
      return value;
    });
    res.json({ item, incorrect });
  });
  router.get('/wrongbook', (req, res) => {
    const { wrongbook } = studyView(req, store.data);
    if (req.query.view === 'count') {
      const count = wrongbook.reduce((total, item) => total + Number(!item.mastered), 0);
      res.json({ count });
      return;
    }
    const filter = queryText(req.query.subject);
    const q = queryText(req.query.q);
    const unmastered = queryText(req.query.onlyUnmastered) === 'true';
    const baseItems = wrongbook.filter(item =>
      (!filter || filter === 'all' || filter === item.subject || filter === item.subjectLabel)
      && matches(q, item.stem, item.note, item.module, item.courseTitle, item.source, item.analysis));
    const items = unmastered ? baseItems.filter(item => !item.mastered) : baseItems;
    const byModule: Record<string, number> = Object.create(null);
    for (const item of baseItems) byModule[item.module] = (byModule[item.module] ?? 0) + 1;
    res.json({ items, stats: { total: baseItems.length, mastered: baseItems.filter(i => i.mastered).length, byModule } });
  });
  router.post('/wrongbook', async (req, res) => {
    const input = wrong.parse(req.body);
    const item = await store.updateActivity('accounts', db => {
      const owner = account(req, db);
      findEpisode(db, input.courseId, input.episodeId);
      return saveWrongQuestion(owner, input);
    });
    res.json({ item });
  });
  router.patch('/wrongbook/:id', async (req, res) => {
    const patch = updates.parse(req.body);
    const item = await store.updateActivity('accounts', db => Object.assign(byId(account(req, db).wrongbook, req.params.id, '错题'), patch));
    res.json({ item });
  });
  for (const resource of ['history', 'notes', 'wrongbook'] as const) {
    router.delete(`/${resource}/:id`, async (req, res) => {
      await store.updateActivity('accounts', db => {
        const list = account(req, db)[resource];
        const index = list.findIndex(item => item.id === req.params.id);
        if (index >= 0) list.splice(index, 1);
      });
      res.json({ ok: true });
    });
  }
  return router;
}
