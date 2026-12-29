import type {
  AnalyticsSummary,
  BaiduM3u8Quality,
  CloudConfigView,
  CloudProvider,
  Course,
  CourseCard,
  CourseQuestion,
  EmbeddedOpenlistStatus,
  Episode,
  EpisodeQuestionBankRef,
  ExamNote,
  ExamPaperCollection,
  FeedbackCategory,
  FeedbackItem,
  HandoutLibraryResponse,
  NearbyHandoutsResponse,
  NoteTag,
  PaperFilesResponse,
  ParseTask,
  PlaybackMode,
  PlayerCourse,
  PublicSiteStats,
  ShareLinkGroup,
  ShareSource,
  ShareUpdatedEvent,
  ShenlunMaterialPage,
  SiteAnnouncement,
  SiteOverviewResponse,
  StudyAnswer,
  StreamInfo,
  UserProfile,
  WatchHistoryItem,
  WrongQuestionItem,
} from '../types';

const TOKEN_KEY = 'kaogong_auth_token';
let unauthorizedListener: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedListener = handler;
}

export function getAuthToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setAuthToken(token: string | null) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const res = await fetch(path, { ...init, headers });
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try {
      const err = await res.json();
      if (err?.error || err?.message) msg = err.error || err.message;
    } catch {
      // ignore non-json error body
    }
    // H6: Expired or revoked session token must be cleared immediately.
    if (res.status === 401 && token && !path.startsWith('/api/auth/')) {
      setAuthToken(null);
      unauthorizedListener?.();
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

interface CourseFilters {
  exam?: string;
  subject?: string;
  module?: string;
  q?: string;
  seriesOnly?: boolean;
  compact?: boolean;
  sort?: string;
}

function courseListPath(params?: CourseFilters, sp = new URLSearchParams()) {
  if (params?.exam && params.exam !== 'all') sp.set('exam', params.exam);
  if (params?.subject && params.subject !== '全部科目') sp.set('subject', params.subject);
  if (params?.module && params.module !== '全部模块') sp.set('module', params.module);
  if (params?.q) sp.set('q', params.q);
  if (params?.seriesOnly) sp.set('seriesOnly', 'true');
  if (params?.compact) sp.set('compact', 'true');
  if (params?.sort) sp.set('sort', params.sort);
  return sp.size ? '/api/courses?' + sp : '/api/courses';
}

export const api = {
  // Public Cloud Providers (only configured drives, no secrets)
  getCloudProviders() {
    return request<{
      configuredProviders: CloudProvider[];
      shareProviders: CloudProvider[];
      activeProvider: CloudProvider;
    }>('/api/cloud-providers');
  },

  // Auth & User
  getCaptcha() {
    return request<{ captchaId: string; svgDataUrl: string; expiresInSec: number }>('/api/auth/captcha');
  },
  registerAccount(payload: {
    username: string;
    password: string;
    nickname?: string;
    captchaId: string;
    captchaCode: string;
  }) {
    return request<{ token: string; user: UserProfile; isAdmin?: boolean }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  passwordLogin(payload: { username: string; password: string; captchaId: string; captchaCode: string }) {
    return request<{ token: string; user: UserProfile; isAdmin?: boolean }>('/api/auth/password-login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  sendLoginCode(phone: string) {
    return request<{ ok: boolean; demoCode?: string }>('/api/auth/send-code', {
      method: 'POST',
      body: JSON.stringify({ phone }),
    });
  },
  login(phone: string, code: string) {
    return request<{ token: string; user: UserProfile; isAdmin?: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ phone, code }),
    });
  },
  adminLogin(phone: string, password: string) {
    return request<{ token: string; user: UserProfile; isAdmin: boolean }>('/api/auth/admin-login', {
      method: 'POST',
      body: JSON.stringify({ phone, password }),
    });
  },
  logout() {
    return request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
  },
  getMe() {
    return request<{ user: UserProfile; isAdmin?: boolean }>('/api/user/me');
  },
  updateProfile(payload: Partial<Pick<UserProfile, 'nickname' | 'examGoal' | 'autoSync'>>) {
    return request<{ user: UserProfile }>('/api/user/profile', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },
  getUserBackup() {
    return request<Record<string, unknown>>('/api/user/backup');
  },

  // Courses & Zero-Local-Storage Streaming
  listCourses(params?: CourseFilters) {
    return request<{ items: Course[]; total: number }>(courseListPath(params));
  },
  listCourseCards(params: CourseFilters & {
    collection: string; year: string; limit: number | 'all'; offset: number; order: string;
  }, signal?: AbortSignal) {
    const query = new URLSearchParams({
      view: 'home', collection: params.collection, year: params.year, limit: String(params.limit),
    });
    if (params.offset) {
      query.set('offset', String(params.offset));
      query.set('order', params.order);
    }
    return request<{
      items: CourseCard[]; total: number; order: string; start: number;
      collections: { name: string; count: number }[];
    }>(courseListPath(params, query), { signal });
  },
  getPlayerCourse(courseId: string, episodeId?: string | null, signal?: AbortSignal) {
    const query = new URLSearchParams({ view: 'player' });
    if (episodeId) query.set('episodeId', episodeId);
    return request<{ course: PlayerCourse; episode?: Episode; resumeSec: number }>('/api/courses/' + encodeURIComponent(courseId) + '?' + query, { signal });
  },
  getEpisode(courseId: string, episodeId: string, signal?: AbortSignal) {
    return request<{ episode: Episode }>('/api/courses/' + encodeURIComponent(courseId) + '/episodes/' + encodeURIComponent(episodeId), { signal });
  },
  getCourse(courseId: string) {
    return request<{ course: Course }>(`/api/courses/${encodeURIComponent(courseId)}`);
  },
  listPapers(params?: { exam?: string; provider?: string; year?: string; q?: string; compact?: boolean }) {
    const sp = new URLSearchParams();
    if (params?.exam && params.exam !== 'all') sp.set('exam', params.exam);
    if (params?.provider && params.provider !== 'all') sp.set('provider', params.provider);
    if (params?.year && params.year !== 'all') sp.set('year', params.year);
    if (params?.q) sp.set('q', params.q);
    if (params?.compact) sp.set('compact', 'true');
    const qs = sp.toString();
    return request<{ items: ExamPaperCollection[]; total: number; totalFiles: number }>(`/api/papers${qs ? `?${qs}` : ''}`);
  },
  getPaper(paperId: string) {
    return request<{ paper: ExamPaperCollection }>(`/api/papers/${encodeURIComponent(paperId)}`);
  },
  listAdminPapers(q?: string) {
    const query = new URLSearchParams({ compact: 'true' });
    if (q) query.set('q', q);
    return request<{ items: ExamPaperCollection[]; total: number; totalFiles: number }>('/api/admin/papers?' + query);
  },
  updateAdminPaper(
    paperId: string,
    payload: { published?: boolean; pinned?: boolean; title?: string; examCategory?: string; subjectLabel?: string }
  ) {
    return request<{ paper: ExamPaperCollection }>(`/api/admin/papers/${encodeURIComponent(paperId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  deleteAdminPaper(paperId: string) {
    return request<{ ok: boolean }>(`/api/admin/papers/${encodeURIComponent(paperId)}`, { method: 'DELETE' });
  },
  listPaperFiles(params?: { examType?: string; region?: string; year?: string; q?: string; page?: number; pageSize?: number }, signal?: AbortSignal) {
    const sp = new URLSearchParams();
    if (params?.examType && params.examType !== 'all') sp.set('examType', params.examType);
    if (params?.region && params.region !== 'all') sp.set('region', params.region);
    if (params?.year && params.year !== 'all') sp.set('year', params.year);
    if (params?.q) sp.set('q', params.q);
    if (params?.page) sp.set('page', String(params.page));
    if (params?.pageSize) sp.set('pageSize', String(params.pageSize));
    const qs = sp.toString();
    return request<PaperFilesResponse>('/api/papers/files?' + qs, { signal });
  },
  listHandoutLibrary(params?: {
    institution?: string;
    examCategory?: string;
    subject?: string;
    courseId?: string;
    q?: string;
    page?: number;
    pageSize?: number;
  }, signal?: AbortSignal) {
    const sp = new URLSearchParams();
    if (params?.institution && params.institution !== 'all') sp.set('institution', params.institution);
    if (params?.examCategory && params.examCategory !== 'all') sp.set('examCategory', params.examCategory);
    if (params?.subject && params.subject !== 'all') sp.set('subject', params.subject);
    if (params?.courseId && params.courseId !== 'all') sp.set('courseId', params.courseId);
    if (params?.q) sp.set('q', params.q);
    if (params?.page) sp.set('page', String(params.page));
    if (params?.pageSize) sp.set('pageSize', String(params.pageSize));
    const qs = sp.toString();
    return request<HandoutLibraryResponse>('/api/handouts/library?' + qs, { signal });
  },
  getEpisodeNearbyHandouts(courseId: string, episodeId: string, q?: string) {
    const qs = q ? `?q=${encodeURIComponent(q)}` : '';
    return request<NearbyHandoutsResponse>(
      `/api/courses/${encodeURIComponent(courseId)}/episodes/${encodeURIComponent(episodeId)}/nearby-handouts${qs}`
    );
  },
  getEpisodeQuestions(courseId: string, episodeId: string) {
    return request<{
      ok: boolean;
      source: 'cloud' | 'inline' | 'none';
      questionBankRef?: EpisodeQuestionBankRef;
      questions: CourseQuestion[];
      materials: ShenlunMaterialPage[];
    }>(`/api/courses/${encodeURIComponent(courseId)}/episodes/${encodeURIComponent(episodeId)}/questions`);
  },
  autoCalibrateEpisode(courseId: string, episodeId: string, payload?: { force?: boolean; durationSec?: number }) {
    return request<{
      ok: boolean;
      episode: Episode;
      questionBankRef?: EpisodeQuestionBankRef;
      parsedCount: number;
      materialCount: number;
      sourceFileName: string;
      fetchChannel: 'openlist' | 'baidu_pcs' | 'adapter_stream' | 'cloud_cache';
      uploadStorage?: 'openlist' | 'baidu_pcs' | 'local';
      remotePath?: string;
      parseMode: 'xingce_mcq' | 'shenlun_paper' | 'topic_cards';
      alreadyCalibrated?: boolean;
    }>(`/api/courses/${encodeURIComponent(courseId)}/episodes/${encodeURIComponent(episodeId)}/auto-calibrate`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
  },
  batchAutoCalibrateCourse(courseId: string, payload?: { limit?: number; force?: boolean }) {
    return request<{
      ok: boolean;
      courseId: string;
      processed: number;
      succeeded: number;
      skipped: number;
      failed: number;
      remaining: number;
      details: Array<{
        episodeId: string;
        title: string;
        ok: boolean;
        remotePath?: string;
        storage?: string;
        count?: number;
        error?: string;
      }>;
    }>(`/api/admin/courses/${encodeURIComponent(courseId)}/batch-auto-calibrate`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
  },
  getEpisodeStreamInfo(courseId: string, episodeId: string, quality: string, signal: AbortSignal) {
    const query = new URLSearchParams({ deferLinks: '1', quality });
    return request<StreamInfo>(
      '/api/courses/' + encodeURIComponent(courseId) + '/episodes/' + encodeURIComponent(episodeId) + '/stream-info?' + query,
      { signal }
    );
  },
  transferHandout(courseId: string, episodeId: string, provider: CloudProvider) {
    return request<{
      ok: boolean;
      provider: string;
      transferUrl: string;
      extractCode?: string;
      fileName: string;
      message: string;
    }>(
      `/api/courses/${encodeURIComponent(courseId)}/episodes/${encodeURIComponent(episodeId)}/handout-transfer`,
      {
        method: 'POST',
        body: JSON.stringify({ provider }),
      }
    );
  },

  // Watch History
  listHistory(limit?: number) {
    return request<{ items: WatchHistoryItem[] }>(limit ? '/api/history?limit=' + limit : '/api/history');
  },
  listAnswers(courseId: string, episodeId: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ courseId, episodeId });
    return request<{ items: StudyAnswer[] }>('/api/answers?' + query, { signal });
  },
  saveAnswer(payload: Omit<StudyAnswer, 'updatedAt'> & { stem: string }) {
    return request<{ item: StudyAnswer; incorrect: boolean }>('/api/answers', {
      method: 'PUT', body: JSON.stringify(payload),
    });
  },
  saveHistory(payload: {
    courseId: string;
    episodeId: string;
    currentSec: number;
    durationSec: number;
    lastQuestionLabel: string;
    handoutSaved?: boolean;
  }) {
    return request<{ item: WatchHistoryItem }>('/api/history', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  deleteHistory(id: string) {
    return request<{ ok: boolean }>(`/api/history/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  clearHistory() {
    return request<{ ok: boolean }>('/api/history', { method: 'DELETE' });
  },

  // Exam Notes (kaogong-notes/v1)
  listNotes(params?: { courseId?: string; episodeId?: string; tag?: string; q?: string }) {
    const sp = new URLSearchParams();
    if (params?.courseId) sp.set('courseId', params.courseId);
    if (params?.episodeId) sp.set('episodeId', params.episodeId);
    if (params?.tag && params.tag !== 'all') sp.set('tag', params.tag);
    if (params?.q) sp.set('q', params.q);
    const qs = sp.toString();
    return request<{ items: ExamNote[] }>(`/api/notes${qs ? `?${qs}` : ''}`);
  },
  createNote(payload: {
    courseId: string;
    episodeId: string;
    timestampSec: number;
    questionId: number;
    tag: NoteTag;
    content: string;
  }) {
    return request<{ item: ExamNote }>('/api/notes', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  deleteNote(id: string) {
    return request<{ ok: boolean }>(`/api/notes/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  importNotes(payload: unknown) {
    return request<{ importedCount: number; items: ExamNote[] }>('/api/notes/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  transferNotes(payload: { provider: CloudProvider; courseId?: string; episodeId?: string }) {
    return request<{
      ok: boolean;
      provider: CloudProvider;
      transferUrl: string;
      fileName: string;
      noteCount: number;
      payload: Record<string, unknown>;
    }>('/api/notes/transfer', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // Wrongbook
  getWrongCount() {
    return request<{ count: number }>('/api/wrongbook?view=count');
  },
  listWrongbook(params?: { subject?: string; onlyUnmastered?: boolean; q?: string }) {
    const sp = new URLSearchParams();
    if (params?.subject && params.subject !== 'all') sp.set('subject', params.subject);
    if (params?.onlyUnmastered) sp.set('onlyUnmastered', 'true');
    if (params?.q) sp.set('q', params.q);
    const qs = sp.toString();
    return request<{
      items: WrongQuestionItem[];
      stats: { total: number; mastered: number; byModule: Record<string, number> };
    }>(`/api/wrongbook${qs ? `?${qs}` : ''}`);
  },
  addWrongbook(payload: Omit<WrongQuestionItem, 'id' | 'createdAt'>) {
    return request<{ item: WrongQuestionItem }>('/api/wrongbook', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  updateWrongbook(id: string, payload: { mastered?: boolean; note?: string }) {
    return request<{ item: WrongQuestionItem }>(`/api/wrongbook/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  deleteWrongbook(id: string) {
    return request<{ ok: boolean }>(`/api/wrongbook/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  // Public lightweight analytics (no user login required)
  trackEvent(payload: {
    type: 'video_play' | 'share_open' | 'handout_transfer' | 'note_transfer';
    courseId: string;
    episodeId?: string;
    provider?: string;
  }) {
    return request<{ ok: boolean }>('/api/analytics/event', {
      method: 'POST',
      body: JSON.stringify(payload),
    }).catch(() => ({ ok: false }));
  },

  // Public learner correction feedback & Admin review
  submitFeedback(payload: {
    courseId: string;
    episodeId: string;
    questionId?: number;
    videoTimeSec?: number;
    category: FeedbackCategory;
    detail?: string;
    reporter?: string;
  }) {
    return request<{ ok: boolean; item: FeedbackItem; message: string }>('/api/feedback', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  listAdminFeedback(status?: 'all' | 'pending' | 'resolved') {
    const qs = status && status !== 'all' ? `?status=${encodeURIComponent(status)}` : '';
    return request<{ items: FeedbackItem[]; pendingCount: number; total: number }>(`/api/admin/feedback${qs}`);
  },
  updateAdminFeedback(id: string, payload: { status?: 'pending' | 'resolved'; adminNote?: string }) {
    return request<{ ok: boolean; item: FeedbackItem }>(`/api/admin/feedback/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  deleteAdminFeedback(id: string) {
    return request<{ ok: boolean }>(`/api/admin/feedback/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  getWholeSiteCalibrationStatus() {
    return request<{
      ok: boolean;
      status: {
        running: boolean;
        stopRequested: boolean;
        startedAt?: string;
        finishedAt?: string;
        totalEpisodes: number;
        alreadyCalibratedEpisodes: number;
        pendingEpisodes: number;
        uniqueHandoutsTotal: number;
        uniqueHandoutsProcessed: number;
        uniqueHandoutsSucceeded: number;
        uniqueHandoutsFailed: number;
        episodesNewlyBound: number;
        currentCourseTitle?: string;
        currentHandoutName?: string;
        recentLogs: Array<{ time: string; message: string; ok: boolean }>;
      };
    }>('/api/admin/calibrate-all/status');
  },
  startWholeSiteCalibration(payload?: { force?: boolean; provider?: CloudProvider | 'all' }) {
    return request<{ ok: boolean; status: Awaited<ReturnType<typeof api.getWholeSiteCalibrationStatus>>['status'] }>(
      '/api/admin/calibrate-all/start',
      {
        method: 'POST',
        body: JSON.stringify(payload || {}),
      }
    );
  },
  stopWholeSiteCalibration() {
    return request<{ ok: boolean; status: Awaited<ReturnType<typeof api.getWholeSiteCalibrationStatus>>['status'] }>(
      '/api/admin/calibrate-all/stop',
      { method: 'POST' }
    );
  },

  // Site Announcement & Live Public Stats
  getSiteOverview() {
    return request<SiteOverviewResponse>('/api/site/overview');
  },
  recordSiteVisit(visitorId?: string) {
    return request<{ ok: boolean; stats: PublicSiteStats }>('/api/site/visit', {
      method: 'POST',
      body: JSON.stringify(visitorId ? { visitorId } : {}),
    });
  },
  getAdminAnnouncement() {
    return request<{ announcement: SiteAnnouncement }>('/api/admin/announcement');
  },
  updateAdminAnnouncement(payload: {
    enabled?: boolean;
    title?: string;
    content?: string;
    showMetrics?: boolean;
  }) {
    return request<{ ok: boolean; announcement: SiteAnnouncement }>('/api/admin/announcement', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  // Admin: Cloud Config (OpenList + Baidu M3U8 + 5大网盘融合配置), Analytics, Live Course Control & Calibration
  getCloudConfig() {
    return request<{ config: CloudConfigView }>('/api/admin/cloud-config');
  },
  updateCloudConfig(payload: {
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
    applyModeToAll?: boolean;
  }) {
    return request<{ ok: boolean; config: CloudConfigView; updatedCount: number }>('/api/admin/cloud-config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },
  startBaiduQrLogin() {
    return request<{ sign: string; qrImageDataUrl: string; expiresInSec: number }>('/api/admin/cloud/baidu-qr/start', {
      method: 'POST',
    });
  },
  pollBaiduQrLogin(sign: string) {
    return request<{
      status: 'waiting' | 'scanned' | 'confirmed' | 'expired';
      message: string;
      config?: CloudConfigView;
    }>(`/api/admin/cloud/baidu-qr/poll?sign=${encodeURIComponent(sign)}`);
  },
  startQuarkQrLogin() {
    return request<{ sign: string; qrImageDataUrl: string; expiresInSec: number }>('/api/admin/cloud/quark-qr/start', {
      method: 'POST',
    });
  },
  pollQuarkQrLogin(sign: string) {
    return request<{
      status: 'waiting' | 'scanned' | 'confirmed' | 'expired';
      message: string;
      config?: CloudConfigView;
    }>(`/api/admin/cloud/quark-qr/poll?sign=${encodeURIComponent(sign)}`);
  },
  testOpenlistConnection() {
    return request<{ ok: boolean; entryCount: number; message: string }>('/api/admin/cloud-config/test-openlist', {
      method: 'POST',
    });
  },
  getEmbeddedOpenlistStatus() {
    return request<EmbeddedOpenlistStatus>('/api/admin/openlist/status');
  },
  controlEmbeddedOpenlist(action: 'start' | 'stop' | 'restart') {
    return request<EmbeddedOpenlistStatus>(`/api/admin/openlist/${action}`, { method: 'POST' });
  },
  mountEmbeddedBaidu(payload: {
    mountPath: string;
    refreshToken: string;
    rootFolderPath?: string;
    downloadApi?: 'official' | 'crack' | 'crack_video';
    remark?: string;
  }) {
    return request<{ ok: boolean; id: number; mountPath: string; status: EmbeddedOpenlistStatus }>(
      '/api/admin/openlist/mount-baidu',
      { method: 'POST', body: JSON.stringify(payload) }
    );
  },
  mountEmbeddedProvider(payload: {
    provider: CloudProvider;
    mountPath: string;
    cookie?: string;
    refreshToken?: string;
    username?: string;
    password?: string;
    shareKey?: string;
    sharePassword?: string;
    rootFolder?: string;
    downloadApi?: 'official' | 'crack' | 'crack_video';
    remark?: string;
    setActive?: boolean;
  }) {
    return request<{
      ok: boolean;
      id: number;
      mountPath: string;
      driver?: string;
      status: EmbeddedOpenlistStatus;
      config?: CloudConfigView;
    }>('/api/admin/openlist/mount-provider', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  deleteEmbeddedStorage(id: number) {
    return request<{ ok: boolean; status: EmbeddedOpenlistStatus }>(
      `/api/admin/openlist/storages/${encodeURIComponent(String(id))}`,
      { method: 'DELETE' }
    );
  },
  listShareGroups() {
    return request<{
      groups: ShareLinkGroup[];
      demoCount: number;
      errorCount: number;
      totalCourses: number;
    }>('/api/admin/share-groups');
  },
  replaceShareGroup(payload: {
    oldShareUrl: string;
    newShareUrl: string;
    provider?: CloudProvider;
    extractCode?: string;
  }) {
    return request<{ ok: boolean; updatedCourses: number; shareUrl: string; extractCode?: string }>(
      '/api/admin/share-groups/replace',
      { method: 'POST', body: JSON.stringify(payload) }
    );
  },
  deleteShareGroup(payload: {
    shareUrl?: string;
    mode?: 'demo_fallback' | 'error';
    courseIds?: string[];
  }) {
    return request<{ ok: boolean; removedCourses: number; removedEpisodes: number }>(
      '/api/admin/share-groups/delete',
      { method: 'POST', body: JSON.stringify(payload) }
    );
  },
  checkShareGroups(payload?: {
    shareUrl?: string;
    autoHideInvalid?: boolean;
    autoDeleteInvalid?: boolean;
  }) {
    return request<{
      ok: boolean;
      checked: number;
      valid: number;
      invalid: number;
      details: Array<{
        shareUrl: string;
        provider: CloudProvider;
        courseCount: number;
        valid: boolean;
        message: string;
        action?: 'hidden' | 'deleted';
      }>;
    }>('/api/admin/share-groups/check', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    });
  },
  startSmartImport(payload: { rawText: string; playbackMode?: PlaybackMode }) {
    return request<{
      job: {
        jobId: string;
        status: 'running' | 'done' | 'error';
        provider: CloudProvider;
        shareUrl: string;
        extractCode?: string;
        phase: string;
        scannedFolders: number;
        discoveredBranches: number;
        importedCourses: number;
        updatedCourses: number;
        importedEpisodes: number;
        totalHandouts: number;
        matchedEpisodes: number;
        branches: Array<{
          title: string;
          institution: string;
          year: string;
          examCategory: string;
          subjectLabel: string;
          folderPath: string;
          episodeCount: number;
          handoutCount: number;
          matchedEpisodes: number;
        }>;
        startedAt: string;
        finishedAt?: string;
        error?: string;
      };
    }>('/api/admin/smart-import', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  getSmartImportJob(jobId: string) {
    return request<{
      job: {
        jobId: string;
        status: 'running' | 'done' | 'error';
        provider: CloudProvider;
        shareUrl: string;
        extractCode?: string;
        phase: string;
        scannedFolders: number;
        discoveredBranches: number;
        importedCourses: number;
        updatedCourses: number;
        importedEpisodes: number;
        totalHandouts: number;
        matchedEpisodes: number;
        branches: Array<{
          title: string;
          institution: string;
          year: string;
          examCategory: string;
          subjectLabel: string;
          folderPath: string;
          episodeCount: number;
          handoutCount: number;
          matchedEpisodes: number;
        }>;
        startedAt: string;
        finishedAt?: string;
        error?: string;
      };
    }>(`/api/admin/smart-import/${encodeURIComponent(jobId)}`);
  },
  getDailySyncStatus() {
    return request<{
      dailySync: {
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
        lastResults: Array<{
          provider: CloudProvider;
          shareUrl: string;
          status: 'updated' | 'unchanged' | 'purged' | 'error';
          newCourses: number;
          updatedCourses: number;
          purgedCourses: number;
          totalEpisodes: number;
          message: string;
        }>;
      };
    }>('/api/admin/daily-sync/status');
  },
  triggerDailySync() {
    return request<{
      dailySync: {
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
        lastResults: Array<{
          provider: CloudProvider;
          shareUrl: string;
          status: 'updated' | 'unchanged' | 'purged' | 'error';
          newCourses: number;
          updatedCourses: number;
          purgedCourses: number;
          totalEpisodes: number;
          message: string;
        }>;
      };
    }>('/api/admin/daily-sync/run', { method: 'POST' });
  },
  getAdminAnalytics() {
    return request<AnalyticsSummary>('/api/admin/analytics');
  },
  listAdminCourses(q?: string, compact = false) {
    const query = new URLSearchParams();
    if (q) query.set('q', q);
    if (compact) query.set('compact', 'true');
    return request<{ items: Course[]; total: number }>('/api/admin/courses?' + query);
  },
  getCalibration(courseId: string, signal?: AbortSignal) {
    return request<{ episodes: Pick<Episode, 'id' | 'code' | 'title' | 'questions'>[] }>(
      '/api/admin/courses/' + encodeURIComponent(courseId) + '/calibration', { signal }
    );
  },
  updateCourseControl(
    courseId: string,
    payload: {
      published?: boolean;
      pinned?: boolean;
      playbackMode?: PlaybackMode;
      title?: string;
      examCategory?: string;
      module?: string;
      teacher?: string;
    }
  ) {
    return request<{ course: Course; summary: string }>(
      `/api/admin/courses/${encodeURIComponent(courseId)}/control`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    );
  },
  deleteSource(id: string) {
    return request<{ ok: boolean }>(`/api/admin/sources/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  listSources() {
    return request<{ items: ShareSource[] }>('/api/admin/sources');
  },
  createSource(payload: {
    title: string;
    examCategory: string;
    subject: 'xingce' | 'shenlun';
    subjectLabel: string;
    module: string;
    teacher: string;
    provider: CloudProvider;
    shareUrl: string;
    extractCode?: string;
    folderPath?: string;
    playbackMode?: PlaybackMode;
    published?: boolean;
    pinned?: boolean;
    handoutLinks?: { provider: CloudProvider; url: string; extractCode?: string }[];
  }) {
    return request<{ source: ShareSource; course: Course; task: ParseTask }>('/api/admin/sources', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  updateSource(
    id: string,
    payload: {
      provider?: CloudProvider;
      shareUrl?: string;
      extractCode?: string;
      folderPath?: string;
      simulateNewEpisodeTitle?: string;
    }
  ) {
    return request<{ source: ShareSource; course: Course; changed: boolean; changeSummary: string }>(
      `/api/admin/sources/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    );
  },
  syncSource(id: string) {
    return request<{ source: ShareSource; course: Course; changed: boolean; changeSummary: string }>(
      `/api/admin/sources/${encodeURIComponent(id)}/sync`,
      { method: 'POST' }
    );
  },
  listTasks() {
    return request<{ items: ParseTask[] }>('/api/admin/tasks');
  },
  saveCalibratedQuestions(
    courseId: string,
    episodeId: string,
    payload: { questions: CourseQuestion[]; materials?: ShenlunMaterialPage[] }
  ) {
    return request<{ episode: Episode }>(
      `/api/admin/courses/${encodeURIComponent(courseId)}/episodes/${encodeURIComponent(episodeId)}/questions`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    );
  },
};

export function subscribeShareEvents(
  onShareUpdated: (ev: ShareUpdatedEvent) => void,
  onStatusChange?: (connected: boolean) => void,
  onReconnect?: () => void,
  onSiteUpdated?: (announcement: SiteAnnouncement) => void
): () => void {
  let es: EventSource | null = null;
  let retryTimer: number | null = null;
  let disposed = false;
  let hasConnectedOnce = false;
  let lastEventId = '';

  const connect = () => {
    if (disposed) return;
    const url = lastEventId
      ? `/api/events/stream?lastEventId=${encodeURIComponent(lastEventId)}`
      : '/api/events/stream';
    es = new EventSource(url);
    es.onopen = () => {
      onStatusChange?.(true);
      if (hasConnectedOnce) {
        onReconnect?.();
      }
      hasConnectedOnce = true;
    };
    es.addEventListener('connected', (e) => {
      try {
        const meta = JSON.parse((e as MessageEvent).data) as { lastEventId?: number };
        if (typeof meta.lastEventId === 'number' && lastEventId === '') {
          lastEventId = String(meta.lastEventId);
        }
      } catch {
        // ignore
      }
    });
    es.addEventListener('share_updated', (e) => {
      const me = e as MessageEvent;
      if (me.lastEventId) lastEventId = me.lastEventId;
      try {
        const data = JSON.parse(me.data) as ShareUpdatedEvent;
        onShareUpdated(data);
      } catch {
        // ignore malformed event
      }
    });
    es.addEventListener('site_updated', (e) => {
      const me = e as MessageEvent;
      if (me.lastEventId) lastEventId = me.lastEventId;
      try {
        const data = JSON.parse(me.data) as { announcement?: SiteAnnouncement };
        if (data.announcement) onSiteUpdated?.(data.announcement);
      } catch {
        // ignore malformed event
      }
    });
    es.onerror = () => {
      onStatusChange?.(false);
      es?.close();
      if (!disposed) {
        retryTimer = window.setTimeout(connect, 3500);
      }
    };
  };

  connect();

  return () => {
    disposed = true;
    if (retryTimer) window.clearTimeout(retryTimer);
    es?.close();
  };
}

export function formatTime(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (safe < 1024) return `${Math.round(safe)} B`;
  const kb = safe / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  if (gb < 1024) return `${gb.toFixed(2)} GB`;
  return `${(gb / 1024).toFixed(2)} TB`;
}
