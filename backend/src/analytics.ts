import { randomUUID } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import { ApiError, sha256, type AnalyticsStore, type Database } from './model.js';
import type { SseHub } from './sse.js';
import type { JsonStore } from './store.js';
import type {
  AnalyticsDailyPoint,
  AnalyticsRecentEvent,
  AnalyticsSummary,
  ClientDownload,
  PublicSiteStats,
  SiteAnnouncement,
} from './types.js';
import { analyticsEvent, siteVisitInput } from './validation.js';

const MAX_RECENT = 80;
const MAX_DAYS = 60;
const MAX_VISITOR_HASHES = 10_000;
const EVENT_WINDOW_MS = 60_000;
const MAX_EVENTS_PER_MIN = 90;
const TRAFFIC_FLUSH_MS = 30_000;
const TRAFFIC_FLUSH_THRESHOLD_BYTES = 5 * 1024 * 1024;

export function defaultAnnouncement(): SiteAnnouncement {
  return {
    enabled: true,
    title: '站点公告',
    content:
      '欢迎来到公考智学站！本站课程视频与配套讲义均由网盘实时同步，听课前建议先一键转存本课讲义，转存返利将全部用于站点服务器与带宽维护，祝早日上岸！',
    showMetrics: true,
  };
}

export function getSiteAnnouncement(db: Database): SiteAnnouncement {
  const base = defaultAnnouncement();
  const saved = db.announcement;
  if (!saved) return base;
  return {
    enabled: saved.enabled ?? base.enabled,
    title: saved.title?.trim() || base.title,
    content: saved.content ?? base.content,
    showMetrics: saved.showMetrics ?? base.showMetrics,
    updatedAt: saved.updatedAt,
  };
}

function todayKey(d = new Date()): string {
  const offset = new Date(d.getTime() + 8 * 3600_000);
  return offset.toISOString().slice(0, 10);
}

function emptyStore(): AnalyticsStore {
  return {
    totals: { videoClicks: 0, shareRedirects: 0, handoutTransfers: 0, noteTransfers: 0, totalVisitors: 0, trafficBytes: 0 },
    visitorHashes: [],
    daily: {},
    byProvider: {},
    byCourse: {},
    recent: [],
  };
}

export class TrafficTracker {
  private pendingBytes = 0;
  private flushing?: Promise<void>;
  private readonly timer: NodeJS.Timeout;

  constructor(private readonly store: JsonStore) {
    this.timer = setInterval(() => {
      void this.flush();
    }, TRAFFIC_FLUSH_MS);
    this.timer.unref();
  }

  addBytes(bytes: number) {
    if (!Number.isFinite(bytes) || bytes <= 0) return;
    this.pendingBytes += Math.floor(bytes);
    if (this.pendingBytes >= TRAFFIC_FLUSH_THRESHOLD_BYTES && !this.flushing) {
      void this.flush();
    }
  }

  totalBytes(): number {
    return (this.store.data.analytics?.totals.trafficBytes ?? 0) + this.pendingBytes;
  }

  middleware(): RequestHandler {
    return (_req, res, next) => {
      let bytes = 0;
      const origWrite = res.write.bind(res);
      const origEnd = res.end.bind(res);

      const measure = (chunk: unknown, encoding?: BufferEncoding): number => {
        if (chunk === null || chunk === undefined) return 0;
        if (Buffer.isBuffer(chunk)) return chunk.length;
        if (chunk instanceof Uint8Array) return chunk.byteLength;
        if (typeof chunk === 'string') return Buffer.byteLength(chunk, encoding || 'utf8');
        return 0;
      };

      res.write = ((chunk: unknown, encodingOrCb?: BufferEncoding | ((error?: Error | null) => void), cb?: (error?: Error | null) => void) => {
        const enc = typeof encodingOrCb === 'string' ? encodingOrCb : undefined;
        bytes += measure(chunk, enc);
        return (origWrite as (...args: unknown[]) => boolean)(chunk, encodingOrCb, cb);
      }) as typeof res.write;

      res.end = ((chunk?: unknown, encodingOrCb?: BufferEncoding | (() => void), cb?: () => void) => {
        const enc = typeof encodingOrCb === 'string' ? encodingOrCb : undefined;
        if (typeof chunk !== 'function') {
          bytes += measure(chunk, enc);
        }
        return (origEnd as (...args: unknown[]) => typeof res)(chunk, encodingOrCb, cb);
      }) as typeof res.end;

      let committed = false;
      const commit = () => {
        if (committed) return;
        committed = true;
        if (bytes > 0) this.addBytes(bytes);
      };
      res.once('finish', commit);
      res.once('close', commit);
      next();
    };
  }

  async flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    if (this.pendingBytes <= 0) return;
    const delta = this.pendingBytes;
    this.flushing = this.store.updateActivity('analytics', db => {
      const store = (db.analytics ??= emptyStore());
      store.totals.trafficBytes = (store.totals.trafficBytes ?? 0) + delta;
    }).then(() => { this.pendingBytes -= delta; }, () => {
      // Keep the delta in the next flush when the disk write fails.
    }).finally(() => { this.flushing = undefined; });
    return this.flushing;
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    await this.flushing;
    await this.flush();
  }
}

export function recordSiteVisit(db: Database, visitorKey: string): boolean {
  const store = (db.analytics ??= emptyStore());
  const hash = sha256(visitorKey).slice(0, 16);
  const hashes = (store.visitorHashes ??= []);
  if (hashes.includes(hash)) return false;
  hashes.push(hash);
  if (hashes.length > MAX_VISITOR_HASHES) {
    hashes.splice(0, hashes.length - MAX_VISITOR_HASHES);
  }
  store.totals.totalVisitors = (store.totals.totalVisitors ?? 0) + 1;
  return true;
}

export function buildPublicSiteStats(
  db: Database,
  onlineUsers: number,
  totalTrafficBytes: number,
): PublicSiteStats {
  const analytics = db.analytics ?? emptyStore();
  const { handoutTransfers, noteTransfers } = analytics.totals;
  const totalVisitors = Math.max(analytics.totals.totalVisitors ?? 0, onlineUsers);
  return {
    totalVisitors,
    onlineUsers,
    totalTransfers: handoutTransfers + noteTransfers,
    totalTrafficBytes: Math.max(0, Math.floor(totalTrafficBytes)),
    updatedAt: new Date().toISOString(),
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
  const index = db.catalog.findIndex(item => item.course.id === input.courseId);
  const entry = db.catalog[index];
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
    if (entry) {
      const course = { ...entry.course, views: (entry.course.views || 0) + 1 };
      db.catalog = db.catalog.with(index, { ...entry, course });
    }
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

export function buildAnalyticsSummary(
  db: Database,
  onlineClients: number,
  totalTrafficBytes = 0,
): AnalyticsSummary {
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
  const totalVisitors = Math.max(analytics.totals.totalVisitors ?? 0, onlineClients);
  const liveTraffic = Math.max(analytics.totals.trafficBytes ?? 0, totalTrafficBytes);
  const conversionRate = videoClicks > 0 ? Math.round((handoutTransfers / videoClicks) * 1000) / 10 : 0;

  return {
    totals: {
      videoClicks,
      shareRedirects,
      handoutTransfers,
      noteTransfers,
      totalVisitors,
      totalTrafficBytes: Math.max(0, Math.floor(liveTraffic)),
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

export function analyticsRoutes(store: JsonStore, hub?: SseHub, traffic?: TrafficTracker, downloads?: () => Promise<ClientDownload[]>) {
  const router = Router();
  const hitsByIp = new Map<string, number[]>();

  const checkIpRate = (ip: string) => {
    const now = Date.now();
    const recent = (hitsByIp.get(ip) ?? []).filter(ts => now - ts < EVENT_WINDOW_MS);
    if (recent.length >= MAX_EVENTS_PER_MIN) {
      throw new ApiError(429, '上报频率过高');
    }
    recent.push(now);
    hitsByIp.set(ip, recent);
  };

  // Public site announcement & live stats (historical visitors, live online, transfers, traffic)
  router.get('/site/overview', async (_req, res) => {
    const announcement = getSiteAnnouncement(store.data);
    const stats = buildPublicSiteStats(store.data, hub?.size ?? 0, traffic?.totalBytes() ?? 0);
    res.json({ announcement, stats, downloads: await downloads?.() });
  });

  // Public visitor beacon (deduplicated per visitorId / anonymized IP+UA)
  router.post('/site/visit', async (req, res) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    checkIpRate(ip);
    const parsed = siteVisitInput.parse(req.body ?? {});
    const ua = String(req.get('user-agent') || '').slice(0, 120);
    const visitorKey = parsed.visitorId ? `vid:${parsed.visitorId}` : `ipua:${ip}|${ua}`;
    if (!store.data.analytics?.visitorHashes?.includes(sha256(visitorKey).slice(0, 16))) {
      await store.updateActivity('analytics', db => recordSiteVisit(db, visitorKey));
    }
    const stats = buildPublicSiteStats(store.data, hub?.size ?? 0, traffic?.totalBytes() ?? 0);
    res.json({ ok: true, stats });
  });

  // Public lightweight telemetry endpoint: no user login required so anonymous learners' views & transfers are counted.
  router.post('/analytics/event', async (req, res) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    checkIpRate(ip);
    const payload = analyticsEvent.parse(req.body);
    await store.updateActivity('analytics', db => {
      applyAnalyticsEvent(db, payload);
    });
    res.json({ ok: true });
  });

  return router;
}
