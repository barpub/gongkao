import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { Adapters } from './adapters/index.js';
import { fingerprint, normalizeFolder, parseShareUrl, type Directory, type SourceConfig } from './adapters/share.js';
import { demoFiles, newEntry, reconcileEpisodes, refreshReferences, simulatedFile } from './catalog.js';
import { ApiError, bySource, publicCourse, purgeCourses, purgePapersByShareUrl, type CatalogEntry } from './model.js';
import type { SmartShareImporter } from './smart-import.js';
import type { SseHub } from './sse.js';
import type { JsonStore } from './store.js';
import type { CloudProvider, ParseTask } from './types.js';
import type { editSource, newSource } from './validation.js';

export interface DailySyncLinkResult {
  provider: CloudProvider;
  shareUrl: string;
  status: 'updated' | 'unchanged' | 'purged' | 'error';
  newCourses: number;
  updatedCourses: number;
  purgedCourses: number;
  totalEpisodes: number;
  message: string;
}

export interface DailySyncStatus {
  enabled: boolean;
  schedule: string;
  hour: number;
  minute: number;
  tzOffsetHours: number;
  nextRunAt: string | null;
  running: boolean;
  lastRunAt?: string;
  lastTrigger?: 'scheduled' | 'manual';
  lastSummary?: string;
  lastResults: DailySyncLinkResult[];
}

export function computeNextDailyRun(now: Date, hour = 3, minute = 0, tzOffsetHours = 8): { next: Date; delayMs: number } {
  const offsetMs = tzOffsetHours * 3600_000;
  const shifted = new Date(now.getTime() + offsetMs);
  shifted.setUTCHours(hour, minute, 0, 0);
  if (shifted.getTime() - offsetMs <= now.getTime()) {
    shifted.setUTCDate(shifted.getUTCDate() + 1);
  }
  const next = new Date(shifted.getTime() - offsetMs);
  return { next, delayMs: Math.max(1000, next.getTime() - now.getTime()) };
}

type SourceChanges = z.infer<typeof editSource>;

function describe(entry: CatalogEntry, next: SourceConfig, directory: Directory) {
  const changes: string[] = [];
  if (entry.source.shareUrl !== next.shareUrl) changes.push('分享链接已更新');
  if (entry.source.folderPath !== next.folderPath) changes.push('分享目录已切换');
  if (entry.source.extractCode !== next.extractCode) changes.push('提取码已更新');
  const previous = new Map(entry.files.map(file => [file.id, file]));
  let added = 0;
  let renamed = 0;
  for (const file of directory.files) {
    const before = previous.get(file.id);
    if (!before) added++;
    else if (before.name !== file.name) renamed++;
    previous.delete(file.id);
  }
  if (added) changes.push(`新增 ${added} 集`);
  if (previous.size) changes.push(`移除 ${previous.size} 集`);
  if (renamed) changes.push(`重命名 ${renamed} 集`);
  return changes.join('，') || '网盘文件元数据已更新';
}

export class ShareLinkWatcher {
  private readonly running = new Map<string, Promise<unknown>>();
  private readonly indexing = new Map<string, ParseTask>();
  private readonly nextPoll = new Map<string, number>();
  private readonly dailyHour: number;
  private readonly dailyMinute: number;
  private readonly tzOffsetHours: number;
  private readonly dailyEnabled: boolean;
  private timer?: NodeJS.Timeout;
  private dailyTimer?: NodeJS.Timeout;
  private nextDailyRunAt: Date | null = null;
  private dailyRunning = false;
  private lastDailyRunAt?: string;
  private lastDailyTrigger?: 'scheduled' | 'manual';
  private lastDailySummary?: string;
  private lastDailyResults: DailySyncLinkResult[] = [];

  constructor(
    private readonly store: JsonStore,
    private readonly adapters: Adapters,
    private readonly hub: SseHub,
    private readonly smartImporter?: SmartShareImporter,
    env: NodeJS.ProcessEnv = process.env,
  ) {
    this.dailyHour = Math.min(23, Math.max(0, Number(env.DAILY_SYNC_HOUR ?? 3)));
    this.dailyMinute = Math.min(59, Math.max(0, Number(env.DAILY_SYNC_MINUTE ?? 0)));
    this.tzOffsetHours = Number(env.DAILY_SYNC_TZ_OFFSET_HOURS ?? 8);
    this.dailyEnabled = env.DAILY_SYNC_ENABLED !== 'false';
  }

  start() {
    if (this.timer) return;
    // Short-interval polling (<30s) is kept for explicit fast-poll sources/tests;
    // all normal production share links (>=30s) are updated uniformly once per day at 03:00 (UTC+8).
    this.timer = setInterval(() => {
      let started = 0;
      for (const { source, course } of this.store.data.catalog) {
        if (course.published === false) continue;
        if (source.autoPollSeconds >= 30) continue;
        if (started >= 2 || this.running.size >= 3) break;
        const last = Date.parse(source.lastSyncedAt);
        const due = this.nextPoll.get(source.id) ?? last + source.autoPollSeconds * 1000;
        if (Date.now() >= due && !this.running.has(source.id)) {
          this.nextPoll.set(source.id, Date.now() + source.autoPollSeconds * 1000);
          started++;
          void this.sync(source.id, {}, true).catch(() => {});
        }
      }
    }, 1000);
    this.timer.unref();

    if (this.dailyEnabled) {
      this.scheduleNextDailySync();
    }
  }

  private scheduleNextDailySync() {
    clearTimeout(this.dailyTimer);
    const { next, delayMs } = computeNextDailyRun(new Date(), this.dailyHour, this.dailyMinute, this.tzOffsetHours);
    this.nextDailyRunAt = next;
    // Cap individual timeout at 24h (well below Node's 2^31-1 ms limit)
    this.dailyTimer = setTimeout(() => {
      void this.runDailySync('scheduled')
        .catch(() => {})
        .finally(() => {
          if (this.timer && this.dailyEnabled) this.scheduleNextDailySync();
        });
    }, delayMs);
    this.dailyTimer.unref();
  }

  getDailySyncStatus(): DailySyncStatus {
    const hh = String(this.dailyHour).padStart(2, '0');
    const mm = String(this.dailyMinute).padStart(2, '0');
    const tz = this.tzOffsetHours >= 0 ? `UTC+${this.tzOffsetHours}` : `UTC${this.tzOffsetHours}`;
    return {
      enabled: this.dailyEnabled,
      schedule: `每天 ${hh}:${mm} (${tz})`,
      hour: this.dailyHour,
      minute: this.dailyMinute,
      tzOffsetHours: this.tzOffsetHours,
      nextRunAt: this.nextDailyRunAt ? this.nextDailyRunAt.toISOString() : null,
      running: this.dailyRunning,
      lastRunAt: this.lastDailyRunAt,
      lastTrigger: this.lastDailyTrigger,
      lastSummary: this.lastDailySummary,
      lastResults: this.lastDailyResults,
    };
  }

  async runDailySync(trigger: 'scheduled' | 'manual' = 'scheduled'): Promise<DailySyncStatus> {
    if (this.dailyRunning) return this.getDailySyncStatus();
    this.dailyRunning = true;
    this.lastDailyTrigger = trigger;
    const startedAt = new Date().toISOString();
    const results: DailySyncLinkResult[] = [];
    console.log(`[每日巡检] 开始执行全站分享链接统一检测与自动更新（触发方式：${trigger === 'scheduled' ? '凌晨定时' : '手动触发'}）`);

    try {
      const seen = new Map<string, SourceConfig>();
      for (const entry of this.store.data.catalog) {
        if (entry.source.liveMode !== 'live_share') continue;
        const key = `${entry.source.provider}|${entry.source.shareUrl}`;
        if (!seen.has(key)) seen.set(key, entry.source);
      }

      for (const cfg of seen.values()) {
        const adapter = this.adapters[cfg.provider];
        // 1. 先做轻量级存活检测：失效则直接自动彻底清除
        if (adapter?.checkShareAlive) {
          try {
            const aliveRes = await adapter.checkShareAlive(cfg);
            if (!aliveRes.alive) {
              const purged = await this.autoPurgeExpiredShareUrl(cfg.shareUrl, aliveRes.reason || '网盘分享链接已失效或已被取消');
              results.push({
                provider: cfg.provider,
                shareUrl: cfg.shareUrl,
                status: 'purged',
                newCourses: 0,
                updatedCourses: 0,
                purgedCourses: purged.removedCourses,
                totalEpisodes: 0,
                message: `链接已失效，已自动彻底清除 ${purged.removedCourses} 门课程`,
              });
              continue;
            }
          } catch {
            // 临时网络抖动，继续尝试下方同步或跳过，不误删
          }
        }

        // 2. 链接存活：对百度 / 夸克 / UC 走全量智能扫描（自动发现新分支、新集数与新讲义并原地更新）
        if (this.smartImporter && (cfg.provider === 'baidu' || cfg.provider === 'quark' || cfg.provider === 'uc')) {
          try {
            const rawText = cfg.extractCode ? `${cfg.shareUrl} 提取码:${cfg.extractCode}` : cfg.shareUrl;
            const job = await this.smartImporter.runSync(rawText);
            const changed = job.importedCourses > 0 || job.updatedCourses > 0;
            results.push({
              provider: cfg.provider,
              shareUrl: cfg.shareUrl,
              status: changed ? 'updated' : 'unchanged',
              newCourses: job.importedCourses,
              updatedCourses: job.updatedCourses,
              purgedCourses: 0,
              totalEpisodes: job.importedEpisodes,
              message: job.phase,
            });
          } catch (err) {
            if (err instanceof ApiError && err.status === 410) {
              const purged = await this.autoPurgeExpiredShareUrl(cfg.shareUrl, err.message);
              results.push({
                provider: cfg.provider,
                shareUrl: cfg.shareUrl,
                status: 'purged',
                newCourses: 0,
                updatedCourses: 0,
                purgedCourses: purged.removedCourses,
                totalEpisodes: 0,
                message: `链接已失效，已自动彻底清除 ${purged.removedCourses} 门课程`,
              });
            } else {
              results.push({
                provider: cfg.provider,
                shareUrl: cfg.shareUrl,
                status: 'error',
                newCourses: 0,
                updatedCourses: 0,
                purgedCourses: 0,
                totalEpisodes: 0,
                message: err instanceof ApiError ? err.message : (err as Error).message || '本次检测异常，已保留原数据',
              });
            }
          }
          continue;
        }

        // 3. 其他网盘（阿里云盘 / 123云盘）：逐源同步目录
        const matchingIds = this.store.data.catalog
          .filter(e => e.source.provider === cfg.provider && e.source.shareUrl === cfg.shareUrl)
          .map(e => e.source.id);
        let updatedCourses = 0;
        let totalEpisodes = 0;
        for (const sid of matchingIds) {
          try {
            const res = await this.sync(sid, {}, true);
            if (res.changed) updatedCourses += 1;
            totalEpisodes += res.course.episodes.length;
          } catch {
            // keep going
          }
        }
        results.push({
          provider: cfg.provider,
          shareUrl: cfg.shareUrl,
          status: updatedCourses > 0 ? 'updated' : 'unchanged',
          newCourses: 0,
          updatedCourses,
          purgedCourses: 0,
          totalEpisodes,
          message: updatedCourses > 0 ? `已更新 ${updatedCourses} 门课程` : '目录无变动',
        });
      }

      const newTotal = results.reduce((s, r) => s + r.newCourses, 0);
      const updTotal = results.reduce((s, r) => s + r.updatedCourses, 0);
      const purgedTotal = results.reduce((s, r) => s + r.purgedCourses, 0);
      this.lastDailyRunAt = startedAt;
      this.lastDailyResults = results;
      this.lastDailySummary = `共巡检 ${results.length} 条真实分享链接：新增 ${newTotal} 门、更新 ${updTotal} 门、自动清除失效 ${purgedTotal} 门`;
      console.log(`[每日巡检完成] ${this.lastDailySummary}`);
    } finally {
      this.dailyRunning = false;
    }

    return this.getDailySyncStatus();
  }

  private async autoPurgeExpiredShareUrl(shareUrl: string, reason: string): Promise<{ removedCourses: number; removedEpisodes: number }> {
    const now = new Date().toISOString();
    let sampleEntry: CatalogEntry | undefined;
    let removedCourses = 0;
    let removedEpisodes = 0;

    await this.store.update(db => {
      const toRemove = new Set<string>();
      for (const entry of db.catalog) {
        if (entry.source.shareUrl !== shareUrl) continue;
        if (!sampleEntry) sampleEntry = entry;
        toRemove.add(entry.course.id);
      }
      const stats = purgeCourses(db, toRemove);
      purgePapersByShareUrl(db, shareUrl);
      removedCourses = stats.removedCourses;
      removedEpisodes = stats.removedEpisodes;
    });

    if (removedCourses > 0 && sampleEntry) {
      console.log(`自动清除失效分享链接 ${shareUrl}：已移除 ${removedCourses} 门课程 / ${removedEpisodes} 集视频（原因：${reason}）`);
      this.hub.broadcast('share_updated', {
        sourceId: sampleEntry.source.id,
        courseId: sampleEntry.course.id,
        provider: sampleEntry.source.provider,
        shareUrl,
        changeSummary: `检测到失效分享链接（${reason}），已自动彻底清除 ${removedCourses} 门课程（${removedEpisodes} 集视频）`,
        updatedAt: now,
      });
    }
    return { removedCourses, removedEpisodes };
  }

  async stop() {
    clearInterval(this.timer);
    clearTimeout(this.dailyTimer);
    this.timer = undefined;
    this.dailyTimer = undefined;
    await Promise.allSettled(this.running.values());
  }

  isSyncing(id: string) {
    return this.running.has(id);
  }

  tasks() {
    const saved = this.store.data.catalog.map(entry => entry.task);
    return [...this.indexing.values(), ...saved];
  }

  async create(input: z.infer<typeof newSource>) {
    const { provider, shareUrl, extractCode, folderPath, autoPollSeconds, handoutLinks, playbackMode, published, pinned, ...fields } = input;
    const parsed = parseShareUrl(shareUrl, provider);
    const config = {
      provider, shareUrl: parsed.shareUrl, extractCode: extractCode || parsed.password || undefined,
      folderPath: normalizeFolder(folderPath),
    };
    const handouts = handoutLinks.map(link => this.adapters[link.provider].transferLink(link));
    if (new Set(handouts.map(link => link.provider)).size !== handouts.length) throw new ApiError(400, '讲义网盘重复');
    const sourceId = randomUUID();
    const directory = await this.adapters[provider].listFiles(config, demoFiles(fields, sourceId));
    const entry = newEntry(fields, config, directory, handouts, {
      id: randomUUID(), sourceId, updatedAt: new Date().toISOString(), pollSeconds: autoPollSeconds, views: 0,
    });
    if (playbackMode) entry.course.playbackMode = playbackMode;
    if (published !== undefined) entry.course.published = published;
    if (pinned !== undefined) entry.course.pinned = pinned;
    const { task, source } = entry;
    const course = publicCourse(entry);
    const firstId = course.episodes[0]?.id ?? '';
    const pending = { ...task, status: 'parsing', progress: 75, detail: '已读取分享目录，正在保存选集与播放索引' };
    this.indexing.set(task.id, pending);
    this.hub.progress(pending, firstId);
    try {
      await this.store.update(db => { db.catalog.unshift(entry); });
    } catch (error) {
      this.hub.progress({ ...pending, status: 'error', detail: '未能保存课程，请重试' }, firstId);
      throw error;
    } finally {
      this.indexing.delete(task.id);
    }
    this.hub.progress(task, firstId);
    this.notify(entry, `新建课程《${course.title}》，共 ${source.fileCount} 集`);
    return { source, course, task };
  }

  async sync(id: string, changes: SourceChanges = {}, background = false) {
    bySource(this.store.data, id);
    // Serialize probes per source, without blocking notes or other courses on a network request.
    const previous = this.running.get(id) ?? Promise.resolve();
    const work = previous.catch(() => {}).then(() => this.probe(id, changes, background));
    this.running.set(id, work);
    try {
      return await work;
    } finally {
      if (this.running.get(id) === work) this.running.delete(id);
    }
  }

  private async probe(id: string, changes: SourceChanges, background: boolean) {
    const entry = bySource(this.store.data, id);
    const { source, course } = entry;
    const { provider, password, shareUrl } = parseShareUrl(changes.shareUrl ?? source.shareUrl, changes.provider);
    const code = changes.extractCode ?? (shareUrl === source.shareUrl ? source.extractCode : password);
    const config = {
      provider, shareUrl, extractCode: code || undefined, folderPath: normalizeFolder(changes.folderPath ?? source.folderPath),
    };
    const sameDirectory = source.shareUrl === shareUrl && source.folderPath === config.folderPath;
    let directory: Directory;
    try {
      const fallback = sameDirectory || source.liveMode === 'demo_fallback' ? entry.files : demoFiles(course, id);
      directory = await this.adapters[provider].listFiles(config, fallback);
    } catch (error) {
      if (sameDirectory && config.extractCode === source.extractCode) {
        const isExpired = error instanceof ApiError && error.status === 410;
        if (isExpired) {
          await this.autoPurgeExpiredShareUrl(source.shareUrl, error.message);
        } else {
          // During background polling, avoid falsely marking valid live shares as "error" just because OpenList has no mount yet
          if (background && this.adapters[provider]?.checkShareAlive) {
            try {
              const aliveRes = await this.adapters[provider].checkShareAlive!(config);
              if (!aliveRes.alive) {
                await this.autoPurgeExpiredShareUrl(source.shareUrl, aliveRes.reason || '网盘分享链接已失效或已被取消');
                throw error;
              }
              // Share link is still alive — skip stamping a false error status
              throw error;
            } catch (checkErr) {
              if (checkErr === error) throw error;
            }
          }
          const nextErr = error instanceof ApiError ? error.message : '网盘目录读取失败';
          if (!(background && source.syncStatus === 'error' && source.errorMessage === nextErr)) {
            await this.store.update(db => {
              const failed = bySource(db, id).source;
              failed.syncStatus = 'error';
              failed.errorMessage = nextErr;
            });
          }
        }
      }
      throw error;
    }
    if (directory.liveMode === 'live_share' && sameDirectory) {
      directory.files.push(...entry.files.filter(file => file.simulated));
    }
    if (changes.simulateNewEpisodeTitle) {
      const added = simulatedFile(course, directory.files.length + 1, changes.simulateNewEpisodeTitle);
      if (!directory.files.some(file => file.id === added.id)) directory.files = [...directory.files, added];
    }
    const hash = fingerprint(config, directory);
    const changed = hash !== source.fingerprint;
    const changeSummary = changed ? describe(entry, config, directory) : '目录指纹一致';
    const interval = changes.autoPollSeconds ?? source.autoPollSeconds;
    this.nextPoll.set(id, Date.now() + interval * 1000);
    if (background && !changed && source.syncStatus === 'synced') {
      return { source, course: publicCourse(entry), changed, changeSummary };
    }
    const updatedAt = new Date().toISOString();
    const saved = await this.store.update(db => {
      const current = bySource(db, id);
      current.source = {
        ...config, id, fingerprint: hash, autoPollSeconds: interval, fileCount: directory.files.length,
        lastSyncedAt: updatedAt, liveMode: directory.liveMode, syncStatus: changed ? 'changed' : 'synced',
      };
      if (changed) {
        current.files = directory.files;
        const rootShared = (current.handoutCatalog ?? []).filter(doc => !doc.relativeFolder);
        if (directory.handoutFiles && directory.handoutFiles.length > 0) {
          current.handoutCatalog = [...directory.handoutFiles, ...rootShared];
        }
        reconcileEpisodes(current.course, directory, current.handouts, config, rootShared);
        refreshReferences(current, db.accounts);
        current.course.updatedAt = updatedAt;
        current.task.provider = config.provider;
        current.task.detail = `已索引 ${directory.files.length} 个视频，${changeSummary}`;
      }
      return current;
    });
    if (changed) this.notify(saved, changeSummary);
    return { source: saved.source, course: publicCourse(saved), changed, changeSummary };
  }

  private notify(entry: CatalogEntry, changeSummary: string) {
    const { source, course } = entry;
    this.hub.broadcast('share_updated', {
      sourceId: source.id, courseId: course.id, provider: source.provider, shareUrl: source.shareUrl,
      changeSummary, updatedAt: course.updatedAt, course: publicCourse(entry),
    });
  }
}
