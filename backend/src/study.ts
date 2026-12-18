import { randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { providerInfo } from './adapters/share.js';
import { account } from './auth.js';
import { sampleStudy } from './content/seed.js';
import { byId, findEpisode, type Database, type StudyData } from './model.js';
import type { JsonStore } from './store.js';
import type { WatchHistoryItem, WrongQuestionItem } from './types.js';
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

// Visitors may preview the same examples as the login modal's demo account, never its private edits.
export function studyView(req: Request, db: Database): StudyData {
  return req.get('authorization') === undefined ? sampleStudy(db.catalog) : account(req, db);
}

export function studyRoutes(store: JsonStore) {
  const router = Router();
  router.get('/history', (req, res) => {
    res.json({ items: studyView(req, store.data).history });
  });
  router.post('/history', async (req, res) => {
    const data = watch.parse(req.body);
    const item = await store.update(db => {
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
    await store.update(db => { account(req, db).history = []; });
    res.json({ ok: true });
  });
  router.get('/wrongbook', (req, res) => {
    const { wrongbook } = studyView(req, store.data);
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
    const item = await store.update(db => {
      const owner = account(req, db);
      findEpisode(db, input.courseId, input.episodeId);
      const old = owner.wrongbook.find(i => i.courseId === input.courseId && i.episodeId === input.episodeId && i.stem === input.stem);
      const value: WrongQuestionItem = {
        ...old, ...input, id: old?.id ?? randomUUID(), createdAt: old?.createdAt ?? new Date().toISOString(),
      };
      owner.wrongbook = [value, ...owner.wrongbook.filter(entry => entry !== old)];
      return value;
    });
    res.json({ item });
  });
  router.patch('/wrongbook/:id', async (req, res) => {
    const patch = updates.parse(req.body);
    const item = await store.update(db => Object.assign(byId(account(req, db).wrongbook, req.params.id, '错题'), patch));
    res.json({ item });
  });
  for (const resource of ['history', 'notes', 'wrongbook'] as const) {
    router.delete(`/${resource}/:id`, async (req, res) => {
      await store.update(db => {
        const list = account(req, db)[resource];
        const index = list.findIndex(item => item.id === req.params.id);
        if (index >= 0) list.splice(index, 1);
      });
      res.json({ ok: true });
    });
  }
  return router;
}
