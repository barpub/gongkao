import { z } from 'zod';
import { providers } from './adapters/share.js';

const exams = ['国考', '省考', '事业编', '选调生', '三支一扶', '军队文职'] as const;
export const provider = z.enum(providers);
export const subject = z.enum(['xingce', 'shenlun']);
export const tag = z.enum(['个人讲解', '答题思路', '高频坑点', '速记口诀']);
export const text = z.string().trim().min(1).max(200).regex(/^[^\x00-\x1f]+$/);
export const longText = z.string().trim().min(1).max(20_000);
export const seconds = z.number().min(0).max(31_536_000);
export const reference = z.object({ courseId: text, episodeId: text });
const shareUrl = z.string().trim().min(1).max(2048);
const extractCode = z.string().trim().max(64).optional();
const folderPath = z.string().trim().max(1024);
const autoPollSeconds = z.int().min(1).max(86400);

export const playbackMode = z.enum(['baidu_m3u8', 'share_redirect', 'direct_url', 'proxy_stream']);
export const baiduM3u8Quality = z.enum(['M3U8_AUTO_360', 'M3U8_AUTO_480', 'M3U8_AUTO_720', 'M3U8_AUTO_1080', 'M3U8_FLV_264_480']);

export const cloudConfigPatch = z.strictObject({
  openlistBaseUrl: z.string().trim().max(512).optional(),
  openlistToken: z.string().trim().max(1024).optional(),
  openlistRoot: z.string().trim().max(512).optional(),
  openlistPassword: z.string().trim().max(256).optional(),
  openlistUse302: z.boolean().optional(),
  baiduCookie: z.string().trim().max(16_000).optional(),
  quarkCookie: z.string().trim().max(16_000).optional(),
  ucCookie: z.string().trim().max(16_000).optional(),
  aliyunCookie: z.string().trim().max(16_000).optional(),
  aliyunAccessToken: z.string().trim().max(4096).optional(),
  pan123Cookie: z.string().trim().max(16_000).optional(),
  pan123AccessToken: z.string().trim().max(4096).optional(),
  activeProvider: provider.optional(),
  enabledProviders: z.array(provider).max(5).optional(),
  baiduM3u8Quality: baiduM3u8Quality.optional(),
  baiduPublicList: z.boolean().optional(),
  defaultPlaybackMode: playbackMode.optional(),
  streamOrigin: z.string().trim().max(256).optional(),
  applyModeToAll: z.boolean().optional(),
});

export const shareGroupReplace = z.strictObject({
  oldShareUrl: shareUrl,
  newShareUrl: shareUrl,
  provider: provider.optional(),
  extractCode,
});

export const shareGroupDelete = z.strictObject({
  shareUrl: shareUrl.optional(),
  mode: z.enum(['demo_fallback', 'error']).optional(),
  courseIds: z.array(text).max(500).optional(),
});

export const shareGroupCheck = z.strictObject({
  shareUrl: shareUrl.optional(),
  autoHideInvalid: z.boolean().optional(),
  autoDeleteInvalid: z.boolean().optional(),
});

export const smartImportInput = z.strictObject({
  rawText: z.string().trim().min(5).max(4000),
  playbackMode: playbackMode.optional(),
});

export const paperControl = z.strictObject({
  published: z.boolean().optional(),
  pinned: z.boolean().optional(),
  title: text.optional(),
  examCategory: z.enum(exams).optional(),
  subjectLabel: text.optional(),
});

export const newSource = z.object({
  title: text, examCategory: z.enum(exams), module: text, teacher: text, subject, subjectLabel: text,
  provider, shareUrl, extractCode, folderPath: folderPath.default('/'), autoPollSeconds: autoPollSeconds.default(30),
  playbackMode: playbackMode.optional(),
  published: z.boolean().optional(),
  pinned: z.boolean().optional(),
  handoutLinks: z.array(z.object({ provider, url: shareUrl, extractCode })).max(5).default([]),
});
export const editSource = z.strictObject({
  provider: provider.optional(), shareUrl: shareUrl.optional(), extractCode, folderPath: folderPath.optional(),
  autoPollSeconds: autoPollSeconds.optional(), simulateNewEpisodeTitle: text.optional(),
});
export const courseControl = z.strictObject({
  published: z.boolean().optional(),
  pinned: z.boolean().optional(),
  playbackMode: playbackMode.optional(),
  title: text.optional(),
  examCategory: z.enum(exams).optional(),
  module: text.optional(),
  teacher: text.optional(),
});
export const analyticsEvent = z.object({
  type: z.enum(['video_play', 'share_open', 'handout_transfer', 'note_transfer']),
  courseId: text,
  episodeId: text.optional(),
  provider: z.string().trim().max(32).optional(),
});
export const siteVisitInput = z.object({
  visitorId: z.string().trim().min(6).max(128).optional(),
});
export const siteAnnouncementPatch = z.strictObject({
  enabled: z.boolean().optional(),
  title: z.string().trim().min(1).max(80).optional(),
  content: z.string().trim().max(2000).optional(),
  showMetrics: z.boolean().optional(),
});

const option = z.object({ key: z.enum(['A', 'B', 'C', 'D']), text: longText });
export const options = z.array(option).length(4).refine(values => new Set(values.map(o => o.key)).size === values.length);
const strings = z.array(longText).max(200);
const question = z.object({
  id: z.int().positive(), type: subject, module: text, source: z.string().trim().min(1).max(1000),
  startSec: seconds, endSec: seconds, stem: longText, options: options.optional(), correct: text.optional(),
  analysis: z.string().max(20000).optional(), scoreBadge: text.optional(), requirement: longText.optional(),
  keyPoints: strings.optional(), anchors: z.array(z.object({ label: text, timeSec: seconds })).max(200),
  slideTitle: longText.optional(), slideBoard: strings.optional(), slideTip: longText.optional(), subtitle: longText.optional(),
}).refine(q => q.startSec < q.endSec, '题目结束时间必须大于起始时间')
  .refine(q => q.type !== 'xingce' || (q.options && q.options.some(opt => opt.key === q.correct)), '行测需提供四个选项和有效答案');
const material = z.object({ id: text, title: text, fullTitle: text, paragraphs: strings.min(1) });
export const calibration = z.object({
  questions: z.array(question).max(500).refine(qs => new Set(qs.map(q => q.id)).size === qs.length, '题号重复'),
  materials: z.array(material).max(100).refine(ms => new Set(ms.map(m => m.id)).size === ms.length, '资料编号重复').optional(),
});

const queryString = z.string().trim().max(1024).optional();

export function queryText(value: unknown): string {
  return queryString.parse(value) ?? '';
}

export function matches(search: string, ...values: (string | undefined)[]): boolean {
  const needle = search.toLowerCase();
  return !needle || values.some(value => value?.toLowerCase().includes(needle));
}
