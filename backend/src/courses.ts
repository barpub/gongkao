import { Router } from 'express';
import type { Adapters } from './adapters/index.js';
import { parseShareUrl } from './adapters/share.js';
import { buildAnalyticsSummary, getSiteAnnouncement, type TrafficTracker } from './analytics.js';
import { account } from './auth.js';
import { pollBaiduQrLogin, startBaiduQrLogin } from './baidu-qr.js';
import { pollQuarkQrLogin, startQuarkQrLogin } from './quark-qr.js';
import { handoutMeta } from './catalog.js';
import type { RuntimeCloudConfig } from './cloud-config.js';
import { serveCourseCover, serveEpisodeCover } from './cover.js';
import { type DeepLinkResolver, folderOfFilePath } from './deep-link.js';
import type { EmbeddedOpenlist } from './embedded-openlist.js';
import { autoCalibrateEpisodeFromHandout, WholeSiteCalibrator, type AutoCalibrateResult } from './handout-calibrator.js';
import { locateNearbyHandouts, queryHandoutLibrary, queryPaperFiles } from './library.js';
import { ApiError, byCourse, bySource, findEpisode, publicCourse, publicPaper, purgeCourses, purgePapersByShareUrl, sha256, type CatalogEntry, type Database } from './model.js';
import { loadQuestionBankFromCloud } from './question-bank-cloud.js';
import { SmartShareImporter } from './smart-import.js';
import type { SseHub } from './sse.js';
import type { JsonStore } from './store.js';
import type { StreamProxy } from './stream.js';
import type { CloudProvider, CourseCard, Episode, FeedbackCategory, FeedbackItem, ShareLinkGroup } from './types.js';
import {
  calibration,
  cloudConfigPatch,
  courseControl,
  editSource,
  matches,
  newSource,
  paperControl,
  provider as providerSchema,
  queryText,
  shareGroupCheck,
  shareGroupDelete,
  shareGroupReplace,
  siteAnnouncementPatch,
  smartImportInput,
} from './validation.js';
import type { ShareLinkWatcher } from './watcher.js';
import { z } from 'zod';

const mountBaiduSchema = z.strictObject({
  mountPath: z.string().trim().min(1).max(256),
  refreshToken: z.string().trim().min(10).max(2048),
  rootFolderPath: z.string().trim().max(512).optional(),
  downloadApi: z.enum(['official', 'crack', 'crack_video']).optional(),
  remark: z.string().trim().max(200).optional(),
});

const mountProviderSchema = z.strictObject({
  provider: providerSchema,
  mountPath: z.string().trim().min(1).max(256),
  cookie: z.string().trim().max(16_000).optional(),
  refreshToken: z.string().trim().max(2048).optional(),
  username: z.string().trim().max(128).optional(),
  password: z.string().trim().max(256).optional(),
  shareKey: z.string().trim().max(256).optional(),
  sharePassword: z.string().trim().max(64).optional(),
  rootFolder: z.string().trim().max(512).optional(),
  downloadApi: z.enum(['official', 'crack', 'crack_video']).optional(),
  remark: z.string().trim().max(200).optional(),
  setActive: z.boolean().optional(),
});

function buildShareGroups(db: Database, watcher: ShareLinkWatcher): ShareLinkGroup[] {
  const map = new Map<string, ShareLinkGroup>();
  for (const entry of db.catalog) {
    const src = watcher.isSyncing(entry.source.id)
      ? { ...entry.source, syncStatus: 'syncing' as const }
      : entry.source;
    const key = `${src.provider}|${src.shareUrl}`;
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        provider: src.provider,
        shareUrl: src.shareUrl,
        extractCode: src.extractCode,
        liveMode: src.liveMode,
        courseCount: 0,
        episodeCount: 0,
        publishedCount: 0,
        errorCount: 0,
        lastSyncedAt: src.lastSyncedAt,
        sampleTitles: [],
        courseIds: [],
        sourceIds: [],
        errorMessage: src.errorMessage,
      };
      map.set(key, group);
    }
    group.courseCount += 1;
    group.episodeCount += entry.course.episodes.length;
    if (entry.course.published !== false) group.publishedCount += 1;
    if (src.syncStatus === 'error') {
      group.errorCount += 1;
      if (!group.errorMessage && src.errorMessage) group.errorMessage = src.errorMessage;
    }
    if (src.lastSyncedAt > group.lastSyncedAt) group.lastSyncedAt = src.lastSyncedAt;
    if (group.sampleTitles.length < 3) group.sampleTitles.push(entry.course.title);
    group.courseIds.push(entry.course.id);
    group.sourceIds.push(src.id);
  }

  return [...map.values()].sort((a, b) => {
    if (a.liveMode !== b.liveMode) return a.liveMode === 'live_share' ? -1 : 1;
    if (b.errorCount !== a.errorCount) return b.errorCount - a.errorCount;
    return b.courseCount - a.courseCount;
  });
}

// Catalog mutations publish a new episode array. Account updates and views share it.
const episodeIndexes = new WeakMap<Episode[], { titles: string[]; questionCount: number }>();

function episodeIndex(episodes: Episode[]) {
  const cached = episodeIndexes.get(episodes);
  if (cached) return cached;
  const index = {
    titles: episodes.map(ep => ep.title.toLowerCase()),
    questionCount: episodes.reduce((total, ep) => total + (ep.questionBankRef?.questionCount || ep.questions.length), 0),
  };
  episodeIndexes.set(episodes, index);
  return index;
}

function courseCard({ course, source }: CatalogEntry): CourseCard {
  const { id, title, examCategory, subject, subjectLabel, module, isSeries, teacher, views, updatedAt, coverGradient, episodes } = course;
  const first = episodes[0];
  return {
    id, title, examCategory, subject, subjectLabel, module, isSeries, teacher, views, updatedAt, coverGradient,
    episodeCount: episodes.length,
    questionCount: episodeIndex(episodes).questionCount,
    firstEpisode: first && { id: first.id, durationSec: first.durationSec, handoutFileName: first.handoutFileName },
    shareSource: { provider: source.provider, shareUrl: source.shareUrl, folderPath: source.folderPath },
  };
}

function collectionName({ course }: CatalogEntry) {
  if (course.id.startsWith('bd-360-')) return '360全程';
  return course.title.match(/^【([^·】]+)·/)?.[1];
}

function homeCards(entries: CatalogEntry[], query: Record<string, unknown>) {
  const collection = queryText(query.collection);
  const year = queryText(query.year);
  const counts = new Map<string, number>();
  const filtered = entries.filter(entry => {
    const name = collectionName(entry);
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    if (collection && collection !== 'all' && collection !== name) return false;
    return !year || year === 'all' || entry.course.title.includes(year) || entry.source.folderPath?.includes(year);
  });
  const collections = Array.from(counts, ([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
  // Popularity or publishing changes can move a course across the page boundary.
  // Replace the visible prefix in that case to avoid duplicates and omissions.
  const order = sha256(JSON.stringify(filtered.map(entry => entry.course.id))).slice(0, 16);
  const offset = Math.min(filtered.length, Math.max(0, Math.trunc(Number(query.offset)) || 0));
  const limit = query.limit === 'all' ? filtered.length : Math.max(1, Math.trunc(Number(query.limit)) || 24);
  const start = query.order === order ? offset : 0;
  return { items: filtered.slice(start, offset + limit).map(courseCard), total: filtered.length, collections, order, start };
}

function publicEpisode(source: CatalogEntry['source'], episode: Episode): Episode {
  if (!episode.handoutFiles?.length || source.liveMode !== 'live_share' ||
      (source.provider !== 'baidu' && source.provider !== 'quark')) return episode;
  const prefix = '/api/transfers/open-folder?sourceId=' + encodeURIComponent(source.id) + '&dir=';
  return {
    ...episode,
    handoutFiles: episode.handoutFiles.map(file => file.folderPath
      ? { ...file, transferUrl: prefix + encodeURIComponent(file.folderPath) }
      : file),
  };
}

export function courseRoutes(
  store: JsonStore,
  watcher: ShareLinkWatcher,
  hub: SseHub,
  env: NodeJS.ProcessEnv,
  cloudConfig?: RuntimeCloudConfig,
  adapters?: Adapters,
  stream?: StreamProxy,
  embeddedOpenlist?: EmbeddedOpenlist,
  providedSmartImporter?: SmartShareImporter,
  deepLinks?: DeepLinkResolver,
  traffic?: TrafficTracker,
) {
  const router = Router();
  router.get('/courses', (req, res) => {
    const exam = queryText(req.query.exam);
    const subject = queryText(req.query.subject);
    const module = queryText(req.query.module);
    const q = queryText(req.query.q).toLowerCase();
    const series = queryText(req.query.seriesOnly) === 'true';
    const compact = queryText(req.query.compact) === 'true';
    const sort = queryText(req.query.sort);
    const matched = store.data.catalog.filter(entry => {
      const course = entry.course;
      if (course.published === false) return false;
      if (exam && exam !== 'all' && exam !== course.examCategory) return false;
      if (subject && !['all', '全部科目', course.subjectLabel, course.subject].includes(subject)) return false;
      if (module && !['all', '全部模块', course.module].includes(module)) return false;
      if (series && !course.isSeries) return false;
      return matches(q, course.title, course.module, course.teacher, course.examCategory, course.subjectLabel)
        || episodeIndex(course.episodes).titles.some(title => title.includes(q));
    });
    matched.sort(({ course: a }, { course: b }) => {
      const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
      if (pinDiff !== 0) return pinDiff;
      if (sort === 'latest') return b.updatedAt.localeCompare(a.updatedAt);
      if (sort === 'questions') return episodeIndex(b.episodes).questionCount - episodeIndex(a.episodes).questionCount;
      return b.views - a.views;
    });
    if (req.query.view === 'home') {
      res.json(homeCards(matched, req.query));
      return;
    }
    if (req.query.view === 'cards') {
      const page = Math.max(1, Math.trunc(Number(req.query.page)) || 1);
      const pageSize = req.query.pageSize === undefined ? matched.length : Math.min(100, Math.max(1, Math.trunc(Number(req.query.pageSize)) || 24));
      const start = (page - 1) * pageSize;
      res.json({ items: matched.slice(start, start + pageSize).map(courseCard), total: matched.length });
      return;
    }
    const items = matched.map(entry => {
      const course = publicCourse(entry);
      const episodeCount = course.episodes.length;
      const { questionCount } = episodeIndex(course.episodes);
      if (compact) {
        const ep0 = course.episodes[0];
        return {
          ...course,
          episodeCount,
          questionCount,
          episodes: ep0
            ? [{
                id: ep0.id,
                code: ep0.code,
                title: ep0.title,
                subject: ep0.subject,
                subjectLabel: ep0.subjectLabel,
                durationSec: ep0.durationSec,
                remoteFileId: ep0.remoteFileId,
                remoteFileName: ep0.remoteFileName,
                parseStatus: ep0.parseStatus,
                parseProgress: ep0.parseProgress,
                handoutFileName: ep0.handoutFileName,
                handoutMeta: ep0.handoutMeta,
                handoutLinks: ep0.handoutLinks,
                questionBankRef: ep0.questionBankRef,
                questions: [],
              }]
            : [],
        };
      }
      return {
        ...course,
        episodeCount,
        questionCount,
        episodes: course.episodes.map(({ handoutFiles: _hf, ...ep }) => ep),
      };
    });
    res.json({ items, total: items.length });
  });
  router.get('/courses/:courseId', (req, res) => {
    const entry = byCourse(store.data, req.params.courseId);
    if (entry.course.published === false) {
      throw new ApiError(404, entry.source.errorMessage || '课程暂未上架或已隐藏');
    }
    const course = publicCourse(entry);
    if (req.query.view === 'player') {
      const wanted = queryText(req.query.episodeId);
      const resume = !wanted && req.get('authorization')
        ? account(req, store.data).history.find(item => item.courseId === course.id) : undefined;
      const selected = course.episodes.find(ep => ep.id === (wanted || resume?.episodeId)) ?? course.episodes[0];
      const episodes = course.episodes.map(ep => ({
        id: ep.id, code: ep.code, title: ep.title, durationSec: ep.durationSec, handoutFileName: ep.handoutFileName,
        questionCount: ep.questionBankRef?.questionCount || ep.questions.length,
      }));
      const canResume = resume && resume.episodeId === selected?.id &&
        (resume.durationSec <= 0 || resume.currentSec < resume.durationSec);
      const resumeSec = canResume ? resume.currentSec : 0;
      res.json({ course: { ...course, episodes }, episode: selected && publicEpisode(entry.source, selected), resumeSec });
      return;
    }
    course.episodes = course.episodes.map(ep => publicEpisode(entry.source, ep));
    res.json({ course });
  });
  router.get('/courses/:courseId/episodes/:episodeId', (req, res) => {
    const entry = findEpisode(store.data, req.params.courseId, req.params.episodeId);
    if (entry.course.published === false) throw new ApiError(404, '课程暂未上架或已隐藏');
    res.json({ episode: publicEpisode(entry.source, entry.episode) });
  });

  // 公开真题资料区接口（免登录可浏览、检索与直跳转存）
  router.get('/papers', (req, res) => {
    const exam = queryText(req.query.exam);
    const providerFilter = queryText(req.query.provider);
    const yearFilter = queryText(req.query.year);
    const q = queryText(req.query.q);
    const compact = queryText(req.query.compact) === 'true';
    const all = (store.data.papers ?? [])
      .filter(p => {
        if (p.published === false) return false;
        if (exam && exam !== 'all' && p.examCategory !== exam) return false;
        if (providerFilter && providerFilter !== 'all' && p.provider !== providerFilter) return false;
        if (yearFilter && yearFilter !== 'all' && p.year !== yearFilter) return false;
        return matches(q, p.title, p.institution, p.examCategory, p.subjectLabel, p.folderPath)
          || p.files.some(f => matches(q, f.name, f.folderPath));
      })
      .sort((a, b) => {
        const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
        if (pinDiff !== 0) return pinDiff;
        const yrDiff = b.year.localeCompare(a.year);
        if (yrDiff !== 0) return yrDiff;
        return b.fileCount - a.fileCount;
      });
    const totalFiles = all.reduce((sum, p) => sum + p.fileCount, 0);
    const items = all.map(p => {
      const safe = publicPaper(p);
      return compact ? { ...safe, files: safe.files.slice(0, 6) } : safe;
    });
    res.json({ items, total: items.length, totalFiles });
  });

  // 公开真题区：按考试类型 × 地区 × 年份检索真题卷 PDF（不显示视频）
  router.get('/papers/files', (req, res) => {
    const examType = queryText(req.query.examType);
    const region = queryText(req.query.region);
    const year = queryText(req.query.year);
    const q = queryText(req.query.q);
    const page = Number(req.query.page) || 1;
    const pageSize = Number(req.query.pageSize) || 40;
    const result = queryPaperFiles(store.library, { examType, region, year, q, page, pageSize });
    result.items = result.items.map(item =>
      (item.provider === 'baidu' || item.provider === 'quark') && item.folderPath
        ? {
            ...item,
            transferUrl: `/api/transfers/open-folder?paperId=${encodeURIComponent(item.collectionId)}&dir=${encodeURIComponent(item.folderPath)}`,
          }
        : item,
    );
    res.json(result);
  });

  // 公开讲义区：按机构/名师 × 视频分类 × 所属课程汇总全部讲义（防止找不到视频的讲义）
  router.get('/handouts/library', (req, res) => {
    const institution = queryText(req.query.institution);
    const examCategory = queryText(req.query.examCategory);
    const subject = queryText(req.query.subject);
    const courseId = queryText(req.query.courseId);
    const q = queryText(req.query.q);
    const page = Number(req.query.page) || 1;
    const pageSize = Number(req.query.pageSize) || 40;
    const result = queryHandoutLibrary(store.library, { institution, examCategory, subject, courseId, q, page, pageSize });
    const sourceByCourse = new Map(store.data.catalog.map(c => [c.course.id, c.source.id]));
    const paperIds = new Set((store.data.papers ?? []).map(p => p.id));
    result.items = result.items.map(item => {
      const dir = folderOfFilePath(item.fullPath);
      if ((item.provider !== 'baidu' && item.provider !== 'quark') || !dir || !item.courseId) return item;
      const srcId = sourceByCourse.get(item.courseId);
      if (srcId) {
        return {
          ...item,
          transferUrl: `/api/transfers/open-folder?sourceId=${encodeURIComponent(srcId)}&dir=${encodeURIComponent(dir)}`,
        };
      }
      if (paperIds.has(item.courseId)) {
        return {
          ...item,
          transferUrl: `/api/transfers/open-folder?paperId=${encodeURIComponent(item.courseId)}&dir=${encodeURIComponent(dir)}`,
        };
      }
      return item;
    });
    res.json(result);
  });

  router.get('/courses/:courseId/cover', async (req, res) => {
    await serveCourseCover(store.data, cloudConfig, req, res);
  });
  router.get('/courses/:courseId/episodes/:episodeId/cover', async (req, res) => {
    await serveEpisodeCover(store.data, cloudConfig, req, res);
  });

  // 按视频位置寻找讲义 + 视频所在目录转存直链
  router.get('/courses/:courseId/episodes/:episodeId/nearby-handouts', async (req, res) => {
    const q = queryText(req.query.q);
    const result = locateNearbyHandouts(store.data, req.params.courseId, req.params.episodeId, q);
    if (deepLinks) {
      const { source } = byCourse(store.data, req.params.courseId);
      if (source.liveMode === 'live_share' && (source.provider === 'baidu' || source.provider === 'quark')) {
        // Resolve only the directory the learner actually opens via the existing 302 endpoint.
        const prefix = '/api/transfers/open-folder?sourceId=' + encodeURIComponent(source.id) + '&dir=';
        if (result.videoDir) result.videoTransferUrl = prefix + encodeURIComponent(result.videoDir);
        if (source.folderPath) result.courseTransferUrl = prefix + encodeURIComponent(source.folderPath);
        for (const group of result.groups) {
          for (const item of group.items) {
            const dir = folderOfFilePath(item.fullPath);
            if (dir) item.transferUrl = prefix + encodeURIComponent(dir);
          }
        }
      }
    }
    res.json(result);
  });

  // 按需从 OpenList / 网盘云端读取已自动绑定的 .kgq.json 题库（零本地存储）
  router.get('/courses/:courseId/episodes/:episodeId/questions', async (req, res) => {
    const { episode, course } = findEpisode(store.data, req.params.courseId, req.params.episodeId);
    if (course.published === false) throw new ApiError(404, '课程已隐藏');
    if (!episode.questions.length && episode.questionBankRef && episode.questionBankRef.storage !== 'local') {
      const cloudDoc = await loadQuestionBankFromCloud(episode.questionBankRef, cloudConfig);
      res.json({
        ok: true,
        source: 'cloud',
        questionBankRef: episode.questionBankRef,
        questions: cloudDoc.questions,
        materials: cloudDoc.materials ?? [],
      });
      return;
    }
    res.json({
      ok: true,
      source: episode.questions.length > 0 ? 'inline' : 'none',
      questionBankRef: episode.questionBankRef,
      questions: episode.questions,
      materials: episode.materials ?? [],
    });
  });

  // 从 OpenList / 网盘直接读取配套 PDF/DOCX 讲义 -> 自动切分题目 -> 转为 kaogong-questions/v1 (.kgq.json) 上传回网盘 -> 自动绑定题库链接（不占本地存储）
  const inFlightCalibrations = new Map<string, Promise<AutoCalibrateResult>>();
  const runEpisodeAutoCalibrate = async (
    courseId: string,
    episodeId: string,
    options?: { force?: boolean; durationSec?: number },
  ): Promise<AutoCalibrateResult> => {
    if (!adapters) throw new ApiError(500, '网盘适配器未初始化');
    const force = Boolean(options?.force);
    const durationSec =
      typeof options?.durationSec === 'number' && Number.isFinite(options.durationSec)
        ? options.durationSec
        : undefined;

    const key = `${courseId}:${episodeId}`;
    let task = !force ? inFlightCalibrations.get(key) : undefined;
    if (!task) {
      task = (async () => {
        try {
          const entry = findEpisode(store.data, courseId, episodeId);
          const miniDb: Database = {
            schema: store.data.schema,
            catalog: [structuredClone(entry)],
            accounts: [],
            analytics: store.data.analytics,
            cloudConfig: store.data.cloudConfig,
            papers: [],
          };
          const result = await autoCalibrateEpisodeFromHandout(miniDb, courseId, episodeId, adapters, cloudConfig, {
            force,
            durationSec,
          });
          if (!result.alreadyCalibrated) {
            await store.update(db => {
              const target = findEpisode(db, courseId, episodeId);
              target.episode.questionBankRef = result.questionBankRef;
              target.episode.parseStatus = 'done';
              target.episode.parseProgress = 100;
              target.episode.handoutFileName = result.episode.handoutFileName;
              if (durationSec && durationSec > 30) {
                target.episode.durationSec = Math.floor(durationSec);
              }
              if (result.questionBankRef.storage !== 'local') {
                // 题目已上传至 OpenList / 网盘云端保存，不在本地 store.json 重复占用空间！
                target.episode.questions = [];
                delete target.episode.materials;
              } else {
                target.episode.questions = result.episode.questions;
                if (result.episode.materials?.length) {
                  target.episode.materials = result.episode.materials;
                }
              }
              target.course.updatedAt = new Date().toISOString();
            });
          }
          return result;
        } finally {
          if (inFlightCalibrations.get(key) === task) inFlightCalibrations.delete(key);
        }
      })();
      inFlightCalibrations.set(key, task);
    }
    return task;
  };

  // Fail-closed admin guard: require explicit ADMIN_PHONES unless ALLOW_OPEN_ADMIN=true in local dev.
  const admins = (env.ADMIN_PHONES || '').split(',').map(phone => phone.trim()).filter(Boolean);
  const allowOpenAdmin = env.ALLOW_OPEN_ADMIN === 'true';
  const assertAdmin = (req: import('express').Request, deniedMsg = '没有课程管理权限') => {
    if (allowOpenAdmin) return;
    if (!admins.length) {
      throw new ApiError(403, '管理后台未配置管理员白名单（请配置 ADMIN_PHONES 或显式开启 ALLOW_OPEN_ADMIN=true）');
    }
    const caller = account(req, store.data).user.phone;
    if (!admins.includes(caller)) throw new ApiError(403, deniedMsg);
  };

  router.post('/courses/:courseId/episodes/:episodeId/auto-calibrate', async (req, res) => {
    // 严格校验管理员权限：普通用户与游客禁止触发服务器下载讲义、重新识别与上传网盘题库
    assertAdmin(req, '仅管理员拥有重新识别并上传云端题库的权限');
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { force?: boolean; durationSec?: number };
    const result = await runEpisodeAutoCalibrate(req.params.courseId, req.params.episodeId, body);
    res.json({
      ok: true,
      episode: result.episode,
      questionBankRef: result.questionBankRef,
      parsedCount: result.parsedCount,
      materialCount: result.materialCount,
      sourceFileName: result.sourceFileName,
      fetchChannel: result.fetchChannel,
      uploadStorage: result.uploadStorage,
      remotePath: result.remotePath,
      parseMode: result.parseMode,
      alreadyCalibrated: Boolean(result.alreadyCalibrated),
    });
  });

  router.get('/papers/:paperId', (req, res) => {
    const paper = (store.data.papers ?? []).find(p => p.id === req.params.paperId);
    if (!paper || paper.published === false) throw new ApiError(404, '真题合集不存在或已下架');
    res.json({ paper: publicPaper(paper) });
  });

  // 公开纠错反馈入口（免登录，IP 限流防刷，供学员反馈错题/识别错漏/时间点偏差）
  const feedbackRateByIp = new Map<string, number[]>();
  const feedbackCategoryLabels: Record<FeedbackCategory, string> = {
    wrong_answer: '答案/解析有误',
    ocr_typo: '题干/选项识别错漏',
    wrong_timestamp: '题目时间点不准',
    missing_questions: '本集缺少题目/讲义错配',
    playback_other: '视频播放或其他问题',
  };
  const feedbackInputSchema = z.strictObject({
    courseId: z.string().trim().min(1).max(120),
    episodeId: z.string().trim().min(1).max(160),
    questionId: z.number().int().positive().max(999).optional(),
    videoTimeSec: z.number().min(0).max(86400).optional(),
    category: z.enum(['wrong_answer', 'ocr_typo', 'wrong_timestamp', 'missing_questions', 'playback_other']),
    detail: z.string().trim().max(500).optional().default(''),
    reporter: z.string().trim().max(40).optional(),
  });
  const feedbackPatchSchema = z.strictObject({
    status: z.enum(['pending', 'resolved']).optional(),
    adminNote: z.string().trim().max(300).optional(),
  });

  router.post('/feedback', async (req, res) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    const hits = (feedbackRateByIp.get(ip) ?? []).filter(ts => now - ts < 60_000);
    if (hits.length >= 15) {
      throw new ApiError(429, '提交反馈过于频繁，请 1 分钟后再试');
    }
    hits.push(now);
    feedbackRateByIp.set(ip, hits);

    const input = feedbackInputSchema.parse(req.body);
    const { course, episode } = findEpisode(store.data, input.courseId, input.episodeId);
    const categoryLabel = feedbackCategoryLabels[input.category];
    const detail = input.detail || `${categoryLabel}${input.questionId ? `（第 ${input.questionId} 题）` : ''}`;
    const item: FeedbackItem = {
      id: `fb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      courseId: course.id,
      courseTitle: course.title,
      episodeId: episode.id,
      episodeTitle: `${episode.code} ${episode.title}`,
      ...(input.questionId !== undefined ? { questionId: input.questionId } : {}),
      ...(input.videoTimeSec !== undefined ? { videoTimeSec: Math.floor(input.videoTimeSec) } : {}),
      category: input.category,
      categoryLabel,
      detail,
      ...(input.reporter ? { reporter: input.reporter } : {}),
      status: 'pending',
      createdAt: new Date().toISOString(),
    };

    await store.update(db => {
      const list = db.feedbacks ?? [];
      list.unshift(item);
      if (list.length > 500) list.length = 500;
      db.feedbacks = list;
    });
    res.status(201).json({ ok: true, item, message: '感谢纠错反馈！已提交给管理员核实处理' });
  });

  let storagesCache: { expiresAt: number; items: Awaited<ReturnType<EmbeddedOpenlist['listStorages']>> } | null = null;
  const currentStorages = async (bypassCache = false) => {
    if (!embeddedOpenlist) return [];
    const now = Date.now();
    if (!bypassCache && storagesCache && storagesCache.expiresAt > now) {
      return storagesCache.items;
    }
    const items = await embeddedOpenlist.listStorages().catch(() => []);
    storagesCache = { expiresAt: now + 15_000, items };
    return items;
  };

  // 公开接口：返回站点当前已配置好的可用网盘列表（绝不暴露 Cookie/Token 等任何敏感凭证）
  router.get('/cloud-providers', async (_req, res) => {
    const storages = await currentStorages();
    const view = cloudConfig?.toView(storages);
    const enabledSet = new Set(view?.enabledProviders ?? ['baidu']);
    const configured = (view?.providers ?? [])
      .filter(p => p.configured && enabledSet.has(p.provider))
      .map(p => p.provider);
    const shareProviders = Array.from(
      new Set(
        store.data.catalog
          .filter(e => e.course.published !== false && e.source.liveMode === 'live_share')
          .map(e => e.source.provider),
      ),
    );
    const activeProvider = view?.activeProvider ?? configured[0] ?? shareProviders[0] ?? 'baidu';
    const ordered = [
      ...(configured.includes(activeProvider) ? [activeProvider] : []),
      ...configured.filter(p => p !== activeProvider),
    ];
    res.json({
      configuredProviders: ordered.length > 0 ? ordered : (shareProviders.length > 0 ? shareProviders : ['baidu']),
      shareProviders,
      activeProvider,
    });
  });

  router.use('/admin', (req, _res, next) => {
    assertAdmin(req, '没有课程管理权限');
    next();
  });

  // 全站去重批量自动校准并上传云端题库 (.kgq.json) 后台任务控制器
  const wholeSiteCalibrator = new WholeSiteCalibrator(store, adapters, cloudConfig);
  router.get('/admin/calibrate-all/status', (_req, res) => {
    res.json({ ok: true, status: wholeSiteCalibrator.getStatus() });
  });
  router.post('/admin/calibrate-all/start', (req, res) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      force?: boolean;
      provider?: CloudProvider | 'all';
    };
    const status = wholeSiteCalibrator.start({
      force: Boolean(body.force),
      provider: body.provider || 'all',
    });
    res.json({ ok: true, status });
  });
  router.post('/admin/calibrate-all/stop', (_req, res) => {
    res.json({ ok: true, status: wholeSiteCalibrator.stop() });
  });

  // 管理员：查看、标记处理与删除学员纠错反馈
  router.get('/admin/feedback', (req, res) => {
    const status = queryText(req.query.status);
    const all = store.data.feedbacks ?? [];
    const pendingCount = all.filter(f => f.status === 'pending').length;
    const items =
      status === 'pending' || status === 'resolved'
        ? all.filter(f => f.status === status)
        : all;
    res.json({ items, pendingCount, total: all.length });
  });
  router.patch('/admin/feedback/:id', async (req, res) => {
    const patch = feedbackPatchSchema.parse(req.body);
    const updated = await store.update(db => {
      const list = db.feedbacks ?? [];
      const item = list.find(f => f.id === req.params.id);
      if (!item) throw new ApiError(404, '找不到该条反馈记录');
      if (patch.status) {
        item.status = patch.status;
        if (patch.status === 'resolved') item.resolvedAt = new Date().toISOString();
        else delete item.resolvedAt;
      }
      if (patch.adminNote !== undefined) item.adminNote = patch.adminNote;
      return item;
    });
    res.json({ ok: true, item: updated });
  });
  router.delete('/admin/feedback/:id', async (req, res) => {
    await store.update(db => {
      const list = db.feedbacks ?? [];
      const idx = list.findIndex(f => f.id === req.params.id);
      if (idx < 0) throw new ApiError(404, '找不到该条反馈记录');
      list.splice(idx, 1);
      db.feedbacks = list;
    });
    res.json({ ok: true });
  });

  router.get('/admin/cloud-config', async (_req, res) => {
    if (!cloudConfig) throw new ApiError(500, '运行时配置服务未初始化');
    res.json({ config: cloudConfig.toView(await currentStorages(true)) });
  });
  router.put('/admin/cloud-config', async (req, res) => {
    if (!cloudConfig) throw new ApiError(500, '运行时配置服务未初始化');
    const patch = cloudConfigPatch.parse(req.body);
    const { applyModeToAll, ...fields } = patch;
    const now = new Date().toISOString();
    let updatedCount = 0;
    await store.update(db => {
      const next = { ...(db.cloudConfig ?? {}), updatedAt: now };
      if (fields.openlistBaseUrl !== undefined) next.openlistBaseUrl = fields.openlistBaseUrl;
      if (fields.openlistRoot !== undefined) next.openlistRoot = fields.openlistRoot;
      if (fields.openlistToken !== undefined) next.openlistToken = fields.openlistToken;
      if (fields.openlistPassword !== undefined) next.openlistPassword = fields.openlistPassword;
      if (fields.openlistUse302 !== undefined) next.openlistUse302 = fields.openlistUse302;
      if (fields.baiduCookie !== undefined) next.baiduCookie = fields.baiduCookie;
      if (fields.quarkCookie !== undefined) next.quarkCookie = fields.quarkCookie;
      if (fields.ucCookie !== undefined) next.ucCookie = fields.ucCookie;
      if (fields.aliyunCookie !== undefined) next.aliyunCookie = fields.aliyunCookie;
      if (fields.aliyunAccessToken !== undefined) next.aliyunAccessToken = fields.aliyunAccessToken;
      if (fields.pan123Cookie !== undefined) next.pan123Cookie = fields.pan123Cookie;
      if (fields.pan123AccessToken !== undefined) next.pan123AccessToken = fields.pan123AccessToken;
      if (fields.activeProvider !== undefined) {
        next.activeProvider = fields.activeProvider;
        const enabled = new Set<CloudProvider>(next.enabledProviders ?? ['baidu', 'quark', 'uc', 'aliyun', '123pan']);
        enabled.add(fields.activeProvider);
        next.enabledProviders = [...enabled];
      }
      if (fields.enabledProviders !== undefined) {
        next.enabledProviders = [...new Set(fields.enabledProviders)];
        if (next.enabledProviders.length > 0 && next.activeProvider && !next.enabledProviders.includes(next.activeProvider)) {
          next.activeProvider = next.enabledProviders[0];
        }
      }
      if (fields.baiduM3u8Quality !== undefined) next.baiduM3u8Quality = fields.baiduM3u8Quality;
      if (fields.baiduPublicList !== undefined) next.baiduPublicList = fields.baiduPublicList;
      if (fields.defaultPlaybackMode !== undefined) next.defaultPlaybackMode = fields.defaultPlaybackMode;
      if (fields.streamOrigin !== undefined) {
        const trimmed = fields.streamOrigin.trim();
        if (!trimmed) {
          next.streamOrigin = '';
        } else {
          const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
          const parsed = URL.parse(withScheme);
          if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
            throw new ApiError(400, '视频独立直连域名格式无效，请填写如 https://stream.tangarcin.com');
          }
          next.streamOrigin = parsed.origin;
        }
      }
      delete next.lastAuthError;
      db.cloudConfig = next;
      if (applyModeToAll && fields.defaultPlaybackMode) {
        for (const entry of db.catalog) {
          if (entry.source.liveMode === 'live_share') {
            entry.course.playbackMode = fields.defaultPlaybackMode;
            entry.course.updatedAt = now;
            updatedCount++;
          }
        }
      }
    });
    stream?.clearCache();
    if (updatedCount > 0 && store.data.catalog[0]) {
      const first = store.data.catalog[0];
      hub.broadcast('share_updated', {
        sourceId: first.source.id,
        courseId: first.course.id,
        provider: first.source.provider,
        shareUrl: first.source.shareUrl,
        changeSummary: `全站 ${updatedCount} 门分享课程已切换播放模式并热生效`,
        updatedAt: now,
      });
    }
    res.json({ ok: true, config: cloudConfig.toView(await currentStorages()), updatedCount });
  });
  router.post('/admin/cloud-config/test-openlist', async (_req, res) => {
    if (!adapters?.openlist) throw new ApiError(500, 'OpenList 桥接未初始化');
    res.json(await adapters.openlist.testConnection());
  });
  router.post('/admin/cloud/baidu-qr/start', async (_req, res) => {
    res.json(await startBaiduQrLogin());
  });
  router.get('/admin/cloud/baidu-qr/poll', async (req, res) => {
    if (!cloudConfig) throw new ApiError(500, '运行时配置服务未初始化');
    const sign = queryText(req.query.sign);
    if (!sign) throw new ApiError(400, '缺少扫码标识 sign');
    const result = await pollBaiduQrLogin(sign);
    if (result.status === 'confirmed' && result.cookie) {
      const now = new Date().toISOString();
      await store.update(db => {
        const next = { ...(db.cloudConfig ?? {}), updatedAt: now };
        next.baiduCookie = result.cookie;
        next.activeProvider = 'baidu';
        const enabled = new Set<CloudProvider>(next.enabledProviders ?? ['baidu', 'quark', 'uc', 'aliyun', '123pan']);
        enabled.add('baidu');
        next.enabledProviders = [...enabled];
        next.defaultPlaybackMode = 'baidu_m3u8';
        delete next.lastAuthError;
        db.cloudConfig = next;
        for (const entry of db.catalog) {
          if (entry.source.provider === 'baidu' && entry.source.liveMode === 'live_share') {
            entry.course.playbackMode = 'baidu_m3u8';
            entry.course.updatedAt = now;
          }
        }
      });
      stream?.clearCache();
      res.json({
        status: result.status,
        message: result.message,
        config: cloudConfig.toView(await currentStorages()),
      });
      return;
    }
    res.json({ status: result.status, message: result.message });
  });
  router.post('/admin/cloud/quark-qr/start', async (_req, res) => {
    res.json(await startQuarkQrLogin());
  });
  router.get('/admin/cloud/quark-qr/poll', async (req, res) => {
    if (!cloudConfig) throw new ApiError(500, '运行时配置服务未初始化');
    const sign = queryText(req.query.sign);
    if (!sign) throw new ApiError(400, '缺少扫码标识 sign');
    const result = await pollQuarkQrLogin(sign);
    if (result.status === 'confirmed' && result.cookie) {
      const now = new Date().toISOString();
      await store.update(db => {
        const next = { ...(db.cloudConfig ?? {}), updatedAt: now };
        next.quarkCookie = result.cookie;
        const enabled = new Set<CloudProvider>(next.enabledProviders ?? ['baidu', 'quark', 'uc', 'aliyun', '123pan']);
        enabled.add('quark');
        next.enabledProviders = [...enabled];
        delete next.lastAuthError;
        db.cloudConfig = next;
        for (const entry of db.catalog) {
          if (entry.source.provider === 'quark' && entry.source.liveMode === 'live_share') {
            entry.course.playbackMode = 'baidu_m3u8';
            entry.course.updatedAt = now;
          }
        }
      });
      // Also auto-mount Quark in embedded OpenList when running (best-effort)
      if (embeddedOpenlist?.running) {
        await embeddedOpenlist
          .mountProvider({ provider: 'quark', mountPath: '/kaogong/quark/default', cookie: result.cookie, rootFolder: '0' })
          .catch(() => {});
      }
      stream?.clearCache();
      storagesCache = null;
      const firstQuark = store.data.catalog.find(e => e.source.provider === 'quark');
      if (firstQuark) {
        hub.broadcast('share_updated', {
          sourceId: firstQuark.source.id,
          courseId: firstQuark.course.id,
          provider: 'quark',
          shareUrl: firstQuark.source.shareUrl,
          changeSummary: '夸克网盘已扫码登录，站内低码率 M3U8 流畅播放已热生效',
          updatedAt: now,
        });
      }
      res.json({
        status: result.status,
        message: result.message,
        config: cloudConfig.toView(await currentStorages(true)),
      });
      return;
    }
    res.json({ status: result.status, message: result.message });
  });
  router.get('/admin/openlist/status', async (_req, res) => {
    if (!embeddedOpenlist) throw new ApiError(500, '内置 OpenList 管理器未初始化');
    res.json(await embeddedOpenlist.status());
  });
  router.post('/admin/openlist/start', async (_req, res) => {
    if (!embeddedOpenlist) throw new ApiError(500, '内置 OpenList 管理器未初始化');
    await embeddedOpenlist.start();
    stream?.clearCache();
    res.json(await embeddedOpenlist.status());
  });
  router.post('/admin/openlist/stop', async (_req, res) => {
    if (!embeddedOpenlist) throw new ApiError(500, '内置 OpenList 管理器未初始化');
    await embeddedOpenlist.stop();
    stream?.clearCache();
    res.json(await embeddedOpenlist.status());
  });
  router.post('/admin/openlist/restart', async (_req, res) => {
    if (!embeddedOpenlist) throw new ApiError(500, '内置 OpenList 管理器未初始化');
    await embeddedOpenlist.restart();
    stream?.clearCache();
    res.json(await embeddedOpenlist.status());
  });
  router.post('/admin/openlist/mount-baidu', async (req, res) => {
    if (!embeddedOpenlist) throw new ApiError(500, '内置 OpenList 管理器未初始化');
    const body = mountBaiduSchema.parse(req.body);
    const created = await embeddedOpenlist.mountBaiduNetdisk(body);
    stream?.clearCache();
    res.json({ ok: true, ...created, status: await embeddedOpenlist.status() });
  });
  router.post('/admin/openlist/mount-provider', async (req, res) => {
    if (!embeddedOpenlist) throw new ApiError(500, '内置 OpenList 管理器未初始化');
    const body = mountProviderSchema.parse(req.body);
    const created = await embeddedOpenlist.mountProvider(body);
    const now = new Date().toISOString();
    await store.update(db => {
      const next = { ...(db.cloudConfig ?? {}), updatedAt: now };
      if (body.provider === 'quark' && body.cookie) next.quarkCookie = body.cookie;
      if (body.provider === 'uc' && body.cookie) next.ucCookie = body.cookie;
      const enabled = new Set<CloudProvider>(next.enabledProviders ?? ['baidu', 'quark', 'uc', 'aliyun', '123pan']);
      enabled.add(body.provider);
      next.enabledProviders = [...enabled];
      if (body.setActive) next.activeProvider = body.provider;
      delete next.lastAuthError;
      db.cloudConfig = next;
    });
    stream?.clearCache();
    const status = await embeddedOpenlist.status();
    res.json({
      ok: true,
      ...created,
      status,
      config: cloudConfig?.toView(status.storages),
    });
  });
  router.delete('/admin/openlist/storages/:id', async (req, res) => {
    if (!embeddedOpenlist) throw new ApiError(500, '内置 OpenList 管理器未初始化');
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new ApiError(400, '无效的挂载 ID');
    await embeddedOpenlist.deleteStorage(id);
    stream?.clearCache();
    res.json({ ok: true, status: await embeddedOpenlist.status() });
  });
  router.get('/admin/share-groups', (_req, res) => {
    const groups = buildShareGroups(store.data, watcher);
    const demoCount = store.data.catalog.filter(e => e.source.liveMode === 'demo_fallback').length;
    const errorCount = store.data.catalog.filter(e => e.source.syncStatus === 'error').length;
    res.json({ groups, demoCount, errorCount, totalCourses: store.data.catalog.length });
  });
  router.post('/admin/share-groups/replace', async (req, res) => {
    const body = shareGroupReplace.parse(req.body);
    const oldUrl = body.oldShareUrl.trim();
    const targets = store.data.catalog.filter(e => e.source.shareUrl === oldUrl);
    if (targets.length === 0) throw new ApiError(404, '未找到使用该旧分享链接的课程');
    const nextProvider = body.provider ?? targets[0].source.provider;
    const parsed = parseShareUrl(body.newShareUrl, nextProvider);
    const nextCode = body.extractCode || parsed.password || targets[0].source.extractCode;
    const now = new Date().toISOString();
    const oldBase = oldUrl.split('?')[0];
    const newBase = parsed.shareUrl.split('?')[0];

    await store.update(db => {
      for (const entry of db.catalog) {
        if (entry.source.shareUrl !== oldUrl) continue;
        entry.source.provider = nextProvider;
        entry.source.shareUrl = parsed.shareUrl;
        entry.source.extractCode = nextCode || undefined;
        entry.source.syncStatus = 'changed';
        delete entry.source.errorMessage;
        entry.source.lastSyncedAt = now;
        entry.course.published = true;
        entry.course.updatedAt = now;
        for (const h of entry.handouts) {
          if (h.url.startsWith(oldBase)) {
            h.url = h.url.replace(oldBase, newBase);
            if (nextCode) h.extractCode = nextCode;
          }
        }
        for (const ep of entry.course.episodes) {
          for (const h of ep.handoutLinks) {
            if (h.url.startsWith(oldBase)) {
              h.url = h.url.replace(oldBase, newBase);
              if (nextCode) h.extractCode = nextCode;
            }
          }
        }
      }
    });
    stream?.clearCache();
    hub.broadcast('share_updated', {
      sourceId: targets[0].source.id,
      courseId: targets[0].course.id,
      provider: nextProvider,
      shareUrl: parsed.shareUrl,
      changeSummary: `已将 ${targets.length} 门课程的旧分享链接批量替换为新链接`,
      updatedAt: now,
    });
    res.json({ ok: true, updatedCourses: targets.length, shareUrl: parsed.shareUrl, extractCode: nextCode });
  });
  router.post('/admin/share-groups/delete', async (req, res) => {
    const body = shareGroupDelete.parse(req.body);
    if (!body.shareUrl && !body.mode && (!body.courseIds || body.courseIds.length === 0)) {
      throw new ApiError(400, '请指定要清理的分享链接、类型或课程列表');
    }
    const idSet = new Set(body.courseIds ?? []);
    let removedCourses = 0;
    let removedEpisodes = 0;
    let sampleProvider: CloudProvider = 'baidu';
    let sampleShareUrl = body.shareUrl || '';
    let sampleSourceId = 'batch';
    let sampleCourseId = 'batch';

    await store.update(db => {
      const toRemove = new Set<string>();
      for (const entry of db.catalog) {
        const matchUrl = body.shareUrl ? entry.source.shareUrl === body.shareUrl : false;
        const matchMode = body.mode === 'demo_fallback'
          ? entry.source.liveMode === 'demo_fallback'
          : body.mode === 'error'
            ? entry.source.syncStatus === 'error'
            : false;
        const matchId = idSet.has(entry.course.id);
        if (matchUrl || matchMode || matchId) {
          toRemove.add(entry.course.id);
          removedEpisodes += entry.course.episodes.length;
          if (removedCourses === 0) {
            sampleProvider = entry.source.provider;
            sampleShareUrl = entry.source.shareUrl;
            sampleSourceId = entry.source.id;
            sampleCourseId = entry.course.id;
          }
          removedCourses += 1;
        }
      }
      purgeCourses(db, toRemove);
      if (body.shareUrl) purgePapersByShareUrl(db, body.shareUrl);
    });

    stream?.clearCache();
    if (removedCourses > 0) {
      hub.broadcast('share_updated', {
        sourceId: sampleSourceId,
        courseId: sampleCourseId,
        provider: sampleProvider,
        shareUrl: sampleShareUrl,
        changeSummary: `已彻底清理 ${removedCourses} 门课程（共 ${removedEpisodes} 集视频占位）`,
        updatedAt: new Date().toISOString(),
      });
    }
    res.json({ ok: true, removedCourses, removedEpisodes });
  });
  router.post('/admin/share-groups/check', async (req, res) => {
    if (!adapters) throw new ApiError(500, '网盘适配器未初始化');
    const body = shareGroupCheck.parse(req.body ?? {});
    const autoDeleteInvalid = body.autoDeleteInvalid ?? true;
    const autoHideInvalid = body.autoHideInvalid ?? !autoDeleteInvalid;
    const groups = buildShareGroups(store.data, watcher).filter(g => {
      if (body.shareUrl) return g.shareUrl === body.shareUrl;
      return g.liveMode === 'live_share';
    });

    const details: Array<{
      shareUrl: string;
      provider: CloudProvider;
      courseCount: number;
      valid: boolean;
      message: string;
      action?: 'hidden' | 'deleted';
    }> = [];

    const now = new Date().toISOString();
    const invalidCourseIds = new Set<string>();

    for (const group of groups) {
      const sampleEntry = store.data.catalog.find(e => e.source.shareUrl === group.shareUrl);
      if (!sampleEntry) continue;
      if (group.liveMode === 'demo_fallback') {
        details.push({
          shareUrl: group.shareUrl,
          provider: group.provider,
          courseCount: group.courseCount,
          valid: false,
          message: '内置演示占位链接（非真实网盘分享）',
        });
        group.courseIds.forEach(id => invalidCourseIds.add(id));
        continue;
      }

      const cfg = {
        provider: sampleEntry.source.provider,
        shareUrl: sampleEntry.source.shareUrl,
        extractCode: sampleEntry.source.extractCode,
        folderPath: sampleEntry.source.folderPath,
      };
      const adapter = adapters[cfg.provider];

      try {
        if (adapter.checkShareAlive) {
          const aliveRes = await adapter.checkShareAlive(cfg);
          if (aliveRes.alive) {
            await store.update(db => {
              for (const entry of db.catalog) {
                if (entry.source.shareUrl !== group.shareUrl) continue;
                entry.source.syncStatus = 'synced';
                delete entry.source.errorMessage;
                entry.source.lastSyncedAt = now;
              }
            });
            details.push({
              shareUrl: group.shareUrl,
              provider: group.provider,
              courseCount: group.courseCount,
              valid: true,
              message: '分享链接有效（网盘页面可正常访问）',
            });
            continue;
          }
          const msg = `${aliveRes.reason || '网盘分享链接已失效或已被取消'}${autoDeleteInvalid ? '（已自动彻底清除）' : autoHideInvalid ? '（已自动从前台隐藏）' : ''}`;
          group.courseIds.forEach(id => invalidCourseIds.add(id));
          if (!autoDeleteInvalid) {
            await store.update(db => {
              for (const entry of db.catalog) {
                if (entry.source.shareUrl !== group.shareUrl) continue;
                entry.source.syncStatus = 'error';
                entry.source.errorMessage = msg;
                if (autoHideInvalid) {
                  entry.course.published = false;
                  entry.course.updatedAt = now;
                }
              }
            });
          }
          details.push({
            shareUrl: group.shareUrl,
            provider: group.provider,
            courseCount: group.courseCount,
            valid: false,
            message: msg,
            action: autoDeleteInvalid ? 'deleted' : autoHideInvalid ? 'hidden' : undefined,
          });
          continue;
        }

        const dir = await adapter.listFiles(cfg, sampleEntry.files);
        if (dir.liveMode === 'live_share') {
          await store.update(db => {
            for (const entry of db.catalog) {
              if (entry.source.shareUrl !== group.shareUrl) continue;
              entry.source.syncStatus = 'synced';
              delete entry.source.errorMessage;
              entry.source.lastSyncedAt = now;
            }
          });
          details.push({
            shareUrl: group.shareUrl,
            provider: group.provider,
            courseCount: group.courseCount,
            valid: true,
            message: `链接有效（抽检 ${dir.files.length} 个视频）`,
          });
        } else {
          details.push({
            shareUrl: group.shareUrl,
            provider: group.provider,
            courseCount: group.courseCount,
            valid: false,
            message: '当前未配置该网盘凭证，无法远端校验（可先在网盘配置中心扫码/配置）',
          });
        }
      } catch (err) {
        const msg = err instanceof ApiError ? err.message : (err as Error).message || '分享链接已失效或已被删除';
        group.courseIds.forEach(id => invalidCourseIds.add(id));
        await store.update(db => {
          for (const entry of db.catalog) {
            if (entry.source.shareUrl !== group.shareUrl) continue;
            entry.source.syncStatus = 'error';
            entry.source.errorMessage = msg;
            if (autoHideInvalid) {
              entry.course.published = false;
              entry.course.updatedAt = now;
            }
          }
        });
        details.push({
          shareUrl: group.shareUrl,
          provider: group.provider,
          courseCount: group.courseCount,
          valid: false,
          message: msg,
          action: autoDeleteInvalid ? 'deleted' : autoHideInvalid ? 'hidden' : undefined,
        });
      }
    }

    if (autoDeleteInvalid && invalidCourseIds.size > 0) {
      await store.update(db => {
        purgeCourses(db, invalidCourseIds);
      });
      stream?.clearCache();
      hub.broadcast('share_updated', {
        sourceId: 'check',
        courseId: 'check',
        provider: 'baidu',
        shareUrl: body.shareUrl || '',
        changeSummary: `失效检测完成：已自动彻底清理 ${invalidCourseIds.size} 门失效课程占位`,
        updatedAt: now,
      });
    } else if (autoHideInvalid && invalidCourseIds.size > 0) {
      hub.broadcast('share_updated', {
        sourceId: 'check',
        courseId: 'check',
        provider: 'baidu',
        shareUrl: body.shareUrl || '',
        changeSummary: `失效检测完成：已自动从前台隐藏 ${invalidCourseIds.size} 门失效课程`,
        updatedAt: now,
      });
    }

    const valid = details.filter(d => d.valid).length;
    const invalid = details.length - valid;
    res.json({ ok: true, checked: details.length, valid, invalid, details });
  });
  const smartImporter = providedSmartImporter ?? (adapters ? new SmartShareImporter(store, adapters, hub, cloudConfig) : undefined);
  smartImporter?.setOnCoursesReady((courseIds, reason) => wholeSiteCalibrator.enqueueCourses(courseIds, reason));

  router.get('/admin/daily-sync/status', (_req, res) => {
    res.json({ dailySync: watcher.getDailySyncStatus() });
  });
  router.post('/admin/daily-sync/run', (_req, res) => {
    const status = watcher.getDailySyncStatus();
    if (!status.running) {
      void watcher.runDailySync('manual').catch(() => {});
    }
    res.json({ dailySync: watcher.getDailySyncStatus() });
  });
  router.get('/admin/papers', (req, res) => {
    const q = queryText(req.query.q);
    const compact = req.query.compact === 'true';
    const items = (store.data.papers ?? [])
      .filter(p => matches(q, p.title, p.institution, p.examCategory, p.subjectLabel, p.shareUrl, p.folderPath)
        || p.files.some(f => matches(q, f.name)))
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt.localeCompare(a.updatedAt));
    const totalFiles = items.reduce((s, p) => s + p.fileCount, 0);
    const results = compact ? items.map(p => ({ ...p, files: p.files.map(f => ({ name: f.name })) })) : items;
    res.json({ items: results, total: items.length, totalFiles });
  });
  router.patch('/admin/papers/:paperId', async (req, res) => {
    const patch = paperControl.parse(req.body);
    const updated = await store.update(db => {
      const target = (db.papers ?? []).find(p => p.id === req.params.paperId);
      if (!target) throw new ApiError(404, '真题合集不存在');
      Object.assign(target, patch, { updatedAt: new Date().toISOString() });
      return target;
    });
    hub.broadcast('share_updated', {
      sourceId: updated.id,
      courseId: updated.id,
      provider: updated.provider,
      shareUrl: updated.shareUrl,
      changeSummary: `真题区《${updated.title}》配置已实时更新`,
      updatedAt: updated.updatedAt,
    });
    res.json({ paper: updated });
  });
  router.delete('/admin/papers/:paperId', async (req, res) => {
    const removed = await store.update(db => {
      db.papers ??= [];
      const idx = db.papers.findIndex(p => p.id === req.params.paperId);
      if (idx === -1) throw new ApiError(404, '真题合集不存在');
      const [item] = db.papers.splice(idx, 1);
      return item;
    });
    hub.broadcast('share_updated', {
      sourceId: removed.id,
      courseId: removed.id,
      provider: removed.provider,
      shareUrl: removed.shareUrl,
      changeSummary: `已从真题区移除《${removed.title}》`,
      updatedAt: new Date().toISOString(),
    });
    res.json({ ok: true });
  });

  router.post('/admin/smart-import', (req, res) => {
    if (!smartImporter) throw new ApiError(500, '智能导入引擎未初始化');
    const body = smartImportInput.parse(req.body);
    const job = smartImporter.start(body.rawText, body.playbackMode);
    res.json({ job });
  });
  router.get('/admin/smart-import', (_req, res) => {
    if (!smartImporter) throw new ApiError(500, '智能导入引擎未初始化');
    res.json({ items: smartImporter.listJobs() });
  });
  router.get('/admin/smart-import/:jobId', (req, res) => {
    if (!smartImporter) throw new ApiError(500, '智能导入引擎未初始化');
    res.json({ job: smartImporter.getJob(req.params.jobId) });
  });

  router.get('/admin/analytics', (_req, res) => {
    res.json(buildAnalyticsSummary(store.data, hub.size, traffic?.totalBytes() ?? 0));
  });
  router.get('/admin/announcement', (_req, res) => {
    res.json({ announcement: getSiteAnnouncement(store.data) });
  });
  router.put('/admin/announcement', async (req, res) => {
    const patch = siteAnnouncementPatch.parse(req.body);
    const now = new Date().toISOString();
    const announcement = await store.update(db => {
      const current = getSiteAnnouncement(db);
      const next = {
        ...current,
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.content !== undefined ? { content: patch.content } : {}),
        ...(patch.showMetrics !== undefined ? { showMetrics: patch.showMetrics } : {}),
        updatedAt: now,
      };
      db.announcement = next;
      return next;
    });
    hub.broadcast('site_updated', { announcement });
    res.json({ ok: true, announcement });
  });
  router.get('/admin/courses', (req, res) => {
    const q = queryText(req.query.q);
    const compact = req.query.compact === 'true';
    const items = store.data.catalog
      .filter(({ course, source }) => matches(q, course.title, course.teacher, course.examCategory, course.module, source.shareUrl))
      .map(entry => ({
        ...entry.course,
        shareSource: watcher.isSyncing(entry.source.id) ? { ...entry.source, syncStatus: 'syncing' as const } : entry.source,
        episodeCount: entry.course.episodes.length,
        episodes: compact ? [] : entry.course.episodes.map(({ handoutFiles: _hf, handoutLinks, ...ep }, idx) => ({
          ...ep,
          handoutLinks: idx === 0 ? handoutLinks : [],
        })),
      }));
    res.json({ items, total: items.length });
  });
  router.get('/admin/courses/:courseId/calibration', (req, res) => {
    const { course } = byCourse(store.data, req.params.courseId);
    const episodes = course.episodes.map(({ id, code, title, questions }) => ({ id, code, title, questions }));
    res.json({ episodes });
  });
  router.patch('/admin/courses/:courseId/control', async (req, res) => {
    const patch = courseControl.parse(req.body);
    const updated = await store.update(db => {
      const entry = byCourse(db, req.params.courseId);
      Object.assign(entry.course, patch, { updatedAt: new Date().toISOString() });
      return entry;
    });
    const parts: string[] = [];
    if (patch.published !== undefined) parts.push(patch.published ? '已上架前台展示' : '已下架隐藏');
    if (patch.pinned !== undefined) parts.push(patch.pinned ? '已置顶推荐' : '已取消置顶');
    if (patch.playbackMode) {
      parts.push(
        patch.playbackMode === 'baidu_m3u8'
          ? '切换为 OpenList / 百度 M3U8 流畅播放'
          : patch.playbackMode === 'share_redirect'
            ? '切换为网页转链直达（零服务器带宽）'
            : patch.playbackMode === 'direct_url'
              ? '切换为网盘直链播放'
              : '切换为服务器代理流',
      );
    }
    const summary = parts.join('、') || '课程配置已实时更新';
    hub.broadcast('share_updated', {
      sourceId: updated.source.id,
      courseId: updated.course.id,
      provider: updated.source.provider,
      shareUrl: updated.source.shareUrl,
      changeSummary: `${updated.course.title}：${summary}`,
      updatedAt: updated.course.updatedAt,
      course: publicCourse(updated),
    });
    res.json({ course: publicCourse(updated), summary });
  });
  router.post('/admin/courses/:courseId/batch-auto-calibrate', async (req, res) => {
    const entry = byCourse(store.data, req.params.courseId);
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { limit?: number; force?: boolean };
    const limit = Math.min(Math.max(Number(body.limit) || 8, 1), 30);
    const force = Boolean(body.force);
    const candidates = entry.course.episodes
      .filter(ep => force || (!ep.questionBankRef && ep.questions.length === 0))
      .slice(0, limit);

    let succeeded = 0;
    let skipped = 0;
    let failed = 0;
    const details: Array<{ episodeId: string; title: string; ok: boolean; remotePath?: string; storage?: string; count?: number; error?: string }> = [];

    for (const ep of candidates) {
      try {
        const r = await runEpisodeAutoCalibrate(entry.course.id, ep.id, { force });
        if (r.alreadyCalibrated) skipped += 1;
        else succeeded += 1;
        details.push({
          episodeId: ep.id,
          title: ep.title,
          ok: true,
          remotePath: r.remotePath,
          storage: r.uploadStorage,
          count: r.parsedCount,
        });
      } catch (err) {
        failed += 1;
        details.push({
          episodeId: ep.id,
          title: ep.title,
          ok: false,
          error: (err as Error).message,
        });
      }
    }

    res.json({
      ok: true,
      courseId: entry.course.id,
      processed: candidates.length,
      succeeded,
      skipped,
      failed,
      remaining: entry.course.episodes.filter(ep => !ep.questionBankRef && ep.questions.length === 0).length,
      details,
    });
  });
  router.delete('/admin/sources/:id', async (req, res) => {
    const removed = await store.update(db => {
      const entry = bySource(db, req.params.id);
      purgeCourses(db, new Set([entry.course.id]));
      return entry;
    });
    stream?.clearCache();
    hub.broadcast('share_updated', {
      sourceId: removed.source.id,
      courseId: removed.course.id,
      provider: removed.source.provider,
      shareUrl: removed.source.shareUrl,
      changeSummary: `已彻底移除课程《${removed.course.title}》及全部占位`,
      updatedAt: new Date().toISOString(),
    });
    res.json({ ok: true });
  });
  router.get('/admin/sources', (_req, res) => {
    const items = store.data.catalog.map(({ source }) => watcher.isSyncing(source.id) ? { ...source, syncStatus: 'syncing' } : source);
    res.json({ items });
  });
  router.post('/admin/sources', async (req, res) => {
    res.json(await watcher.create(newSource.parse(req.body)));
  });
  router.put('/admin/sources/:id', async (req, res) => {
    res.json(await watcher.sync(req.params.id, editSource.parse(req.body)));
  });
  router.post('/admin/sources/:id/sync', async (req, res) => {
    res.json(await watcher.sync(req.params.id));
  });
  router.get('/admin/tasks', (_req, res) => {
    res.json({ items: watcher.tasks() });
  });
  router.put('/admin/courses/:courseId/episodes/:episodeId/questions', async (req, res) => {
    const { questions, materials } = calibration.parse(req.body);
    const updated = await store.update(db => {
      const entry = findEpisode(db, req.params.courseId, req.params.episodeId);
      const { episode, course, task } = entry;
      if (questions.some(question => question.type !== episode.subject)) throw new ApiError(400, '题型与选集科目不一致');
      episode.questions = questions;
      if (materials !== undefined) episode.materials = materials;
      episode.parseStatus = 'done';
      episode.parseProgress = 100;
      episode.handoutMeta = handoutMeta(episode);
      course.updatedAt = new Date().toISOString();
      const completed = course.episodes.filter(item => item.parseStatus === 'done').length;
      task.detail = `已索引 ${course.episodes.length} 个视频，${completed} 集已完成题目处理`;
      return { entry, episode };
    });
    hub.broadcast('share_updated', {
      sourceId: updated.entry.source.id,
      courseId: updated.entry.course.id,
      provider: updated.entry.source.provider,
      shareUrl: updated.entry.source.shareUrl,
      changeSummary: `${updated.episode.code} 题目校准已更新`,
      updatedAt: updated.entry.course.updatedAt,
      course: publicCourse(updated.entry),
    });
    res.json({ episode: updated.episode });
  });
  return router;
}
