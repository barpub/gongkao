import { randomUUID } from 'node:crypto';
import { fingerprint, providerInfo, providers, type Directory, type SourceConfig } from './adapters/share.js';
import { multipleChoice } from './content/xingce.js';
import { writtenPaper } from './content/shenlun.js';
import { matchHandoutsToEpisodes } from './handout-matcher.js';
import { sha256, type Account, type CatalogEntry, type RemoteFile } from './model.js';
import type { Course, Episode, HandoutLink, ShareSource } from './types.js';

export type CourseFields = Pick<Course, 'title' | 'examCategory' | 'subject' | 'subjectLabel' | 'module' | 'teacher'>;

export function demoFiles(course: CourseFields, key: string, titles?: string[]): RemoteFile[] {
  const topics = titles ?? (course.subject === 'shenlun'
    ? [`${course.module} · 整卷审题与材料梳理`, '逐题精讲与答案复盘']
    : [`${course.module} · 核心考法`, `${course.module} · 限时训练`, '易错题复盘与解题技巧']);
  return topics.map((topic, i) => ({
    id: sha256(`${key}:${i}`).slice(0, 24),
    name: `${String(i + 1).padStart(2, '0')} ${topic.replace(/[\\/]/g, '／')}.mp4`,
    size: (512 + 47 * i) * 1024 * 1024, durationSec: (course.subject === 'shenlun' ? 4200 : 2160) + i * 120,
    modifiedAt: new Date(Date.now() - (topics.length - i) * 3600_000).toISOString(),
  }));
}

export function simulatedFile(course: CourseFields, position: number, title: string): RemoteFile {
  const name = title.replace(/[\\/]/g, '／').replace(/\.mp4$/i, '');
  return {
    id: `simulation-${sha256(name).slice(0, 24)}`, simulated: true,
    name: `${String(position).padStart(2, '0')} ${name}.mp4`, size: 512 * 1024 * 1024,
    durationSec: course.subject === 'shenlun' ? 4200 : 2160,
    modifiedAt: new Date().toISOString(),
  };
}

function makeLinks(
  courseId: string,
  episodeId: string,
  handouts: HandoutLink[],
  overrideProvider?: { provider: SourceConfig['provider']; url: string; extractCode?: string },
): HandoutLink[] {
  const path = `/api/courses/${courseId}/episodes/${episodeId}/handout`;
  const links: HandoutLink[] = providers.map(provider => {
    if (overrideProvider && overrideProvider.provider === provider) {
      return {
        provider,
        label: providerInfo[provider].label,
        url: overrideProvider.url,
        extractCode: overrideProvider.extractCode,
      };
    }
    return handouts.find(link => link.provider === provider) ?? {
      provider, label: providerInfo[provider].label, url: `${path}?provider=${provider}`,
    };
  });
  links.push({ provider: 'local', label: '本地 PDF', url: path });
  return links;
}

export function reconcileEpisodes(
  course: CatalogEntry['course'],
  directory: Directory,
  handouts: HandoutLink[],
  sourceConfig?: SourceConfig,
  sharedRootHandouts: RemoteFile[] = [],
) {
  const old = new Map(course.episodes.map(ep => [ep.remoteFileId, ep]));
  const matchedHandouts = sourceConfig && ((directory.handoutFiles?.length ?? 0) > 0 || sharedRootHandouts.length > 0)
    ? matchHandoutsToEpisodes(directory.files, directory.handoutFiles ?? [], sharedRootHandouts, sourceConfig)
    : undefined;

  course.episodes = directory.files.map((file, index): Episode => {
    const existing = old.get(file.id);
    const demo = directory.liveMode === 'demo_fallback' || file.simulated;
    const id = existing?.id ?? `${course.id}-${sha256(file.id).slice(0, 16)}`;
    const code = `P${index + 1}`;
    const base = file.name.replace(/(?:\.(?:mp4|m4v|webm|mov|mkv|flv|ts|avi|wmv))+$/i, '');
    let title = demo ? base.replace(/^\d+ /, '') : base;
    if (!demo && file.relativeFolder) {
      const leafFolder = file.relativeFolder.split('/').filter(Boolean).pop() || '';
      const cleanFolder = leafFolder.replace(/(\.mp4)+$/i, '');
      // Avoid duplicating when per-episode subfolder has the exact same name as the video file (e.g. 360全程班)
      if (cleanFolder && !base.includes(cleanFolder) && !cleanFolder.includes(base)) {
        const shortFolder = cleanFolder.replace(/^(?:\d+[._、\s-]+|\{\d+\}--)/, '').trim();
        if (shortFolder && !base.includes(shortFolder)) {
          title = `【${shortFolder}】${base}`;
        }
      }
    }
    const durationSec = file.durationSec ?? existing?.durationSec ?? (demo ? 2400 : 0);
    const matched = matchedHandouts?.get(file.id);
    const providerOverride = matched?.primaryTransferUrl && sourceConfig
      ? { provider: sourceConfig.provider, url: matched.primaryTransferUrl, extractCode: sourceConfig.extractCode }
      : undefined;
    // For multi-subject bundles (e.g. 六合一 / 全家桶 / 系统班), infer Shenlun mode per episode when applicable.
    const epPathContext = `${file.relativeFolder || ''} ${title}`;
    const epSubject = !demo && /(申论|综合应用|综应)/.test(epPathContext) && !/(行测|言语|判断|数量|资料|常识|政治理论|科推)/.test(title)
      ? 'shenlun'
      : course.subject;
    const epSubjectLabel = epSubject === 'shenlun'
      ? (/综应|综合应用/.test(epPathContext) ? '综应' : '申论')
      : course.subjectLabel;
    const fixed = {
      id, code, title, durationSec, remoteFileId: file.id, remoteFileName: file.name,
      handoutFileName: matched?.primaryName ?? `${code} ${title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 90)} - 空白讲义.pdf`,
      handoutLinks: makeLinks(course.id, id, handouts, providerOverride),
      ...(matched ? { handoutMeta: matched.meta, handoutFiles: matched.files } : {}),
    };
    // A rename or a move in the playlist must retain the episode ID and the editor's questions.
    if (existing) return { ...existing, ...fixed };
    const { module } = course;
    const source = `${course.examCategory}${epSubjectLabel} · ${title}（原创模拟）`;
    let content: Pick<Episode, 'questions' | 'materials'> = { questions: [] };
    if (demo) {
      content = epSubject === 'shenlun' ? writtenPaper(epSubjectLabel === '综应', source, durationSec, title)
        : { questions: multipleChoice(module, source, durationSec, index) };
    }
    return {
      ...fixed, ...content, subject: epSubject, subjectLabel: epSubjectLabel, parseStatus: demo ? 'done' : 'idle', parseProgress: demo ? 100 : 0,
      handoutMeta: matched?.meta ?? handoutMeta(content),
    };
  });
  course.isSeries = course.episodes.length > 1;
}

export function refreshReferences({ course, source }: CatalogEntry, accounts: Account[]) {
  const episodes = new Map(course.episodes.map(ep => [ep.id, ep]));
  for (const { history, notes, wrongbook } of accounts) {
    for (const record of [...history, ...notes, ...wrongbook]) {
      if (record.courseId !== course.id) continue;
      const episode = episodes.get(record.episodeId);
      // Preserve the user's snapshot of a removed lesson for backups and review.
      if (!episode) continue;
      record.episodeCode = episode.code;
      if ('episodeTitle' in record) record.episodeTitle = episode.title;
      if ('shareUrl' in record) record.shareUrl = source.shareUrl;
      if ('providerLabel' in record) {
        record.providerLabel = providerInfo[source.provider].label;
        if (episode.durationSec > 0) {
          record.durationSec = episode.durationSec;
          record.currentSec = Math.min(record.currentSec, episode.durationSec);
        }
      }
    }
  }
}

export function handoutMeta(episode: Pick<Episode, 'questions' | 'materials'>) {
  const materials = episode.materials?.length ? ` · ${episode.materials.length} 篇材料` : '';
  return `PDF · ${episode.questions.length} 题${materials} · 空白作答版`;
}

export function newEntry(
  courseFields: CourseFields,
  sourceConfig: SourceConfig,
  directory: Directory,
  handouts: HandoutLink[],
  options: { id: string; sourceId: string; updatedAt: string; views: number; pollSeconds: number; sharedRootHandouts?: RemoteFile[] },
): CatalogEntry {
  const { id, sourceId, updatedAt, views, pollSeconds, sharedRootHandouts = [] } = options;
  const source: ShareSource = {
    ...sourceConfig, id: sourceId, fingerprint: fingerprint(sourceConfig, directory), lastSyncedAt: updatedAt,
    syncStatus: 'synced', fileCount: directory.files.length, autoPollSeconds: pollSeconds, liveMode: directory.liveMode,
  };
  const course: CatalogEntry['course'] = {
    ...courseFields, id, updatedAt, views, shareSourceId: source.id, isSeries: false, episodes: [],
    coverGradient: courseFields.subject === 'xingce' ? 'from-[#1D2B45] to-[#111827]' : 'from-[#161B26] via-[#121620] to-[#0D1017]',
  };
  reconcileEpisodes(course, directory, handouts, sourceConfig, sharedRootHandouts);
  const handoutCount = (directory.handoutFiles?.length ?? 0) + sharedRootHandouts.length;
  const detail = directory.liveMode === 'demo_fallback'
    ? '已生成演示题目与时间轴'
    : handoutCount > 0
      ? `已匹配 ${handoutCount} 份配套讲义并建立播放索引`
      : '已建立播放索引，题目待校准';
  return {
    course, source, files: directory.files, handouts,
    ...(handoutCount > 0 ? { handoutCatalog: [...(directory.handoutFiles ?? []), ...sharedRootHandouts] } : {}),
    task: {
      id: randomUUID(), courseId: id, courseTitle: course.title, provider: source.provider, subject: course.subject,
      progress: 100, status: 'done', detail: `已识别 ${source.fileCount} 个视频，${detail}`, createdAt: updatedAt,
    },
  };
}
