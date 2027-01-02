export type ExamCategory = '国考' | '省考' | '事业编' | '选调生' | '三支一扶' | '军队文职';
export type SubjectMode = 'xingce' | 'shenlun';
export type CloudProvider = 'baidu' | 'quark' | 'uc' | 'aliyun' | '123pan';
export type NoteTag = '个人讲解' | '答题思路' | '高频坑点' | '速记口诀';
export type PlaybackMode = 'baidu_m3u8' | 'share_redirect' | 'direct_url' | 'proxy_stream';
export type BaiduM3u8Quality = 'M3U8_AUTO_360' | 'M3U8_AUTO_480' | 'M3U8_AUTO_720' | 'M3U8_AUTO_1080' | 'M3U8_FLV_264_480';

export const CLOUD_PROVIDER_META: Record<CloudProvider, { label: string; color: string; short: string }> = {
  baidu: { label: '百度网盘', color: '#3B82F6', short: '百度' },
  quark: { label: '夸克网盘', color: '#00AEEC', short: '夸克' },
  uc: { label: 'UC网盘', color: '#F97316', short: 'UC' },
  aliyun: { label: '阿里云盘', color: '#8B5CF6', short: '阿里' },
  '123pan': { label: '123云盘', color: '#10B981', short: '123' },
};

export interface HandoutLink {
  provider: CloudProvider | 'local';
  label: string;
  url: string;
  extractCode?: string;
}

export interface EpisodeHandoutFile {
  id: string;
  name: string;
  size: number;
  folderPath?: string;
  matchReason?: string;
  transferUrl?: string;
}

export interface ShareSource {
  id: string;
  provider: CloudProvider;
  shareUrl: string;
  extractCode?: string;
  folderPath: string;
  fingerprint: string;
  lastSyncedAt: string;
  syncStatus: 'synced' | 'syncing' | 'changed' | 'error';
  fileCount: number;
  autoPollSeconds: number;
  liveMode: 'live_share' | 'demo_fallback';
  errorMessage?: string;
}

export interface QuestionAnchor {
  label: string;
  timeSec: number;
}

export interface QuestionOption {
  key: 'A' | 'B' | 'C' | 'D';
  text: string;
}

export interface CourseQuestion {
  id: number;
  type: SubjectMode;
  module: string;
  source: string;
  startSec: number;
  endSec: number;
  stem: string;
  options?: QuestionOption[];
  correct?: string;
  analysis?: string;
  scoreBadge?: string;
  requirement?: string;
  keyPoints?: string[];
  anchors: QuestionAnchor[];
  slideTitle?: string;
  slideBoard?: string[];
  slideTip?: string;
  subtitle?: string;
}

export interface ShenlunMaterialPage {
  id: string;
  title: string;
  fullTitle: string;
  paragraphs: string[];
}

export interface EpisodeQuestionBankRef {
  schema: 'kaogong-questions/v1';
  storage: 'openlist' | 'baidu_pcs' | 'local';
  remotePath: string;
  openlistUrl?: string;
  sourceHandoutName: string;
  parseMode: 'xingce_mcq' | 'shenlun_paper' | 'topic_cards';
  questionCount: number;
  materialCount: number;
  updatedAt: string;
}

export interface Episode {
  id: string;
  code: string;
  title: string;
  subject: SubjectMode;
  subjectLabel: string;
  durationSec: number;
  remoteFileId: string;
  remoteFileName: string;
  parseStatus: 'done' | 'parsing' | 'idle';
  parseProgress: number;
  handoutFileName: string;
  handoutMeta: string;
  handoutLinks: HandoutLink[];
  handoutFiles?: EpisodeHandoutFile[];
  questionBankRef?: EpisodeQuestionBankRef;
  questions: CourseQuestion[];
  materials?: ShenlunMaterialPage[];
}

export interface Course {
  id: string;
  title: string;
  examCategory: ExamCategory;
  subject: SubjectMode;
  subjectLabel: string;
  module: string;
  isSeries: boolean;
  teacher: string;
  views: number;
  updatedAt: string;
  coverGradient: string;
  shareSourceId: string;
  shareSource?: ShareSource;
  published?: boolean;
  pinned?: boolean;
  playbackMode?: PlaybackMode;
  episodeCount?: number;
  questionCount?: number;
  episodes: Episode[];
}

export type CourseCard = Pick<Course,
  'id' | 'title' | 'examCategory' | 'subject' | 'subjectLabel' | 'module' | 'isSeries' | 'teacher' | 'views' | 'updatedAt' | 'coverGradient'
> & {
  episodeCount: number;
  questionCount: number;
  firstEpisode?: Pick<Episode, 'id' | 'durationSec' | 'handoutFileName'>;
  shareSource: Pick<ShareSource, 'provider' | 'shareUrl' | 'folderPath'>;
};

export type PlaylistEpisode = Pick<Episode, 'id' | 'code' | 'title' | 'durationSec' | 'handoutFileName'> & {
  questionCount: number;
};

export type PlayerCourse = Omit<Course, 'episodes'> & { episodes: PlaylistEpisode[] };

export interface StudyAnswer {
  courseId: string;
  episodeId: string;
  questionId: number;
  answer: string;
  updatedAt: string;
}

export interface ClientDownload {
  platform: 'android-arm64' | 'android-arm' | 'linux-x64';
  url: string;
  size: number;
  version?: string;
  buildNumber?: number;
  sha256?: string;
}

export interface StreamQualityOption {
  id: BaiduM3u8Quality;
  label: string;
  shortLabel: string;
  width?: number;
  height?: number;
  format: 'hls' | 'mp4';
  streamUrl: string;
}

export interface StreamInfo {
  mode: 'hls_m3u8' | 'proxy_stream' | 'direct_url' | 'share_redirect' | 'demo_canvas';
  streamUrl: string;
  fallbackProxyStreamUrl?: string;
  hdMp4StreamUrl?: string;
  actualQuality?: BaiduM3u8Quality;
  availableQualities?: StreamQualityOption[];
  shareDeepUrl?: string;
  extractCode?: string;
  provider: CloudProvider;
  shareUrl: string;
  resolvedAt: string;
  expiresInSec: number;
  remoteFileName: string;
  note: string;
}

export interface UserProfile {
  id: string;
  phone: string;
  nickname: string;
  examGoal: string;
  studyDays: number;
  studyHours: number;
  wechatBound: boolean;
  wechatName?: string;
  autoSync: boolean;
}

export interface WatchHistoryItem {
  id: string;
  courseId: string;
  episodeId: string;
  episodeCode: string;
  episodeTitle: string;
  courseTitle: string;
  subject: SubjectMode;
  subjectLabel: string;
  providerLabel: string;
  currentSec: number;
  durationSec: number;
  lastQuestionLabel: string;
  handoutSaved: boolean;
  watchedAt: string;
}

export interface ExamNote {
  id: string;
  courseId: string;
  episodeId: string;
  episodeCode: string;
  episodeTitle: string;
  subject: SubjectMode;
  shareUrl: string;
  timestampSec: number;
  questionId: number;
  tag: NoteTag;
  content: string;
  updatedAt: string;
}

export interface WrongQuestionItem {
  id: string;
  courseId: string;
  episodeId: string;
  courseTitle: string;
  episodeCode: string;
  subject: SubjectMode;
  subjectLabel: string;
  module: string;
  source: string;
  videoTimeSec: number;
  stem: string;
  options?: QuestionOption[];
  wrongPick?: string;
  correct: string;
  analysis: string;
  note?: string;
  mastered: boolean;
  createdAt: string;
}

export interface ParseTask {
  id: string;
  courseId: string;
  courseTitle: string;
  provider: CloudProvider;
  subject: SubjectMode;
  progress: number;
  status: string;
  detail: string;
  createdAt: string;
}

export interface ShareUpdatedEvent {
  sourceId: string;
  courseId: string;
  provider: CloudProvider;
  shareUrl: string;
  changeSummary: string;
  updatedAt: string;
  course?: Course;
}

export interface AnalyticsDailyPoint {
  date: string;
  videoClicks: number;
  handoutTransfers: number;
  noteTransfers: number;
}

export interface AnalyticsCourseStat {
  courseId: string;
  courseTitle: string;
  examCategory: string;
  videoClicks: number;
  handoutTransfers: number;
  conversionRate: number;
}

export interface AnalyticsRecentEvent {
  id: string;
  type: 'video_play' | 'share_open' | 'handout_transfer' | 'note_transfer';
  courseId: string;
  courseTitle: string;
  episodeId?: string;
  episodeCode?: string;
  episodeTitle?: string;
  provider?: string;
  createdAt: string;
}

export interface OpenlistStorageItem {
  id: number;
  mountPath: string;
  driver: string;
  status: string;
  disabled: boolean;
  remark: string;
}

export interface EmbeddedOpenlistStatus {
  enabled: boolean;
  installed: boolean;
  running: boolean;
  pid?: number;
  port: number;
  url: string;
  adminUsername: string;
  storages: OpenlistStorageItem[];
  drivers?: string[];
  lastError?: string;
}

export interface ShareLinkGroup {
  key: string;
  provider: CloudProvider;
  shareUrl: string;
  extractCode?: string;
  liveMode: 'live_share' | 'demo_fallback';
  courseCount: number;
  episodeCount: number;
  publishedCount: number;
  errorCount: number;
  lastSyncedAt: string;
  sampleTitles: string[];
  courseIds: string[];
  sourceIds: string[];
  errorMessage?: string;
}

export interface ExamPaperFile {
  id: string;
  name: string;
  size: number;
  folderPath?: string;
  ext: string;
  transferUrl: string;
  modifiedAt: string;
}

export interface ExamPaperCollection {
  id: string;
  title: string;
  institution: string;
  year: string;
  examCategory: ExamCategory;
  subjectLabel: string;
  provider: CloudProvider;
  shareUrl: string;
  extractCode?: string;
  folderPath: string;
  fileCount: number;
  files: ExamPaperFile[];
  published?: boolean;
  pinned?: boolean;
  updatedAt: string;
}

export interface ProviderConfigStatus {
  provider: CloudProvider;
  configured: boolean;
  preview: string;
  viaOpenlist: boolean;
  mountCount: number;
}

export interface CloudConfigView {
  openlistBaseUrl: string;
  openlistRoot: string;
  hasOpenlistToken: boolean;
  hasOpenlistPassword: boolean;
  openlistUse302: boolean;
  hasBaiduCookie: boolean;
  baiduCookiePreview: string;
  baiduM3u8Quality: BaiduM3u8Quality;
  baiduPublicList: boolean;
  defaultPlaybackMode: PlaybackMode;
  streamOrigin?: string;
  activeProvider: CloudProvider;
  enabledProviders: CloudProvider[];
  providers: ProviderConfigStatus[];
  lastAuthError?: string;
  updatedAt?: string;
}

export interface AnalyticsSummary {
  totals: {
    videoClicks: number;
    shareRedirects: number;
    handoutTransfers: number;
    noteTransfers: number;
    totalVisitors: number;
    totalTrafficBytes: number;
    conversionRate: number;
    onlineClients: number;
    publishedCourses: number;
    totalCourses: number;
    totalEpisodes: number;
  };
  daily: AnalyticsDailyPoint[];
  byProvider: Record<string, number>;
  topCourses: AnalyticsCourseStat[];
  recentEvents: AnalyticsRecentEvent[];
}

export interface SiteAnnouncement {
  enabled: boolean;
  title: string;
  content: string;
  showMetrics: boolean;
  updatedAt?: string;
}

export interface PublicSiteStats {
  totalVisitors: number;
  onlineUsers: number;
  totalTransfers: number;
  totalTrafficBytes: number;
  updatedAt: string;
}

export interface SiteOverviewResponse {
  downloads?: ClientDownload[];
  announcement: SiteAnnouncement;
  stats: PublicSiteStats;
}

export interface FacetCount {
  label: string;
  count: number;
}

export interface PaperFileIndexItem {
  id: string;
  collectionId: string;
  collectionTitle: string;
  name: string;
  ext: string;
  size: number;
  examType: string;
  region: string;
  year: string;
  provider: CloudProvider;
  shareUrl: string;
  extractCode?: string;
  transferUrl: string;
  folderPath: string;
}

export interface PaperFilesResponse {
  items: PaperFileIndexItem[];
  total: number;
  page: number;
  pageSize: number;
  facets: {
    examTypes: FacetCount[];
    regions: FacetCount[];
    years: FacetCount[];
  };
}

export interface HandoutLibraryItem {
  id: string;
  name: string;
  ext: string;
  size: number;
  institution: string;
  examCategory: string;
  subjectLabel: string;
  courseId?: string;
  courseTitle: string;
  relativeFolder: string;
  fullPath: string;
  provider: CloudProvider;
  shareUrl: string;
  extractCode?: string;
  transferUrl: string;
}

export interface HandoutLibraryCourseFacet {
  id: string;
  title: string;
  institution: string;
  examCategory: string;
  hasVideo: boolean;
  count: number;
}

export interface HandoutLibraryResponse {
  items: HandoutLibraryItem[];
  total: number;
  page: number;
  pageSize: number;
  facets: {
    institutions: FacetCount[];
    examCategories: FacetCount[];
    subjects: FacetCount[];
    courses: HandoutLibraryCourseFacet[];
  };
}

export interface NearbyHandoutItem {
  id: string;
  name: string;
  ext: string;
  size: number;
  relativeFolder: string;
  fullPath: string;
  transferUrl: string;
  score: number;
}

export interface NearbyHandoutGroup {
  relation: 'same_dir' | 'child_dir' | 'sibling_dir' | 'ancestor_dir' | 'course_other';
  label: string;
  items: NearbyHandoutItem[];
}

export interface NearbyHandoutsResponse {
  courseId: string;
  episodeId: string;
  episodeTitle: string;
  videoFileName: string;
  videoDir: string;
  videoRelativeDir: string;
  provider: CloudProvider;
  shareUrl: string;
  extractCode?: string;
  videoTransferUrl: string;
  courseTransferUrl: string;
  groups: NearbyHandoutGroup[];
  totalHandouts: number;
}

export type FeedbackCategory =
  | 'wrong_answer'
  | 'ocr_typo'
  | 'wrong_timestamp'
  | 'missing_questions'
  | 'playback_other';

export interface FeedbackItem {
  id: string;
  courseId: string;
  courseTitle: string;
  episodeId: string;
  episodeTitle: string;
  questionId?: number;
  videoTimeSec?: number;
  category: FeedbackCategory;
  categoryLabel: string;
  detail: string;
  reporter?: string;
  status: 'pending' | 'resolved';
  adminNote?: string;
  createdAt: string;
  resolvedAt?: string;
}
