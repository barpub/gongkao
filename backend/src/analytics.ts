import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { ApiError, type AnalyticsStore, type Database } from './model.js';
import type { JsonStore } from './store.js';
import type { AnalyticsDailyPoint, AnalyticsRecentEvent, AnalyticsSummary } from './types.js';
import { analyticsEvent } from './validation.js';

const MAX_RECENT = 80;
const MAX_DAYS = 60;
const EVENT_WINDOW_MS = 60_000;
const MAX_EVENTS_PER_MIN = 90;

function todayKey(d = new Date()): string {
  const offset = new Date(d.getTime() + 8 * 3600_000);
  return offset.toISOString().slice(0, 10);
}

function emptyStore(): AnalyticsStore {
  return {
    totals: { videoClicks: 0, shareRedirects: 0, handoutTransfers: 0, noteTransfers: 0 },
    daily: {},
    byProvider: {},
    byCourse: {},
    recent: [],
  };
}

export function applyAnalyticsEvent(
  db: Database,
  input: {
    type: AnalyticsRecentEvent['type'];
    courseId: string;
    episodeId?: string;
    provider?: string;
  },
) {
  const store = (db.analytics ??= emptyStore());
  const entry = db.catalog.find(item => item.course.id === input.courseId);
  const episode = entry && input.episodeId
    ? entry.course.episodes.find(ep => ep.id === input.episodeId)
    : undefined;
  const now = new Date();
  const day = todayKey(now);
  const daily = (store.daily[day] ??= { videoClicks: 0, handoutTransfers: 0, noteTransfers: 0 });
  const courseStat = (store.byCourse[input.courseId] ??= { videoClicks: 0, handoutTransfers: 0 });

  if (input.type === 'video_play' || input.type === 'share_open') {
    store.totals.videoClicks += 1;
    if (input.type === 'share_open') store.totals.shareRedirects += 1;
    daily.videoClicks += 1;
    courseStat.videoClicks += 1;
    if (entry) entry.course.views = (entry.course.views || 0) + 1;
  } else if (input.type === 'handout_transfer') {
    store.totals.handoutTransfers += 1;
    daily.handoutTransfers += 1;
    courseStat.handoutTransfers += 1;
    const prov = input.provider || entry?.source.provider || 'baidu';
    store.byProvider[prov] = (store.byProvider[prov] ?? 0) + 1;
  } else if (input.type === 'note_transfer') {
    store.totals.noteTransfers += 1;
    daily.noteTransfers += 1;
    const prov = input.provider || 'local';
    store.byProvider[prov] = (store.byProvider[prov] ?? 0) + 1;
  }

  store.recent.unshift({
    id: randomUUID(),
    type: input.type,
    courseId: input.courseId,
    courseTitle: entry?.course.title || input.courseId,
    episodeId: episode?.id ?? input.episodeId,
    episodeCode: episode?.code,
    episodeTitle: episode?.title,
    provider: input.provider || entry?.source.provider,
    createdAt: now.toISOString(),
  });
  if (store.recent.length > MAX_RECENT) store.recent.length = MAX_RECENT;

  const days = Object.keys(store.daily).sort();
  if (days.length > MAX_DAYS) {
    for (const stale of days.slice(0, days.length - MAX_DAYS)) {
      delete store.daily[stale];
    }
  }
}

export function buildAnalyticsSummary(db: Database, onlineClients: number): AnalyticsSummary {
  const analytics = db.analytics ?? emptyStore();
  const now = Date.now();
  const daily: AnalyticsDailyPoint[] = [];
  for (let i = 13; i >= 0; i--) {
    const key = todayKey(new Date(now - i * 86400_000));
    const bucket = analytics.daily[key];
    daily.push({
      date: key,
      videoClicks: bucket?.videoClicks ?? 0,
      handoutTransfers: bucket?.handoutTransfers ?? 0,
      noteTransfers: bucket?.noteTransfers ?? 0,
    });
  }

  const courseMap = new Map(db.catalog.map(c => [c.course.id, c.course]));
  const topCourses = Object.entries(analytics.byCourse)
    .filter(([courseId]) => courseMap.has(courseId))
    .map(([courseId, stat]) => {
      const course = courseMap.get(courseId)!;
      return {
        courseId,
        courseTitle: course.title,
        examCategory: course.examCategory || '国考',
        videoClicks: stat.videoClicks,
        handoutTransfers: stat.handoutTransfers,
        conversionRate: stat.videoClicks > 0 ? Math.round((stat.handoutTransfers / stat.videoClicks) * 1000) / 10 : 0,
      };
    })
    .sort((a, b) => (b.videoClicks + b.handoutTransfers * 2) - (a.videoClicks + a.handoutTransfers * 2))
    .slice(0, 12);

  const publishedCourses = db.catalog.filter(c => c.course.published !== false).length;
  const totalEpisodes = db.catalog.reduce((sum, c) => sum + c.course.episodes.length, 0);
  const { videoClicks, shareRedirects, handoutTransfers, noteTransfers } = analytics.totals;
  const conversionRate = videoClicks > 0 ? Math.round((handoutTransfers / videoClicks) * 1000) / 10 : 0;

  return {
    totals: {
      videoClicks,
      shareRedirects,
      handoutTransfers,
      noteTransfers,
      conversionRate,
      onlineClients,
      publishedCourses,
      totalCourses: db.catalog.length,
      totalEpisodes,
    },
    daily,
    byProvider: { ...analytics.byProvider },
    topCourses,
    recentEvents: analytics.recent.slice(0, 30),
  };
}

export function analyticsRoutes(store: JsonStore) {
  const router = Router();
  const hitsByIp = new Map<string, number[]>();

  // Public lightweight telemetry endpoint: no user login required so anonymous learners' views & transfers are counted.
  router.post('/analytics/event', async (req, res) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const recent = (hitsByIp.get(ip) ?? []).filter(ts => now - ts < EVENT_WINDOW_MS);
    if (recent.length >= MAX_EVENTS_PER_MIN) {
      throw new ApiError(429, '上报频率过高');
    }
    recent.push(now);
    hitsByIp.set(ip, recent);

    const payload = analyticsEvent.parse(req.body);
    await store.update(db => {
      applyAnalyticsEvent(db, payload);
    });
    res.json({ ok: true });
  });

  return router;
}
