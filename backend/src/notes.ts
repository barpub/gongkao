import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { parseShareUrl } from './adapters/share.js';
import { applyAnalyticsEvent } from './analytics.js';
import { account } from './auth.js';
import { ApiError, byId, findEpisode, sha256, type Database } from './model.js';
import type { JsonStore } from './store.js';
import { studyView } from './study.js';
import type { Transfers } from './transfers.js';
import type { ExamNote } from './types.js';
import { longText, matches, provider, queryText, reference, seconds, subject, tag, text } from './validation.js';

const schema = 'kaogong-notes/v1';
const fields = z.object({ timestampSec: seconds, questionId: z.int().positive(), tag, content: longText });
const create = reference.extend(fields.shape);
const update = fields.partial().strict();
const filters = reference.partial();
const transfers = filters.extend({ provider });
const snapshot = z.object({ episodeCode: text, episodeTitle: longText, subject, shareUrl: z.string().min(1).max(2048) });
const imported = fields.extend({
  ...filters.shape, ...snapshot.partial().shape, id: text.optional(), updatedAt: z.iso.datetime({ offset: true }).optional(),
});
const episodeInfo = reference.extend({
  code: text.optional(), title: longText.optional(), subject: subject.optional(), shareUrl: snapshot.shape.shareUrl.optional(),
});
const bundle = filters.extend({
  schema: z.literal(schema), episode: episodeInfo.optional(), notes: z.array(imported).max(5000),
});

function createNote(db: Database, data: z.infer<typeof create>): ExamNote {
  const { episode, source } = findEpisode(db, data.courseId, data.episodeId);
  return {
    ...data, id: randomUUID(), episodeCode: episode.code, episodeTitle: episode.title, subject: episode.subject,
    shareUrl: source.shareUrl, updatedAt: new Date().toISOString(),
  };
}

function restoreNote(db: Database, input: z.infer<typeof bundle>, row: z.infer<typeof imported>): ExamNote {
  // Preserve per-row courseId/episodeId for multi-episode exports; only fall back to input/episode when missing.
  const courseId = row.courseId ?? input.courseId ?? input.episode?.courseId;
  const episodeId = row.episodeId ?? input.episodeId ?? input.episode?.episodeId;
  if (!courseId || !episodeId) throw new ApiError(400, '笔记缺少课程或选集标识');
  const data = { ...fields.parse(row), courseId, episodeId };
  const updatedAt = row.updatedAt ?? new Date().toISOString();
  const id = row.id && /^[\w-]+$/.test(row.id) ? row.id : sha256(JSON.stringify(data));
  const entry = db.catalog.find(item => item.course.id === courseId);
  const episode = entry?.course.episodes.find(item => item.id === episodeId);
  if (entry && episode) {
    return {
      ...data, id, updatedAt, episodeCode: episode.code, episodeTitle: episode.title,
      subject: episode.subject, shareUrl: entry.source.shareUrl,
    };
  }
  // A v1 backup may predate removal of the original video. Require a complete, valid snapshot.
  const saved = snapshot.safeParse({
    episodeCode: row.episodeCode ?? input.episode?.code, episodeTitle: row.episodeTitle ?? input.episode?.title,
    subject: row.subject ?? input.episode?.subject, shareUrl: row.shareUrl ?? input.episode?.shareUrl,
  });
  if (!saved.success) throw new ApiError(404, '笔记对应的课程或选集不存在');
  const { shareUrl } = parseShareUrl(saved.data.shareUrl);
  return { ...data, ...saved.data, shareUrl, id, updatedAt };
}

function formatTime(sec: number) {
  const minutes = Math.floor(sec / 60);
  const seconds = Math.floor(sec % 60);
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function selectNotes(notes: ExamNote[], filter: z.infer<typeof filters>) {
  return notes.filter(n => (!filter.courseId || n.courseId === filter.courseId) && (!filter.episodeId || n.episodeId === filter.episodeId));
}

function exportBundle(notes: ExamNote[], filter: z.infer<typeof filters>) {
  const selected = selectNotes(notes, filter);
  const first = selected[0];
  const episode = filter.episodeId && first ? {
    courseId: first.courseId, episodeId: first.episodeId, code: first.episodeCode, title: first.episodeTitle,
    subject: first.subject, shareUrl: first.shareUrl,
  } : undefined;
  return {
    schema, exportedAt: new Date().toISOString(), total: selected.length, episode,
    notes: selected.map(n => ({ ...n, timeLabel: formatTime(n.timestampSec) })),
  };
}

function markdown(data: ReturnType<typeof exportBundle>) {
  return [
    '# 我的考公笔记', '', `> ${schema} · 共 ${data.total} 条`, '',
    ...data.notes.flatMap(note => [
      `## ${note.episodeCode} ${note.episodeTitle}`,
      `**[${note.timeLabel}]** 第${note.questionId}题 · ${note.tag}`, '', note.content, '', `> ${note.shareUrl}`, '',
    ]),
  ].join('\n');
}

export function noteRoutes(store: JsonStore, transfer: Transfers) {
  const router = Router();
  router.get('/notes', (req, res) => {
    const selectedTag = queryText(req.query.tag);
    const q = queryText(req.query.q);
    const notes = studyView(req, store.data).notes;
    const filter = { courseId: queryText(req.query.courseId), episodeId: queryText(req.query.episodeId) };
    const items = selectNotes(notes, filter).filter(n =>
      (!selectedTag || selectedTag === 'all' || selectedTag === n.tag) && matches(q, n.content, n.episodeTitle, n.tag));
    res.json({ items });
  });
  router.post('/notes', async (req, res) => {
    const input = create.parse(req.body);
    const item = await store.updateActivity('accounts', db => {
      const owner = account(req, db);
      const note = createNote(db, input);
      owner.notes.unshift(note);
      return note;
    });
    res.json({ item });
  });
  router.patch('/notes/:id', async (req, res) => {
    const patch = update.parse(req.body);
    const item = await store.updateActivity('accounts', db => {
      const owner = account(req, db);
      const old = byId(owner.notes, req.params.id, '笔记');
      const note = { ...old, ...patch, updatedAt: new Date().toISOString() };
      owner.notes = [note, ...owner.notes.filter(n => n !== old)];
      return note;
    });
    res.json({ item });
  });
  router.get('/notes/export', (req, res) => {
    const format = z.enum(['json', 'md']).default('json').parse(req.query.format);
    const owner = account(req, store.data);
    const data = exportBundle(owner.notes, { courseId: queryText(req.query.courseId), episodeId: queryText(req.query.episodeId) });
    if (format === 'md') {
      res.attachment('kaogong_notes.md').type('text/markdown').send(markdown(data));
    } else {
      const payload = { ...data, owner: owner.user.nickname };
      res.attachment('kaogong_notes.kgnotes.json').type('application/json').send(JSON.stringify(payload, null, 2));
    }
  });
  router.post('/notes/import', async (req, res) => {
    const input = bundle.parse(req.body);
    const items = await store.updateActivity('accounts', db => {
      const owner = account(req, db);
      const ids = new Map(owner.notes.map(n => [n.id, n]));
      const restored: ExamNote[] = [];
      for (const raw of input.notes) {
        const note = restoreNote(db, input, raw);
        const previous = ids.get(note.id);
        if (previous && (previous.courseId !== note.courseId || previous.episodeId !== note.episodeId)) {
          note.id = sha256(JSON.stringify([note.id, note.courseId, note.episodeId]));
        }
        if (ids.has(note.id)) continue;
        ids.set(note.id, note);
        restored.push(note);
      }
      owner.notes = [...restored, ...owner.notes];
      return restored;
    });
    res.json({ importedCount: items.length, items });
  });
  router.post('/notes/transfer', async (req, res) => {
    const filter = transfers.parse(req.body);
    const payload = exportBundle(account(req, store.data).notes, filter);
    const fileName = 'kaogong_notes.kgnotes.json';
    const transferUrl = await transfer.notes(req, filter.provider, fileName, payload);
    await store.updateActivity('analytics', db => {
      applyAnalyticsEvent(db, {
        type: 'note_transfer',
        courseId: filter.courseId || 'all-notes',
        episodeId: filter.episodeId,
        provider: filter.provider,
      });
    });
    res.json({ ok: true, provider: filter.provider, transferUrl, fileName, noteCount: payload.total, payload });
  });
  return router;
}
