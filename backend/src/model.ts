import { createHash } from 'node:crypto';
import type {
  AnalyticsRecentEvent, BaiduM3u8Quality, CloudProvider, Course, ExamNote, ExamPaperCollection, FeedbackItem, HandoutLink, ParseTask, PlaybackMode, ShareSource, SiteAnnouncement, StudyAnswer, UserProfile, WatchHistoryItem, WrongQuestionItem,
} from './types.js';

export interface CloudConfigRecord {
  openlistBaseUrl?: string;
  openlistToken?: string;
  openlistRoot?: string;
  openlistPassword?: string;
  openlistUse302?: boolean;
  baiduCookie?: string;
  quarkCookie?: string;
  ucCookie?: string;
  aliyunCookie?: string;
  aliyunAccessToken?: string;
  pan123Cookie?: string;
  pan123AccessToken?: string;
  activeProvider?: CloudProvider;
  enabledProviders?: CloudProvider[];
  baiduM3u8Quality?: BaiduM3u8Quality;
  baiduPublicList?: boolean;
  defaultPlaybackMode?: PlaybackMode;
  streamOrigin?: string;
  lastAuthError?: string;
  updatedAt?: string;
}

export interface AnalyticsStore {
  totals: {
    videoClicks: number;
    shareRedirects: number;
    handoutTransfers: number;
    noteTransfers: number;
    totalVisitors?: number;
    trafficBytes?: number;
  };
  visitorHashes?: string[];
  daily: Record<string, { videoClicks: number; handoutTransfers: number; noteTransfers: number }>;
  byProvider: Record<string, number>;
  byCourse: Record<string, { videoClicks: number; handoutTransfers: number }>;
  recent: AnalyticsRecentEvent[];
}

export interface RemoteFile {
  id: string;
  name: string;
  size: number;
  modifiedAt: string;
  durationSec?: number;
  simulated?: boolean;
  relativeFolder?: string;
  fullPath?: string;
}

export interface CatalogEntry {
  source: ShareSource;
  files: RemoteFile[];
  handouts: HandoutLink[];
  handoutCatalog?: RemoteFile[];
  course: Omit<Course, 'shareSource'>;
  task: ParseTask;
}

export interface StudyData {
  history: WatchHistoryItem[];
  notes: ExamNote[];
  wrongbook: WrongQuestionItem[];
}

export interface Account extends StudyData {
  user: UserProfile;
  answers?: (StudyAnswer & { questionVersion: string })[];
  passwordHash?: string;
  sessions: { hash: string; expiresAt: number }[];
}

export interface Database {
  schema: 'kaogong-store/v1';
  catalog: CatalogEntry[];
  papers?: ExamPaperCollection[];
  accounts: Account[];
  analytics?: AnalyticsStore;
  cloudConfig?: CloudConfigRecord;
  announcement?: SiteAnnouncement;
  feedbacks?: FeedbackItem[];
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function byId<T extends { id: string }>(items: T[], id: string, label: string): T {
  const item = items.find(i => i.id === id);
  if (!item) throw new ApiError(404, `找不到${label}`);
  return item;
}

export function byCourse(db: Database, courseId: string): CatalogEntry {
  const entry = db.catalog.find(item => item.course.id === courseId);
  if (!entry) throw new ApiError(404, '课程不存在');
  return entry;
}

export function bySource(db: Database, sourceId: string): CatalogEntry {
  const entry = db.catalog.find(item => item.source.id === sourceId);
  if (!entry) throw new ApiError(404, '分享源不存在');
  return entry;
}

export function findEpisode(db: Database, courseId: string, episodeId: string) {
  const entry = byCourse(db, courseId);
  const episode = byId(entry.course.episodes, episodeId, '课程选集');
  return { ...entry, episode };
}

export function publicCourse(entry: CatalogEntry): Course {
  // Never expose private cloud extractCode in public course catalog or SSE broadcasts.
  const { extractCode: _omit, ...safeSource } = entry.source;
  return { ...entry.course, shareSource: safeSource };
}

export function publicPaper(paper: ExamPaperCollection): ExamPaperCollection {
  const { extractCode: _omit, ...safe } = paper;
  return safe;
}

export function purgePapersByShareUrl(db: Database, shareUrl: string): number {
  if (!db.papers || db.papers.length === 0) return 0;
  const before = db.papers.length;
  db.papers = db.papers.filter(p => p.shareUrl !== shareUrl);
  return before - db.papers.length;
}

export function purgeCourses(db: Database, removedCourseIds: Set<string>): { removedCourses: number; removedEpisodes: number } {
  if (removedCourseIds.size === 0) return { removedCourses: 0, removedEpisodes: 0 };
  let removedCourses = 0;
  let removedEpisodes = 0;
  db.catalog = db.catalog.filter(item => {
    if (removedCourseIds.has(item.course.id)) {
      removedCourses += 1;
      removedEpisodes += item.course.episodes.length;
      return false;
    }
    return true;
  });
  for (const acc of db.accounts) {
    acc.history = acc.history.filter(item => !removedCourseIds.has(item.courseId));
  }
  if (db.analytics?.byCourse) {
    for (const cid of removedCourseIds) {
      delete db.analytics.byCourse[cid];
    }
  }
  return { removedCourses, removedEpisodes };
}
