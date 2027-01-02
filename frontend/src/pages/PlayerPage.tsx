import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import type HlsPlayer from 'hls.js';
import {
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Download,
  ExternalLink,
  FileText,
  FolderSearch,
  Loader2,
  Maximize,
  MessageSquareWarning,
  Minimize,
  Minimize2,
  PanelRight,
  Pause,
  Play,
  RefreshCw,
  Trash2,
  Video,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { api, formatTime } from '../services/api';
import { useApp } from '../context/AppContext';
import { NearbyHandoutsModal } from '../components/NearbyHandoutsModal';
import { FeedbackModal } from '../components/FeedbackModal';
import {
  CLOUD_PROVIDER_META,
  type CloudProvider,
  type PlayerCourse,
  type PlaylistEpisode,
  type CourseQuestion,
  type Episode,
  type ExamNote,
  type FeedbackCategory,
  type NoteTag,
  type StreamInfo,
} from '../types';

const NOTE_TAGS: NoteTag[] = ['个人讲解', '答题思路', '高频坑点', '速记口诀'];

type ConcreteQuality = 'M3U8_AUTO_360' | 'M3U8_AUTO_480' | 'M3U8_AUTO_720' | 'M3U8_AUTO_1080';
type QualityMode = 'auto' | ConcreteQuality;

const QUALITY_STORAGE_KEY = 'kaogong_video_quality';
const QUALITY_ORDER: ConcreteQuality[] = ['M3U8_AUTO_360', 'M3U8_AUTO_480', 'M3U8_AUTO_720', 'M3U8_AUTO_1080'];
const QUALITY_META: Record<ConcreteQuality, { short: string; label: string; desc: string }> = {
  M3U8_AUTO_360: { short: '360P', label: '极速 360P', desc: '弱网省流 · 极速缓冲' },
  M3U8_AUTO_480: { short: '480P', label: '流畅 480P', desc: '默认低码率 · 兼顾清晰与流畅' },
  M3U8_AUTO_720: { short: '720P', label: '高清 720P', desc: '清晰板书' },
  M3U8_AUTO_1080: { short: '1080P', label: '超清 1080P', desc: '高码率原画（需较好网络）' },
};

interface BrowserConnection {
  effectiveType?: string;
  downlink?: number;
  saveData?: boolean;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

function getNavigatorConnection(): BrowserConnection | undefined {
  return (navigator as unknown as { connection?: BrowserConnection }).connection;
}

function reduceVideoMemory() {
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return (memory !== undefined && memory <= 4) || getNavigatorConnection()?.saveData === true;
}

function pickInitialAutoQuality(): ConcreteQuality {
  if (reduceVideoMemory()) return 'M3U8_AUTO_360';
  const conn = getNavigatorConnection();
  if (conn) {
    if (
      conn.effectiveType === 'slow-2g' ||
      conn.effectiveType === '2g' ||
      conn.effectiveType === '3g' ||
      (typeof conn.downlink === 'number' && conn.downlink > 0 && conn.downlink < 2.5)
    ) {
      return 'M3U8_AUTO_360';
    }
  }
  return 'M3U8_AUTO_480';
}

function loadSavedQualityMode(): QualityMode {
  try {
    const raw = window.localStorage.getItem(QUALITY_STORAGE_KEY);
    if (
      raw === 'auto' ||
      raw === 'M3U8_AUTO_360' ||
      raw === 'M3U8_AUTO_480' ||
      raw === 'M3U8_AUTO_720' ||
      raw === 'M3U8_AUTO_1080'
    ) {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'auto';
}

function appendQualityParam(url: string, quality: ConcreteQuality): string {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}quality=${encodeURIComponent(quality)}`;
}

export const PlayerPage: React.FC = () => {
  const { courseId = 'c2' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    user,
    isAdmin,
    configuredProviders,
    activeCloudProvider,
    subscribeShareUpdates,
    subscribeSseReconnect,
    showToast,
    refreshWrongCount,
  } = useApp();

  const [course, setCourse] = useState<PlayerCourse | null>(null);
  const [activeEpisode, setActiveEpisode] = useState<Episode>();
  const loadRequest = useRef<AbortController | null>(null);
  const [streamInfo, setStreamInfo] = useState<StreamInfo | null>(null);
  const [isStreamResolving, setIsStreamResolving] = useState(true);
  const [isMediaReady, setIsMediaReady] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Playback state
  const splitStageRef = useRef<HTMLDivElement | null>(null);
  const playerContainerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playlistScrollRef = useRef<HTMLDivElement | null>(null);
  const initialEpRef = useRef<string | null>(searchParams.get('ep'));
  const pendingSeekRef = useRef<number>(Math.max(0, Number(searchParams.get('t') || 0) || 0));
  const autoPlayPendingRef = useRef<boolean>(false);
  const streamRetryRef = useRef<number>(0);
  const [currentTime, setCurrentTime] = useState<number>(() => Math.max(0, Number(searchParams.get('t') || 0) || 0));
  const latestTimeRef = useRef<number>(currentTime);
  latestTimeRef.current = currentTime;
  const [mediaDuration, setMediaDuration] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [autoMutedNotice, setAutoMutedNotice] = useState(false);
  const [isTheaterMode, setIsTheaterMode] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [speed, setSpeed] = useState(1.25);
  const [autoPauseOnQuestion, setAutoPauseOnQuestion] = useState(false);
  const [autoPauseBanner, setAutoPauseBanner] = useState(false);
  const [autoNext, setAutoNext] = useState(true);
  const lastQIdRef = useRef<number | null>(null);

  // Handout intro & transfer state
  const [handoutIntroVisible, setHandoutIntroVisible] = useState(() => !(Number(searchParams.get('t') || 0) > 0));
  const [selectedHandoutDrive, setSelectedHandoutDrive] = useState<CloudProvider>(activeCloudProvider || 'baidu');
  const [savedDrivesByEp, setSavedDrivesByEp] = useState<Record<string, string[]>>({});
  const [barDriveMenuOpen, setBarDriveMenuOpen] = useState(false);
  const [questionPickerOpen, setQuestionPickerOpen] = useState(false);
  const [qualityMenuOpen, setQualityMenuOpen] = useState(false);
  const [qualityMode, setQualityMode] = useState<QualityMode>(loadSavedQualityMode);
  const [autoQuality, setAutoQuality] = useState<ConcreteQuality>(pickInitialAutoQuality);
  const activeQuality: ConcreteQuality = qualityMode === 'auto' ? autoQuality : qualityMode;
  const requestedQuality = useRef(activeQuality);
  requestedQuality.current = activeQuality;
  const [autoDowngraded, setAutoDowngraded] = useState(false);
  const qualitySwitchTimeRef = useRef<number | null>(null);
  const lastDowngradeAtRef = useRef<number>(0);
  const [nearbyHandoutsOpen, setNearbyHandoutsOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackDefaultCat, setFeedbackDefaultCat] = useState<FeedbackCategory>('wrong_answer');
  const [autoCalibrating, setAutoCalibrating] = useState(false);
  const [autoCalibrateMsg, setAutoCalibrateMsg] = useState<string | null>(null);
  const autoCalibrateTriedRef = useRef<Set<string>>(new Set());

  // Right panel: question & unified Shenlun material tab
  const [rightTab, setRightTab] = useState<'current' | 'materials' | 'questions'>('current');
  const [quizMode, setQuizMode] = useState(true);
  const [userAnswers, setUserAnswers] = useState<Record<string, string>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const answerRequest = useRef<AbortController | null>(null);
  const answerWrites = useRef(new Map<string, Promise<void>>());
  const [shenlunRevealed, setShenlunRevealed] = useState<Record<string, boolean>>({});
  const [masteredMap, setMasteredMap] = useState<Record<string, boolean>>({});
  const [materialPageIdx, setMaterialPageIdx] = useState(0);

  // Bottom tabs: structured exam notes + AI summary
  const [bottomTab, setBottomTab] = useState<'notes' | 'summary'>('notes');
  const [notes, setNotes] = useState<ExamNote[]>([]);
  const [quickNoteText, setQuickNoteText] = useState('');
  const [structuredNoteText, setStructuredNoteText] = useState('');
  const [noteTimeInput, setNoteTimeInput] = useState('00:00');
  const [selectedNoteTag, setSelectedNoteTag] = useState<NoteTag>('个人讲解');
  const [jsonPreviewOpen, setJsonPreviewOpen] = useState(false);
  const [noteExportMenuOpen, setNoteExportMenuOpen] = useState(false);
  const [liveSyncNotice, setLiveSyncNotice] = useState<string | null>(null);
  const [episodeFilter, setEpisodeFilter] = useState('');
  const [visibleEpLimit, setVisibleEpLimit] = useState(24);

  // 当路由切换到不同课程时重置初始参数（不因同课程切换 ?ep= 触发整课重载）
  useEffect(() => {
    const ep = searchParams.get('ep');
    const t = Math.max(0, Number(searchParams.get('t') || 0) || 0);
    initialEpRef.current = ep;
    pendingSeekRef.current = t;
    setCurrentTime(t);
    setMediaDuration(0);
    setIsMediaReady(false);
    setIsStreamResolving(true);
    setIsPlaying(false);
    setHandoutIntroVisible(t === 0);
    setVisibleEpLimit(24);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courseId]);

  const loadCourse = useCallback(
    async (silent = false) => {
      loadRequest.current?.abort();
      const controller = new AbortController();
      loadRequest.current = controller;
      if (!silent) {
        setLoading(true);
        setLoadError(null);
      }
      try {
        const { course: loaded, episode, resumeSec } = await api.getPlayerCourse(courseId, initialEpRef.current, controller.signal);
        if (controller.signal.aborted) return;
        if (!silent && !pendingSeekRef.current && resumeSec > 0) {
          pendingSeekRef.current = resumeSec;
          setCurrentTime(resumeSec);
          setHandoutIntroVisible(false);
        }
        initialEpRef.current = episode?.id ?? null;
        setCourse(loaded);
        setActiveEpisode(previous => {
          if (silent && previous && episode && previous.id === episode.id && episode.questionBankRef &&
              previous.questionBankRef?.updatedAt === episode.questionBankRef.updatedAt && !episode.questions.length) {
            return { ...episode, questions: previous.questions, materials: previous.materials };
          }
          return episode;
        });
        setLoadError(null);
      } catch (e) {
        if (controller.signal.aborted) return;
        const msg = (e as Error).message;
        if (!silent) setLoadError(msg);
        showToast(msg);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [courseId, showToast]
  );

  useEffect(() => {
    void loadCourse();
    return () => loadRequest.current?.abort();
  }, [loadCourse]);

  // C1 + H5 + M3: 通过 pub-sub 监听网盘分享链接变化与 SSE 重连，不再依赖 course 对象触发循环
  useEffect(() => {
    const offShare = subscribeShareUpdates((ev) => {
      if (ev.courseId === courseId) {
        setLiveSyncNotice(`分享链接已实时更新（${ev.changeSummary}），视频与选集已自动同步`);
        void loadCourse(true);
      }
    });
    const offReconnect = subscribeSseReconnect(() => {
      void loadCourse(true);
    });
    return () => {
      offShare();
      offReconnect();
    };
  }, [courseId, loadCourse, subscribeShareUpdates, subscribeSseReconnect]);

  // 仅显示已配置好的网盘（或当前课程真实归属的分享源网盘），讲义仅支持网盘转存，不提供本地 PDF 下载
  const availableHandoutDrives = useMemo<CloudProvider[]>(() => {
    const configuredSet = new Set(configuredProviders);
    const courseProv = course?.shareSource?.provider;
    const linkProviders = (activeEpisode?.handoutLinks || [])
      .filter((l): l is typeof l & { provider: CloudProvider } => Boolean(l.url) && l.provider !== 'local')
      .map((l) => l.provider);
    const picked: CloudProvider[] = [];
    if (
      courseProv &&
      (configuredSet.has(courseProv) || linkProviders.includes(courseProv) || course?.shareSource?.liveMode === 'live_share')
    ) {
      picked.push(courseProv);
    }
    for (const p of linkProviders) {
      if (configuredSet.has(p) && !picked.includes(p)) {
        picked.push(p);
      }
    }
    if (picked.length === 0) {
      for (const p of configuredProviders) {
        if (!picked.includes(p)) picked.push(p);
      }
    }
    return picked.length > 0 ? picked : ['baidu'];
  }, [configuredProviders, course?.shareSource?.provider, course?.shareSource?.liveMode, activeEpisode?.handoutLinks]);

  useEffect(() => {
    if (!availableHandoutDrives.includes(selectedHandoutDrive)) {
      setSelectedHandoutDrive(availableHandoutDrives[0] || 'baidu');
    }
  }, [availableHandoutDrives, selectedHandoutDrive]);

  // 解析当前选集的网盘直链/透传流（不落盘）
  const streamRequest = useRef<AbortController | null>(null);
  const fetchStreamInfo = useCallback(async (cid: string, eid: string) => {
    streamRequest.current?.abort();
    const controller = new AbortController();
    streamRequest.current = controller;
    setStreamError(null);
    setIsStreamResolving(true);
    setIsMediaReady(false);
    try {
      const info = await api.getEpisodeStreamInfo(cid, eid, requestedQuality.current, controller.signal);
      if (!controller.signal.aborted) {
        setStreamInfo(info);
        setIsStreamResolving(false);
      }
    } catch (e) {
      if (controller.signal.aborted) return;
      setStreamInfo(null);
      setIsStreamResolving(false);
      setStreamError((e as Error).message || '视频流解析失败');
    }
  }, []);

  useEffect(() => {
    if (!course || !activeEpisode) return;
    streamRetryRef.current = 0;
    wantPlayRef.current = true;
    setMediaDuration(0);
    setIsMediaReady(false);
    setIsPlaying(false);
    setAutoMutedNotice(false);
    void fetchStreamInfo(course.id, activeEpisode.id);
    return () => streamRequest.current?.abort();
  }, [course?.id, activeEpisode?.id, course?.shareSource?.fingerprint, fetchStreamInfo]);

  // 选集或登录态变化时加载笔记（H6）
  useEffect(() => {
    if (!course || !activeEpisode) return;
    let cancelled = false;
    api
      .listNotes({ courseId: course.id, episodeId: activeEpisode.id })
      .then((res) => {
        if (!cancelled) setNotes(res.items);
      })
      .catch(() => {
        if (!cancelled) setNotes([]);
      });
    return () => {
      cancelled = true;
    };
  }, [course?.id, activeEpisode?.id, user?.id]);

  const questions: CourseQuestion[] = activeEpisode?.questions || [];
  const totalDuration = mediaDuration > 0 ? mediaDuration : activeEpisode?.durationSec || 2400;

  const currentQuestion: CourseQuestion | undefined = useMemo(() => {
    if (questions.length === 0) return undefined;
    return questions.find((q) => currentTime >= q.startSec && currentTime < q.endSec) || questions[questions.length - 1];
  }, [questions, currentTime]);

  const isShenlun = activeEpisode?.subject === 'shenlun';
  const materials = activeEpisode?.materials || [];

  const runAutoCalibrate = useCallback(
    async (force = false) => {
      if (!course || !activeEpisode) return;
      const key = `${course.id}:${activeEpisode.id}`;
      if (!force && autoCalibrateTriedRef.current.has(key)) return;

      // 若该集已绑定云端题库且非强制重算，所有用户均可只读拉取云端题目
      if (!force && activeEpisode.questionBankRef && activeEpisode.questionBankRef.storage !== 'local') {
        autoCalibrateTriedRef.current.add(key);
        setAutoCalibrating(true);
        setAutoCalibrateMsg('正在加载本集配套题目...');
        try {
          const cloud = await api.getEpisodeQuestions(course.id, activeEpisode.id);
          if (cloud.questions.length > 0) {
            setActiveEpisode(ep => ep?.id === activeEpisode.id ? {
              ...ep, questions: cloud.questions,
              materials: cloud.materials.length ? cloud.materials : ep.materials,
              questionBankRef: cloud.questionBankRef || ep.questionBankRef,
            } : ep);
            setAutoCalibrateMsg(null);
            setAutoCalibrating(false);
            return;
          }
        } catch {
          if (!isAdmin) {
            setAutoCalibrateMsg(null);
            setAutoCalibrating(false);
            return;
          }
        }
      }

      // 仅管理员拥有触发服务器识别讲义并上传云端题库的权限
      if (!isAdmin) {
        setAutoCalibrateMsg(null);
        setAutoCalibrating(false);
        return;
      }

      autoCalibrateTriedRef.current.add(key);
      setAutoCalibrating(true);
      setAutoCalibrateMsg('正在从 OpenList / 网盘读取讲义 → 自动识别题目 → 上传云端 .kgq.json 并自动绑定...');
      try {
        const res = await api.autoCalibrateEpisode(course.id, activeEpisode.id, {
          force,
          durationSec: mediaDuration > 30 ? mediaDuration : undefined,
        });
        setActiveEpisode(ep => ep?.id === res.episode.id ? res.episode : ep);
        setCourse((prev) => {
          if (!prev || prev.id !== course.id) return prev;
          const nextEps = prev.episodes.map(ep => ep.id === res.episode.id
            ? { ...ep, durationSec: res.episode.durationSec, questionCount: res.parsedCount } : ep);
          return {
            ...prev,
            episodes: nextEps,
          };
        });
        setAutoCalibrateMsg(null);
        if (!res.alreadyCalibrated) {
          const storageLabel =
            res.uploadStorage === 'openlist'
              ? 'OpenList 网盘'
              : res.uploadStorage === 'baidu_pcs'
                ? '百度网盘云端'
                : '本地';
          showToast(`已识别 ${res.parsedCount} 道题目/考点，并自动上传至${storageLabel}绑定题库链接！`);
        }
      } catch (err) {
        setAutoCalibrateMsg((err as Error).message || '暂未能自动读取该集讲义');
        if (force) showToast((err as Error).message);
      } finally {
        setAutoCalibrating(false);
      }
    },
    [course, activeEpisode, isAdmin, mediaDuration, showToast]
  );

  // 打开选集时：已有云端题库链接则所有人自动只读加载；未校准选集仅管理员自动触发识别上传
  useEffect(() => {
    if (!course || !activeEpisode) return;
    if (activeEpisode.questions.length > 0) {
      setAutoCalibrateMsg(null);
      return;
    }
    const hasCloudRef = Boolean(activeEpisode.questionBankRef && activeEpisode.questionBankRef.storage !== 'local');
    if (!hasCloudRef && !isAdmin) {
      setAutoCalibrateMsg(null);
      return;
    }
    const key = `${course.id}:${activeEpisode.id}`;
    if (autoCalibrateTriedRef.current.has(key)) return;
    void runAutoCalibrate(false);
  }, [course?.id, activeEpisode?.id, activeEpisode?.questions.length, activeEpisode?.questionBankRef, isAdmin, runAutoCalibrate]);

  // 如果切到行测且停在材料 tab，则自动回当前题目
  useEffect(() => {
    if (!isShenlun && rightTab === 'materials') {
      setRightTab('current');
    }
  }, [isShenlun, rightTab]);

  // 演示画布模式 / 网页转链直达模式 / 真实流式 <video> & HLS M3U8 模式
  const isDemoCanvasMode = Boolean(streamInfo && streamInfo.mode === 'demo_canvas');
  const isShareRedirectMode = Boolean(streamInfo && streamInfo.mode === 'share_redirect');
  const isHlsMode = Boolean(streamInfo && streamInfo.mode === 'hls_m3u8' && streamInfo.streamUrl);
  const useRealVideo = Boolean(
    streamInfo &&
      (streamInfo.mode === 'hls_m3u8' || streamInfo.mode === 'proxy_stream' || streamInfo.mode === 'direct_url') &&
      streamInfo.streamUrl
  );
  const isVideoLoading =
    !streamError && !isShareRedirectMode && !isDemoCanvasMode && (isStreamResolving || !streamInfo || !isMediaReady);
  const hlsRef = useRef<HlsPlayer | null>(null);
  const [Hls, setHls] = useState<typeof HlsPlayer | null>(null);
  const wantPlayRef = useRef(true);
  const [effectiveVideoSrc, setEffectiveVideoSrc] = useState<string>('');
  const [isBuffering, setIsBuffering] = useState(false);
  const [nativeResLabel, setNativeResLabel] = useState<string | null>(null);
  const hdMp4RetryRef = useRef(0);
  const trackedPlayEpRef = useRef<string | null>(null);
  const speedRef = useRef(speed);
  speedRef.current = speed;

  const attemptAutoPlay = useCallback((video: HTMLVideoElement | null) => {
    if (!video || !wantPlayRef.current || !video.paused) return;
    video.playbackRate = speedRef.current;
    video
      .play()
      .then(() => {
        setIsPlaying(true);
        setIsBuffering(false);
        setAutoMutedNotice(false);
      })
      .catch((err: unknown) => {
        // 浏览器自动播放策略拦截有声播放时，自动切换静音起播并提供一键开启声音提示
        if ((err as { name?: string })?.name === 'NotAllowedError' && !video.muted) {
          video.muted = true;
          setIsMuted(true);
          video
            .play()
            .then(() => {
              setIsPlaying(true);
              setIsBuffering(false);
              setAutoMutedNotice(true);
            })
            .catch(() => {
              setIsPlaying(false);
              setIsBuffering(false);
            });
          return;
        }
        if (video.readyState >= 3) {
          setIsPlaying(false);
          setIsBuffering(false);
        }
      });
  }, []);

  const toggleMute = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setIsMuted(v.muted);
    if (!v.muted) setAutoMutedNotice(false);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    // 在放大刷题模式下全屏整个分栏容器（视频+右侧题目同时真全屏且互不遮挡）；普通模式下仅全屏视频窗口
    const container = isTheaterMode ? splitStageRef.current || playerContainerRef.current : playerContainerRef.current;
    const video = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (!container) return;
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    const activeEl = document.fullscreenElement || doc.webkitFullscreenElement;
    try {
      if (activeEl) {
        if (document.exitFullscreen) await document.exitFullscreen();
        else await doc.webkitExitFullscreen?.();
      } else {
        const el = container as HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void };
        if (el.requestFullscreen) await el.requestFullscreen();
        else if (el.webkitRequestFullscreen) await el.webkitRequestFullscreen();
        else if (video?.webkitEnterFullscreen) video.webkitEnterFullscreen();
      }
    } catch {
      // 兜底切换到网页放大分栏模式
      setIsTheaterMode((v) => !v);
    }
  }, [isTheaterMode]);

  useEffect(() => {
    if (!isTheaterMode) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isTheaterMode]);

  useEffect(() => {
    const onFsChange = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      setIsFullscreen(Boolean(document.fullscreenElement || doc.webkitFullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target as HTMLElement | null)?.isContentEditable) {
        return;
      }
      if (e.key === 'Escape' && isTheaterMode && !document.fullscreenElement) {
        setIsTheaterMode(false);
        return;
      }
      if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        void toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleFullscreen, isTheaterMode]);

  useEffect(() => {
    setEffectiveVideoSrc(streamInfo?.streamUrl || '');
    setNativeResLabel(null);
    hdMp4RetryRef.current = 0;
  }, [streamInfo?.streamUrl]);

  const qualityModeRef = useRef<QualityMode>(qualityMode);
  qualityModeRef.current = qualityMode;

  const dynamicQualities = useMemo(
    () => streamInfo?.availableQualities || [],
    [streamInfo?.availableQualities]
  );

  // 根据后端真实探测到的可用清晰度列表（夸克实测分辨率 + 格式）精准匹配当前播放档位
  const selectedQualityOption = useMemo(() => {
    if (dynamicQualities.length === 0) return undefined;
    const hlsOpt = dynamicQualities.find((q) => q.format === 'hls');
    const bestMp4Opt = dynamicQualities.find((q) => q.format === 'mp4');
    const lowestOpt = dynamicQualities[dynamicQualities.length - 1];

    if (qualityMode === 'auto') {
      if (autoQuality === 'M3U8_AUTO_360') return hlsOpt || lowestOpt;
      // 仅有 MP4（无 HLS）的短课默认直接放最高原画；有 HLS 的长课默认先放省流 HLS，点原画秒切真高清 MP4
      return isHlsMode ? hlsOpt || bestMp4Opt || dynamicQualities[0] : bestMp4Opt || dynamicQualities[0];
    }
    const exact = dynamicQualities.find((q) => q.id === qualityMode);
    if (exact) return exact;
    if (qualityMode === 'M3U8_AUTO_1080' || qualityMode === 'M3U8_AUTO_720') {
      return bestMp4Opt || dynamicQualities[0];
    }
    if (qualityMode === 'M3U8_AUTO_360') {
      return lowestOpt;
    }
    return bestMp4Opt || hlsOpt || lowestOpt;
  }, [dynamicQualities, qualityMode, autoQuality, isHlsMode]);

  const activeDynamicMp4Url =
    selectedQualityOption?.format === 'mp4'
      ? selectedQualityOption.streamUrl
      : streamInfo?.provider === 'quark' &&
          streamInfo?.hdMp4StreamUrl &&
          (activeQuality === 'M3U8_AUTO_720' || activeQuality === 'M3U8_AUTO_1080')
        ? streamInfo.hdMp4StreamUrl
        : undefined;

  const useQuarkHdMp4 = Boolean(activeDynamicMp4Url);
  const activeHlsPlayback = selectedQualityOption
    ? selectedQualityOption.format === 'hls'
    : isHlsMode && !useQuarkHdMp4;

  useEffect(() => {
    if (!activeHlsPlayback || Hls) return;
    let cancelled = false;
    void import('hls.js').then(module => {
      if (!cancelled) setHls(() => module.default);
    }).catch(() => {
      if (!cancelled) setStreamError('播放组件加载失败，请检查网络后重试。');
    });
    return () => { cancelled = true; };
  }, [activeHlsPlayback, Hls, streamInfo]);

  const handleSelectQuality = useCallback(
    (nextMode: QualityMode) => {
      setQualityMenuOpen(false);
      if (videoRef.current && videoRef.current.currentTime > 0.5) {
        qualitySwitchTimeRef.current = videoRef.current.currentTime;
        if (!videoRef.current.paused) wantPlayRef.current = true;
      }
      setQualityMode(nextMode);
      setAutoDowngraded(false);
      if (nextMode === 'auto') {
        const picked = pickInitialAutoQuality();
        setAutoQuality(picked);
        showToast(`已开启自动画质（弱网自动切换省流档）`);
      } else {
        const dyn = dynamicQualities.find((q) => q.id === nextMode);
        if (dyn) {
          const resHint = dyn.width && dyn.height ? ` (${dyn.width}×${dyn.height})` : '';
          showToast(`已切换为 ${dyn.label}${resHint}`);
        } else if (
          streamInfo?.provider === 'quark' &&
          streamInfo?.hdMp4StreamUrl &&
          (nextMode === 'M3U8_AUTO_720' || nextMode === 'M3U8_AUTO_1080')
        ) {
          showToast(`已切换为 ${QUALITY_META[nextMode].label}（夸克高清原画 MP4，板书更清晰）`);
        } else {
          showToast(`已切换画质为 ${QUALITY_META[nextMode].label}`);
        }
      }
      try {
        window.localStorage.setItem(QUALITY_STORAGE_KEY, nextMode);
      } catch {
        // ignore storage errors
      }
    },
    [showToast, dynamicQualities, streamInfo?.provider, streamInfo?.hdMp4StreamUrl]
  );

  // 监听浏览器网络状态变化：弱网（2G/3G/省流模式）时自动降至极速 360P
  useEffect(() => {
    if (qualityMode !== 'auto') return;
    const conn = getNavigatorConnection();
    if (!conn?.addEventListener) return;
    const onConnChange = () => {
      const next = pickInitialAutoQuality();
      if (next === 'M3U8_AUTO_360' && autoQuality !== 'M3U8_AUTO_360') {
        if (videoRef.current && videoRef.current.currentTime > 0.5) {
          qualitySwitchTimeRef.current = videoRef.current.currentTime;
          if (!videoRef.current.paused) wantPlayRef.current = true;
        }
        setAutoQuality('M3U8_AUTO_360');
        setAutoDowngraded(true);
        showToast('检测到当前网络较弱，已自动切换至 极速 360P 保障流畅播放');
      }
    };
    conn.addEventListener('change', onConnChange);
    return () => conn.removeEventListener?.('change', onConnChange);
  }, [qualityMode, autoQuality, showToast]);

  // 挂载 hls.js 播放百度 M3U8 / 夸克低码率 M3U8 流（默认低码率流畅档，弱网卡顿自动降画质并无感续播）
  useEffect(() => {
    const video = videoRef.current;
    if (!Hls || !activeHlsPlayback || !streamInfo?.streamUrl || !video) {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      return;
    }

    const supportsAdaptiveHls = streamInfo.provider === 'baidu' || streamInfo.provider === 'quark';
    // 百度 M3U8 分片由浏览器直连百度 CDN（ACAO: *，零加速流量、零服务器带宽），仅跨域/网络失败时自动回退代理；
    // 夸克 CDN 强校验网盘 Cookie，必须走站端代理（可配置独立直连视频域名 STREAM_ORIGIN 避开主站加速流量）
    const preferProxy = streamInfo.provider === 'quark' && Boolean(streamInfo.fallbackProxyStreamUrl);
    const baseSrc = preferProxy ? streamInfo.fallbackProxyStreamUrl! : streamInfo.streamUrl;
    const initialSrc = supportsAdaptiveHls ? appendQualityParam(baseSrc, activeQuality) : baseSrc;
    const fallbackSrc = streamInfo.fallbackProxyStreamUrl
      ? supportsAdaptiveHls
        ? appendQualityParam(streamInfo.fallbackProxyStreamUrl, activeQuality)
        : streamInfo.fallbackProxyStreamUrl
      : undefined;
    let usedFallback = preferProxy;

    const resumeIfWanted = () => {
      attemptAutoPlay(video);
    };

    const tryAutoDowngrade = (reason: string): boolean => {
      // 仅在“自动画质”模式下执行弱网自动降画质，绝不覆盖用户手动选定的 720P/1080P
      if (qualityModeRef.current !== 'auto') return false;
      if (streamInfo.provider !== 'baidu' && streamInfo.provider !== 'quark') return false;
      const now = Date.now();
      if (now - lastDowngradeAtRef.current < 15_000) return false;
      const curIdx = QUALITY_ORDER.indexOf(activeQuality);
      if (curIdx <= 0) return false;
      const lower = QUALITY_ORDER[curIdx - 1];
      lastDowngradeAtRef.current = now;
      if (video.currentTime > 0.5) {
        qualitySwitchTimeRef.current = video.currentTime;
      }
      if (!video.paused) wantPlayRef.current = true;
      setQualityMode('auto');
      setAutoQuality(lower);
      setAutoDowngraded(true);
      showToast(`检测到${reason}，已自动降低画质至 ${QUALITY_META[lower].label} 保障流畅播放`);
      return true;
    };

    if (Hls.isSupported()) {
      let networkRetryCount = 0;
      let manifestRefreshCount = 0;
      let slowFragCount = 0;
      let stallTimes: number[] = [];
      let lastWatchdogTime = -1;
      let stalledTicks = 0;
      let currentSourceUrl = initialSrc;

      const lowMemory = reduceVideoMemory();
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        maxBufferLength: lowMemory ? 10 : 25,
        maxMaxBufferLength: lowMemory ? 18 : 50,
        maxBufferSize: (lowMemory ? 6 : 24) * 1024 * 1024,
        backBufferLength: lowMemory ? 0 : 15,
        maxBufferHole: 0.5,
        manifestLoadingTimeOut: 25000,
        manifestLoadingMaxRetry: 4,
        manifestLoadingRetryDelay: 1000,
        levelLoadingTimeOut: 25000,
        fragLoadingTimeOut: 30000,
        fragLoadingMaxRetry: 4,
      });

      const refreshManifestAtCurrentPos = (reason: string): boolean => {
        if (manifestRefreshCount >= 3) return false;
        manifestRefreshCount += 1;
        const resumeAt = video.currentTime > 0.5 ? video.currentTime : latestTimeRef.current;
        if (resumeAt > 0.5) {
          qualitySwitchTimeRef.current = resumeAt;
        }
        if (!video.paused) wantPlayRef.current = true;
        setIsBuffering(true);
        const sep = currentSourceUrl.includes('?') ? '&' : '?';
        const refreshedUrl = `${currentSourceUrl.replace(/([?&])(refresh|ts)=[^&]*/g, '').replace(/[?&]+$/, '')}${sep}refresh=1&ts=${Date.now()}`;
        hls.loadSource(refreshedUrl);
        hls.startLoad(resumeAt > 0.5 ? resumeAt : -1);
        showToast(`${reason}，已自动刷新视频流并从 ${formatTime(resumeAt)} 无缝续播`);
        return true;
      };

      hlsRef.current = hls;
      if (video.getAttribute('src')) {
        video.removeAttribute('src');
        video.load();
      }
      hls.loadSource(initialSrc);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        networkRetryCount = 0;
        stalledTicks = 0;
        setStreamError(null);
        if (qualitySwitchTimeRef.current !== null) {
          const targetSec = qualitySwitchTimeRef.current;
          qualitySwitchTimeRef.current = null;
          try {
            video.currentTime = targetSec;
          } catch {
            // ignore seek error before metadata ready
          }
        }
        resumeIfWanted();
      });
      hls.on(Hls.Events.FRAG_LOADED, (_event, data) => {
        manifestRefreshCount = 0;
        stalledTicks = 0;
        const stats = data.frag?.stats?.loading;
        if (!stats || !stats.end || !stats.start) return;
        const loadMs = stats.end - stats.start;
        if (loadMs > 3800) {
          slowFragCount += 1;
          if (slowFragCount >= 2) {
            slowFragCount = 0;
            tryAutoDowngrade('当前网速偏慢');
          }
        } else if (loadMs < 1800) {
          slowFragCount = 0;
        }
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        const respCode = data.response?.code ?? 0;
        const isCorsFragError =
          data.type === Hls.ErrorTypes.NETWORK_ERROR &&
          (data.details === Hls.ErrorDetails.FRAG_LOAD_ERROR || data.details === Hls.ErrorDetails.KEY_LOAD_ERROR) &&
          (!data.response || respCode === 0);
        if (
          (data.fatal || isCorsFragError) &&
          data.type === Hls.ErrorTypes.NETWORK_ERROR &&
          !usedFallback &&
          fallbackSrc
        ) {
          usedFallback = true;
          currentSourceUrl = fallbackSrc;
          hls.loadSource(fallbackSrc);
          hls.startLoad();
          return;
        }
        // If an upstream cloud segment URL expired (403/410/502), silently refresh the M3U8 manifest and resume at the exact second!
        if (
          data.type === Hls.ErrorTypes.NETWORK_ERROR &&
          (data.details === Hls.ErrorDetails.FRAG_LOAD_ERROR || data.details === Hls.ErrorDetails.KEY_LOAD_ERROR) &&
          (respCode === 403 || respCode === 410 || respCode === 502)
        ) {
          if (refreshManifestAtCurrentPos('视频分片链接已到期')) return;
        }
        if (
          data.details === Hls.ErrorDetails.BUFFER_STALLED_ERROR ||
          data.details === Hls.ErrorDetails.FRAG_LOAD_TIMEOUT
        ) {
          const now = Date.now();
          stallTimes = [...stallTimes.filter((t) => now - t < 25_000), now];
          if (stallTimes.length >= 2 && tryAutoDowngrade('播放缓冲卡顿')) {
            return;
          }
        }
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          if (tryAutoDowngrade('视频流加载缓慢')) return;
          if (refreshManifestAtCurrentPos('检测到分片中断')) return;
          if (networkRetryCount < 2) {
            networkRetryCount += 1;
            setIsBuffering(true);
            window.setTimeout(() => {
              if (hlsRef.current === hls) {
                hls.startLoad();
              }
            }, 900 * networkRetryCount);
            return;
          }
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
          resumeIfWanted();
          return;
        }
        wantPlayRef.current = false;
        setIsPlaying(false);
        setIsBuffering(false);
        setStreamError('M3U8 视频流加载失败，可能因网盘凭证过期或风控，可点击重试或跳转原网盘播放。');
      });

      // 8 秒卡死自愈看门狗：正在播放但进度停滞时，自动恢复拉流或静默续签 M3U8
      const watchdog = window.setInterval(() => {
        if (hlsRef.current !== hls) return;
        if (video.paused || video.ended) {
          stalledTicks = 0;
          lastWatchdogTime = video.currentTime;
          return;
        }
        if (Math.abs(video.currentTime - lastWatchdogTime) < 0.05) {
          stalledTicks += 1;
          if (stalledTicks === 4) {
            setIsBuffering(true);
            hls.startLoad(video.currentTime > 0.5 ? video.currentTime : -1);
          } else if (stalledTicks === 7) {
            if (!refreshManifestAtCurrentPos('检测到画面长时间卡顿')) {
              hls.recoverMediaError();
            }
          }
        } else {
          stalledTicks = 0;
          lastWatchdogTime = video.currentTime;
        }
      }, 2000);

      return () => {
        window.clearInterval(watchdog);
        hls.destroy();
        if (hlsRef.current === hls) hlsRef.current = null;
      };
    }

    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = initialSrc;
    } else {
      setStreamError('当前浏览器不支持 HLS M3U8 播放，请更换 Chrome / Edge / Safari 或点击跳转原网盘播放。');
    }
  }, [Hls, activeHlsPlayback, streamInfo, activeQuality, showToast]);

  // 夸克高清 / 多档原生 MP4 模式：在 hls.destroy() 之后挂载目标 MP4 流（严格尊重用户手动清晰度选择）
  useEffect(() => {
    const video = videoRef.current;
    if (!activeDynamicMp4Url || !video) {
      setNativeResLabel(null);
      return;
    }
    const targetSrc = activeDynamicMp4Url;
    hdMp4RetryRef.current = 0;
    setStreamError(null);
    setIsBuffering(true);
    if (video.getAttribute('src') !== targetSrc) {
      video.src = targetSrc;
      video.load();
    }
    const onReady = () => {
      setIsMediaReady(true);
      setIsBuffering(false);
      attemptAutoPlay(video);
    };
    video.addEventListener('playing', onReady);
    video.addEventListener('canplay', onReady);
    return () => {
      video.removeEventListener('playing', onReady);
      video.removeEventListener('canplay', onReady);
    };
  }, [activeDynamicMp4Url, attemptAutoPlay]);

  const trackVideoPlayOnce = useCallback(
    (type: 'video_play' | 'share_open' = 'video_play') => {
      if (!course || !activeEpisode) return;
      const key = `${type}:${course.id}:${activeEpisode.id}`;
      if (type === 'video_play' && trackedPlayEpRef.current === key) return;
      trackedPlayEpRef.current = key;
      void api.trackEvent({
        type,
        courseId: course.id,
        episodeId: activeEpisode.id,
        provider: course.shareSource?.provider,
      });
    },
    [course, activeEpisode]
  );

  const openShareRedirectPlay = () => {
    const candidate =
      streamInfo?.shareDeepUrl ||
      (streamInfo?.streamUrl?.startsWith('http') ? streamInfo.streamUrl : undefined) ||
      course?.shareSource?.shareUrl;
    if (!candidate) return;
    trackVideoPlayOnce('share_open');
    const code = streamInfo?.extractCode;
    if (code && navigator.clipboard) {
      navigator.clipboard.writeText(code).catch(() => {});
    }
    window.open(candidate, '_blank', 'noopener,noreferrer');
    showToast(
      code
        ? `已打开${providerMeta.label}原视频目录（提取码 ${code} 已复制）`
        : `已打开${providerMeta.label}原视频目录`
    );
  };

  // 自动保存观看记录（M4: 仅显式确认已转存时才传 handoutSaved: true，避免覆盖服务端已保存状态）
  const persistHistory = useCallback(
    (sec: number, handoutSavedFlag?: boolean) => {
      if (!user || !course || !activeEpisode) return;
      const q = questions.find((item) => sec >= item.startSec && sec < item.endSec) || questions[0];
      const epSaved = handoutSavedFlag === true || (savedDrivesByEp[activeEpisode.id]?.length || 0) > 0;
      const dur = mediaDuration > 0 ? Math.floor(mediaDuration) : activeEpisode.durationSec;
      api
        .saveHistory({
          courseId: course.id,
          episodeId: activeEpisode.id,
          currentSec: Math.floor(sec),
          durationSec: dur,
          lastQuestionLabel: q ? `第${q.id}题 · ${q.module}` : activeEpisode.title,
          ...(epSaved ? { handoutSaved: true } : {}),
        })
        .catch(() => {});
    },
    [course, activeEpisode, questions, savedDrivesByEp, mediaDuration, user]
  );

  const persistHistoryRef = useRef(persistHistory);
  persistHistoryRef.current = persistHistory;

  const handleSelectEpisode = useCallback(
    async (preview: PlaylistEpisode, autoPlayNext = false) => {
      if (initialEpRef.current === preview.id) return;
      loadRequest.current?.abort();
      const controller = new AbortController();
      loadRequest.current = controller;
      let ep: Episode;
      try {
        ({ episode: ep } = await api.getEpisode(courseId, preview.id, controller.signal));
      } catch (e) {
        if (!controller.signal.aborted) showToast((e as Error).message);
        return;
      }
      if (controller.signal.aborted) return;
      // 切集前先保存上一集进度（H3）
      if (latestTimeRef.current > 0) {
        persistHistoryRef.current(latestTimeRef.current);
      }
      initialEpRef.current = ep.id;
      setStreamInfo(null);
      setIsStreamResolving(true);
      setIsMediaReady(false);
      setActiveEpisode(ep);
      autoCalibrateTriedRef.current.delete(courseId + ':' + ep.id);
      setSearchParams({ ep: ep.id }, { replace: true });
      pendingSeekRef.current = 0;
      autoPlayPendingRef.current = true;
      wantPlayRef.current = true;
      setCurrentTime(0);
      setMediaDuration(0);
      setIsPlaying(false);
      setAutoPauseBanner(false);
      setMaterialPageIdx(0);
      setRightTab('current');
      setHandoutIntroVisible(autoPlayNext ? false : !(savedDrivesByEp[ep.id]?.length > 0));
      lastQIdRef.current = ep.questions[0]?.id ?? null;
      showToast(autoPlayNext ? `自动连播下一集：${ep.code}《${ep.title}》` : `已切换选集 ${ep.code}《${ep.title}》`);
    },
    [courseId, savedDrivesByEp, setSearchParams, showToast]
  );

  // M2 + M7: 仅在明确为演示画布模式（demo_canvas）时启用演示定时器，真实视频加载期间绝不跑假进度条
  useEffect(() => {
    if (!isDemoCanvasMode || !isPlaying) return;
    const timer = window.setInterval(() => {
      const next = latestTimeRef.current + speed * 2;
      if (next >= totalDuration) {
        setCurrentTime(totalDuration);
        setIsPlaying(false);
        persistHistoryRef.current(totalDuration);
        if (autoNext && course && activeEpisode) {
          const idx = course.episodes.findIndex((e) => e.id === activeEpisode.id);
          if (idx >= 0 && idx < course.episodes.length - 1) {
            handleSelectEpisode(course.episodes[idx + 1], true);
          }
        }
        return;
      }
      setCurrentTime(next);
    }, 500);
    return () => window.clearInterval(timer);
  }, [isDemoCanvasMode, isPlaying, speed, totalDuration, autoNext, course, activeEpisode, handleSelectEpisode]);

  // H3: 播放期间每 15 秒自动上报观看进度，以及切后台/关闭页面/组件卸载时保存
  useEffect(() => {
    if (!isPlaying) return;
    const timer = window.setInterval(() => {
      persistHistoryRef.current(latestTimeRef.current);
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [isPlaying]);

  useEffect(() => {
    const onVis = () => {
      if (document.hidden && latestTimeRef.current > 0) {
        persistHistoryRef.current(latestTimeRef.current);
      }
    };
    const onUnload = () => {
      if (latestTimeRef.current > 0) {
        persistHistoryRef.current(latestTimeRef.current);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('beforeunload', onUnload);
      if (latestTimeRef.current > 0) {
        persistHistoryRef.current(latestTimeRef.current);
      }
    };
  }, []);

  // 换题自动暂停检测
  useEffect(() => {
    if (!currentQuestion) return;
    if (lastQIdRef.current !== null && lastQIdRef.current !== currentQuestion.id && isPlaying) {
      if (autoPauseOnQuestion) {
        setIsPlaying(false);
        videoRef.current?.pause();
        setAutoPauseBanner(true);
      } else {
        showToast(`视频已切入第 ${currentQuestion.id} 题（${currentQuestion.module}）`);
      }
    }
    lastQIdRef.current = currentQuestion.id;
  }, [currentQuestion, isPlaying, autoPauseOnQuestion, showToast]);

  const seekTo = (sec: number) => {
    const clamped = Math.max(0, Math.min(Math.max(1, totalDuration) - 1, Math.floor(sec)));
    setCurrentTime(clamped);
    pendingSeekRef.current = clamped;
    setAutoPauseBanner(false);
    if (clamped > 0 && handoutIntroVisible) {
      setHandoutIntroVisible(false);
    }
    if (videoRef.current && useRealVideo && videoRef.current.readyState >= 1) {
      videoRef.current.currentTime = clamped;
      pendingSeekRef.current = 0;
    }
    persistHistory(clamped);
  };

  const dismissHandoutAndPlay = () => {
    setHandoutIntroVisible(false);
    setAutoPauseBanner(false);
    wantPlayRef.current = true;
    const v = videoRef.current;
    if (useRealVideo && v) {
      if (v.muted && autoMutedNotice) {
        v.muted = false;
        setIsMuted(false);
        setAutoMutedNotice(false);
      }
      if (v.paused) {
        setIsBuffering(v.readyState < 3);
        attemptAutoPlay(v);
      }
    } else if (isDemoCanvasMode && !isPlaying) {
      setIsPlaying(true);
      trackVideoPlayOnce('video_play');
    } else if (!isShareRedirectMode && !streamError) {
      setIsBuffering(true);
    }
  };

  const togglePlay = () => {
    if (handoutIntroVisible) setHandoutIntroVisible(false);
    setAutoPauseBanner(false);
    if (useRealVideo && videoRef.current) {
      const v = videoRef.current;
      if (v.paused) {
        wantPlayRef.current = true;
        if (v.muted && autoMutedNotice) {
          v.muted = false;
          setIsMuted(false);
          setAutoMutedNotice(false);
        }
        v.playbackRate = speed;
        setIsBuffering(v.readyState < 3);
        attemptAutoPlay(v);
      } else {
        wantPlayRef.current = false;
        v.pause();
        setIsPlaying(false);
        setIsBuffering(false);
        persistHistory(v.currentTime);
      }
    } else if (isDemoCanvasMode) {
      setIsPlaying((prev) => {
        if (prev) persistHistory(currentTime);
        else trackVideoPlayOnce('video_play');
        return !prev;
      });
    } else {
      // 视频流仍在解析中：记录播放意图，加载完成立即自动起播，不启动假进度条
      wantPlayRef.current = true;
      setIsBuffering(true);
    }
  };

  const cycleSpeed = () => {
    const list = [1.0, 1.25, 1.5, 2.0];
    const next = list[(list.indexOf(speed) + 1) % list.length];
    setSpeed(next);
    if (videoRef.current) videoRef.current.playbackRate = next;
  };

  const jumpQuestion = (delta: number) => {
    if (!currentQuestion || questions.length === 0) return;
    const idx = questions.findIndex((q) => q.id === currentQuestion.id);
    const target = questions[Math.max(0, Math.min(questions.length - 1, idx + delta))];
    if (target) seekTo(target.startSec + 2);
  };

  const handleVideoLoadedMetadata = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const v = e.currentTarget;
    if (Number.isFinite(v.duration) && v.duration > 0) {
      setMediaDuration(Math.floor(v.duration));
    }
    setIsMediaReady(true);
    if (v.videoHeight > 0) {
      const h = v.videoHeight;
      setNativeResLabel(h >= 1000 ? '1080P' : h >= 700 ? '720P' : h >= 460 ? '480P' : `${h}P`);
    }
    v.playbackRate = speed;
    if (qualitySwitchTimeRef.current !== null) {
      const targetSec = qualitySwitchTimeRef.current;
      qualitySwitchTimeRef.current = null;
      const clamped =
        Number.isFinite(v.duration) && v.duration > 1
          ? Math.min(targetSec, Math.floor(v.duration) - 1)
          : targetSec;
      v.currentTime = Math.max(0, clamped);
      pendingSeekRef.current = 0;
    } else if (pendingSeekRef.current > 0) {
      const target = Number.isFinite(v.duration) && v.duration > 1
        ? Math.min(pendingSeekRef.current, Math.floor(v.duration) - 1)
        : pendingSeekRef.current;
      v.currentTime = Math.max(0, target);
      pendingSeekRef.current = 0;
    }
    if (autoPlayPendingRef.current || wantPlayRef.current) {
      autoPlayPendingRef.current = false;
      attemptAutoPlay(v);
    }
  };

  const handleVideoError = () => {
    if (!course || !activeEpisode) return;
    const v = videoRef.current;
    // 忽略 hls.destroy() 清空 src 或切换清晰度时的 MEDIA_ERR_ABORTED (code=1)，避免误触发降画质
    if (!v || !v.getAttribute('src') || v.error?.code === 1) return;
    // 夸克高清原画 MP4 加载失败时，先原地重试一次；仅当存在低码率备选流时才回退
    if (activeDynamicMp4Url) {
      if (hdMp4RetryRef.current < 1) {
        hdMp4RetryRef.current += 1;
        const resumeAt = v.currentTime > 0.5 ? v.currentTime : latestTimeRef.current;
        if (resumeAt > 0.5) qualitySwitchTimeRef.current = resumeAt;
        if (isPlaying || wantPlayRef.current) wantPlayRef.current = true;
        v.src = activeDynamicMp4Url;
        v.load();
        return;
      }
      if (isHlsMode) {
        const resumeAt = v.currentTime || latestTimeRef.current;
        if (resumeAt > 0.5) qualitySwitchTimeRef.current = resumeAt;
        if (isPlaying || wantPlayRef.current) wantPlayRef.current = true;
        setQualityMode('auto');
        setAutoQuality('M3U8_AUTO_360');
        setAutoDowngraded(true);
        showToast('夸克原画 MP4 加载受限，已自动回退至省流 HLS 续播');
        return;
      }
    }
    // If direct_url (e.g. OpenList 302 CDN) failed due to Referer/CORS, automatically fall back once to proxy stream!
    if (
      streamInfo?.mode === 'direct_url' &&
      streamInfo.fallbackProxyStreamUrl &&
      effectiveVideoSrc !== streamInfo.fallbackProxyStreamUrl
    ) {
      pendingSeekRef.current = Math.floor(videoRef.current?.currentTime || latestTimeRef.current);
      setEffectiveVideoSrc(streamInfo.fallbackProxyStreamUrl);
      showToast('直链播放受限，已自动切换为稳定分段流播放...');
      return;
    }
    if (streamRetryRef.current < 1) {
      streamRetryRef.current += 1;
      pendingSeekRef.current = Math.floor(videoRef.current?.currentTime || latestTimeRef.current);
      showToast('检测到视频流变动或链接过期，正在自动刷新流地址...');
      void fetchStreamInfo(course.id, activeEpisode.id);
      return;
    }
    setIsPlaying(false);
    setStreamError('网盘视频流加载失败，可能因分享链接失效或防盗链过期，请点击重试或跳转原网盘播放。');
  };

  const handleHandoutTransfer = async (provider: CloudProvider) => {
    if (!course || !activeEpisode) return;
    setSelectedHandoutDrive(provider);
    setBarDriveMenuOpen(false);
    try {
      const res = await api.transferHandout(course.id, activeEpisode.id, provider);
      setSavedDrivesByEp((prev) => {
        const cur = prev[activeEpisode.id] || [];
        return cur.includes(provider) ? prev : { ...prev, [activeEpisode.id]: [...cur, provider] };
      });
      persistHistory(currentTime, true);
      showToast(res.message);
      if (res.transferUrl && res.transferUrl.startsWith('http')) {
        window.open(res.transferUrl, '_blank', 'noopener,noreferrer');
      }
    } catch (e) {
      showToast((e as Error).message);
    }
  };

  useEffect(() => {
    setUserAnswers({});
    setDrafts({});
    setShenlunRevealed({});
    answerWrites.current.clear();
  }, [user?.id, courseId]);

  useEffect(() => {
    if (!user || !activeEpisode || !course || course.id !== courseId) return;
    const episodeId = activeEpisode.id;
    const refresh = () => {
      if (document.hidden) return;
      answerRequest.current?.abort();
      const controller = new AbortController();
      answerRequest.current = controller;
      void api.listAnswers(courseId, episodeId, controller.signal).then(({ items }) => {
        if (controller.signal.aborted) return;
        setUserAnswers(previous => {
          const next = { ...previous };
          for (const key of Object.keys(next)) {
            if (key.startsWith(episodeId + ':') && !answerWrites.current.has(key)) delete next[key];
          }
          for (const item of items) {
            const key = episodeId + ':' + item.questionId;
            if (!answerWrites.current.has(key)) next[key] = item.answer;
          }
          return next;
        });
      }).catch(() => {});
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      answerRequest.current?.abort();
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [courseId, course?.id, course?.updatedAt, activeEpisode?.id, user?.id]);

  const saveAnswer = (q: CourseQuestion, answer: string) => {
    if (!course || !activeEpisode || !answer.trim()) return;
    const episodeId = activeEpisode.id;
    const key = episodeId + ':' + q.id;
    const value = answer.trim();
    setUserAnswers(prev => ({ ...prev, [key]: value }));
    if (!user) {
      showToast('本次作答已记录在当前页面，登录后可同步到其他设备');
      return;
    }
    answerRequest.current?.abort();
    const previous = answerWrites.current.get(key) ?? Promise.resolve();
    const pending = previous.then(async () => {
      if (!answerWrites.current.has(key)) return;
      const { incorrect } = await api.saveAnswer({ courseId: course.id, episodeId, questionId: q.id, answer: value, stem: q.stem });
      if (incorrect) void refreshWrongCount();
      if (answerWrites.current.get(key) !== pending) return;
      if (q.type === 'shenlun') {
        setDrafts(prev => {
          if (prev[key]?.trim() !== value) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
        showToast('申论作答已同步');
      } else {
        showToast(incorrect ? '已同步作答并加入错题本' : '回答正确，已同步作答');
      }
    }).catch(error => {
      if (answerWrites.current.get(key) === pending) showToast('作答同步失败，请重新提交：' + error.message);
    }).finally(() => {
      if (answerWrites.current.get(key) === pending) answerWrites.current.delete(key);
    });
    answerWrites.current.set(key, pending);
  };

  const handleAddWrongbookManual = async () => {
    if (!course || !activeEpisode || !currentQuestion) return;
    try {
      await api.addWrongbook({
        courseId: course.id,
        episodeId: activeEpisode.id,
        courseTitle: course.title,
        episodeCode: activeEpisode.code,
        subject: currentQuestion.type,
        subjectLabel: activeEpisode.subjectLabel,
        module: currentQuestion.module,
        source: currentQuestion.source,
        videoTimeSec: currentQuestion.startSec,
        stem: currentQuestion.stem,
        options: currentQuestion.options,
        correct: currentQuestion.correct || '参考采分点',
        analysis: currentQuestion.analysis || (currentQuestion.keyPoints || []).join('\n'),
        mastered: false,
      });
      await refreshWrongCount();
      showToast(`第 ${currentQuestion.id} 题已加入错题本`);
    } catch (e) {
      showToast((e as Error).message);
    }
  };

  const handleCreateNote = async (text: string, secOverride?: number) => {
    if (!course || !activeEpisode) return;
    const trimmed = text.trim();
    if (!trimmed) {
      showToast('请先输入笔记内容');
      return;
    }
    const sec = secOverride ?? Math.floor(currentTime);
    const q = questions.find((item) => sec >= item.startSec && sec < item.endSec) || currentQuestion;
    try {
      const { item } = await api.createNote({
        courseId: course.id,
        episodeId: activeEpisode.id,
        timestampSec: sec,
        questionId: q?.id || 1,
        tag: selectedNoteTag,
        content: trimmed,
      });
      setNotes((prev) => [item, ...prev]);
      setQuickNoteText('');
      setStructuredNoteText('');
      setBottomTab('notes');
      showToast(`已保存笔记（${formatTime(sec)} · ${selectedNoteTag}）`);
    } catch (e) {
      showToast((e as Error).message);
    }
  };

  const handleDeleteNote = async (id: string) => {
    try {
      await api.deleteNote(id);
      setNotes((prev) => prev.filter((n) => n.id !== id));
      showToast('已删除该条笔记');
    } catch (e) {
      showToast((e as Error).message);
    }
  };

  const readableNotesPayload = useMemo(() => {
    return {
      schema: 'kaogong-notes/v1',
      exportedAt: new Date().toISOString(),
      episode: {
        courseId: course?.id || '',
        episodeId: activeEpisode?.id || '',
        code: activeEpisode?.code || '',
        title: activeEpisode?.title || '',
        subject: activeEpisode?.subject || 'xingce',
        shareUrl: course?.shareSource?.shareUrl || '',
      },
      notes: notes.map((n) => ({
        id: n.id,
        timestampSec: n.timestampSec,
        timeLabel: formatTime(n.timestampSec),
        questionId: n.questionId,
        tag: n.tag,
        content: n.content,
      })),
    };
  }, [course, activeEpisode, notes]);

  const downloadNotesFile = (format: 'json' | 'md') => {
    setNoteExportMenuOpen(false);
    if (format === 'json') {
      const blob = new Blob([JSON.stringify(readableNotesPayload, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `kaogong_notes_${activeEpisode?.code || 'ep'}.kgnotes.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('已下载网站可读考公笔记 (.kgnotes.json)');
    } else {
      const md = [
        `# ${activeEpisode?.code} ${activeEpisode?.title} — 考公笔记`,
        `> 网盘分享源：${course?.shareSource?.shareUrl || ''}`,
        `> 标准格式：kaogong-notes/v1`,
        '',
        ...notes.map((n) => `- **[${formatTime(n.timestampSec)}]**（第${n.questionId}题 · ${n.tag}）：${n.content}`),
      ].join('\n');
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `kaogong_notes_${activeEpisode?.code || 'ep'}.md`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('已下载 Markdown 考公笔记 (.md)');
    }
  };

  const transferNotesToCloud = async (provider: CloudProvider) => {
    setNoteExportMenuOpen(false);
    try {
      const res = await api.transferNotes({
        provider,
        courseId: course?.id,
        episodeId: activeEpisode?.id,
      });
      showToast(`已生成 ${res.noteCount} 条标准可读笔记包，正在跳转 ${CLOUD_PROVIDER_META[provider].label} 转存`);
      if (res.transferUrl && res.transferUrl.startsWith('http')) {
        window.open(res.transferUrl, '_blank', 'noopener,noreferrer');
      }
    } catch (e) {
      showToast((e as Error).message);
    }
  };

  const handleImportNotes = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const hasEpisodeMeta = Boolean(parsed.episode && typeof parsed.episode === 'object');
      const payload =
        parsed.schema === 'kaogong-user-backup/v1' && Array.isArray(parsed.notes)
          ? { schema: 'kaogong-notes/v1', notes: parsed.notes }
          : hasEpisodeMeta
            ? parsed
            : { ...parsed, courseId: course?.id, episodeId: activeEpisode?.id };
      const res = await api.importNotes(payload);
      if (course && activeEpisode) {
        const refreshed = await api.listNotes({ courseId: course.id, episodeId: activeEpisode.id });
        setNotes(refreshed.items);
      }
      showToast(`成功读取并还原 ${res.importedCount} 条考公时间点笔记`);
    } catch {
      showToast('导入失败：请确认是标准 kg-notes JSON 文件');
    } finally {
      e.target.value = '';
    }
  };

  if (loading) {
    return (
      <main className="max-w-[1460px] mx-auto px-3 sm:px-6 py-8">
        <div className="rounded-2xl bg-white border border-[#E3E5E7] p-10 text-center text-sm text-[#61666D]">
          正在从网盘分享链接解析课程目录与视频流（零本地占用）...
        </div>
      </main>
    );
  }

  if (loadError || !course || !activeEpisode) {
    return (
      <main className="max-w-[1460px] mx-auto px-3 sm:px-6 py-8">
        <div className="rounded-2xl bg-white border border-[#E3E5E7] p-10 text-center space-y-3">
          <div className="text-sm font-semibold text-[#18191C]">{loadError || '未找到对应课程或选集'}</div>
          <button
            onClick={() => void loadCourse(false)}
            className="px-4 py-2 rounded-lg bg-[#00AEEC] text-white text-xs font-semibold hover:opacity-90"
          >
            重新加载课程
          </button>
        </div>
      </main>
    );
  }

  const savedDrives = savedDrivesByEp[activeEpisode.id] || [];
  const providerMeta = CLOUD_PROVIDER_META[course.shareSource?.provider || 'quark'];
  const qKey = currentQuestion ? `${activeEpisode.id}:${currentQuestion.id}` : '';
  const chosenOption = userAnswers[qKey];
  const revealAnswer = currentQuestion
    ? isShenlun
      ? !quizMode || Boolean(shenlunRevealed[qKey])
      : !quizMode || Boolean(chosenOption)
    : false;

  const progressInQ = currentQuestion
    ? (currentTime - currentQuestion.startSec) / Math.max(1, currentQuestion.endSec - currentQuestion.startSec)
    : 0;
  const stageLabel = isShenlun
    ? progressInQ > 0.65
      ? '规范整合答案'
      : progressInQ > 0.3
        ? '逐页提炼材料'
        : '审题定范围'
    : progressInQ > 0.65
      ? '总结秒杀技巧'
      : progressInQ > 0.3
        ? '辨析ABCD选项'
        : '正在读题审题';

  return (
    <main className="max-w-[1460px] mx-auto px-3 sm:px-6 py-4">
      {/* 实时分享源变更提示横幅 */}
      {liveSyncNotice && (
        <div className="mb-3 px-4 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <RefreshCw className="w-3.5 h-3.5 shrink-0" />
            <span className="font-medium">{liveSyncNotice}</span>
          </div>
          <button onClick={() => setLiveSyncNotice(null)} className="text-emerald-600 hover:underline shrink-0">
            知道了
          </button>
        </div>
      )}

      {/* 纯两栏结构（放大分栏刷题模式：100% 视口左右分栏，左侧大屏视频 + 右侧题目与选项，互不遮挡） */}
      <div
        ref={splitStageRef}
        className={
          isTheaterMode
            ? 'fixed inset-0 z-40 w-screen h-screen bg-[#0D1017] flex flex-col lg:flex-row overflow-hidden'
            : 'grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_440px] xl:grid-cols-[minmax(0,1fr)_470px] gap-5 items-start'
        }
      >
        {/* ================= 左栏 ================= */}
        <section
          className={
            isTheaterMode
              ? 'flex-1 min-w-0 h-[54vh] lg:h-full flex flex-col bg-black overflow-hidden'
              : 'min-w-0 space-y-3.5'
          }
        >
          {/* 1. 标题与分享源状态 */}
          <div className={isTheaterMode ? 'hidden' : 'space-y-1.5'}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2 py-0.5 rounded text-xs font-semibold bg-[#FB7299]/15 text-[#FB7299]">
                {course.examCategory} · {activeEpisode.subjectLabel}
              </span>
              <h1 className="text-base sm:text-lg font-bold tracking-tight text-[#18191C]">
                【{activeEpisode.code}】{activeEpisode.title}
              </h1>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-[#61666D]">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full" style={{ backgroundColor: providerMeta.color }} />
                <span>{providerMeta.label}分享直链（零本地存储）</span>
              </span>
              <span>
                AI 已切分 <strong className="text-[#18191C]">{questions.length} 道真题</strong>
              </span>
              {course.shareSource?.shareUrl && (
                <span className="font-mono text-[#9499A0] truncate max-w-xs" title={course.shareSource.shareUrl}>
                  {course.shareSource.shareUrl}
                </span>
              )}
            </div>
          </div>

          {/* 2. 仿 B 站视频播放器容器 */}
          <div
            className={
              isTheaterMode
                ? 'flex-1 min-h-0 flex flex-col bg-black'
                : 'rounded-xl border border-[#E3E5E7] bg-white shadow-xs'
            }
          >
            <div
              ref={playerContainerRef}
              className={`relative bg-[#111318] text-white select-none ${
                isFullscreen && !isTheaterMode
                  ? 'w-screen h-screen rounded-none'
                  : isTheaterMode
                    ? 'flex-1 min-h-0 w-full rounded-none'
                    : 'aspect-video rounded-t-xl'
              }`}
            >
              {useRealVideo ? (
                <video
                  ref={videoRef}
                  src={activeHlsPlayback ? undefined : activeDynamicMp4Url || effectiveVideoSrc || streamInfo!.streamUrl}
                  poster={`/api/courses/${course.id}/episodes/${activeEpisode.id}/cover?size=poster&v=${encodeURIComponent(course.updatedAt)}`}
                  playsInline
                  onClick={togglePlay}
                  onDoubleClick={() => void toggleFullscreen()}
                  className={`w-full h-full object-contain bg-black cursor-pointer ${
                    isFullscreen || isTheaterMode ? 'rounded-none' : 'rounded-t-xl'
                  }`}
                  onLoadedMetadata={handleVideoLoadedMetadata}
                  onCanPlay={(e) => {
                    setIsMediaReady(true);
                    setIsBuffering(false);
                    attemptAutoPlay(e.currentTarget);
                  }}
                  onWaiting={() => setIsBuffering(true)}
                  onPlaying={() => {
                    setIsMediaReady(true);
                    setIsPlaying(true);
                    setIsBuffering(false);
                  }}
                  onError={handleVideoError}
                  onTimeUpdate={(e) => {
                    if (qualitySwitchTimeRef.current !== null && e.currentTarget.currentTime < 0.5) return;
                    setCurrentTime(e.currentTarget.currentTime);
                  }}
                  onPlay={() => {
                    setIsPlaying(true);
                    trackVideoPlayOnce('video_play');
                  }}
                  onPause={(e) => {
                    setIsPlaying(false);
                    persistHistory(e.currentTarget.currentTime);
                  }}
                  onEnded={() => {
                    setIsPlaying(false);
                    persistHistory(totalDuration);
                    if (autoNext) {
                      const idx = course.episodes.findIndex((e) => e.id === activeEpisode.id);
                      if (idx >= 0 && idx < course.episodes.length - 1) {
                        handleSelectEpisode(course.episodes[idx + 1], true);
                      }
                    }
                  }}
                />
              ) : isShareRedirectMode ? (
                /* 网页转链直达模式：零服务器视频带宽负载，直接跳转网盘原视频，服务器仅分发题目与选项 */
                <div className="absolute inset-0 rounded-t-xl overflow-hidden p-5 sm:p-7 flex flex-col justify-between bg-gradient-to-br from-[#141A29] via-[#101521] to-[#0B0F18]">
                  <img
                    src={`/api/courses/${course.id}/episodes/${activeEpisode.id}/cover?size=poster&v=${encodeURIComponent(course.updatedAt)}`}
                    alt=""
                    className="absolute inset-0 w-full h-full object-cover opacity-20 pointer-events-none"
                  />
                  <div className="relative z-10 flex items-center justify-between gap-2 text-xs border-b border-white/10 pb-2.5">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-semibold">
                      <ExternalLink className="w-3.5 h-3.5" />
                      网页转链直达 · 零服务器视频负载
                    </span>
                    <span className="text-slate-400 truncate">
                      {providerMeta.label}原件 · 免用户登录
                    </span>
                  </div>

                  <div className="relative z-10 my-auto max-w-xl mx-auto text-center space-y-3.5 py-2">
                    <div className="text-sm sm:text-lg font-bold text-white leading-snug">
                      【{activeEpisode.code}】{activeEpisode.title}
                    </div>
                    <div className="text-xs text-slate-300/90 leading-relaxed">
                      为保障播放流畅并零占用服务器带宽，点击下方按钮将通过网页转链直达{' '}
                      <strong className="text-white">{providerMeta.label}</strong> 原视频目录播放；右侧题库与配套讲义同步保留在当前页。
                    </div>
                    {streamInfo?.extractCode && (
                      <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/10 border border-white/15 text-xs text-slate-200">
                        <span>分享提取码：</span>
                        <code className="font-mono font-bold text-[#FF9BB8]">{streamInfo.extractCode}</code>
                        <button
                          onClick={() => {
                            navigator.clipboard?.writeText(streamInfo.extractCode || '').catch(() => {});
                            showToast(`已复制提取码 ${streamInfo.extractCode}`);
                          }}
                          className="text-[#4FD1FF] hover:underline"
                        >
                          复制
                        </button>
                      </div>
                    )}
                    <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                      <button
                        onClick={openShareRedirectPlay}
                        className="px-5 py-2.5 rounded-xl bg-[#FB7299] hover:bg-[#ff5e8c] text-white text-xs sm:text-sm font-bold shadow-lg inline-flex items-center gap-1.5 transition-colors"
                      >
                        <ExternalLink className="w-4 h-4" />
                        直达{providerMeta.label}播放本集原视频
                      </button>
                      <button
                        onClick={() => handleHandoutTransfer(course.shareSource?.provider || 'baidu')}
                        className="px-4 py-2.5 rounded-xl bg-white/12 hover:bg-white/20 border border-white/15 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
                      >
                        <Cloud className="w-4 h-4 text-[#4FD1FF]" />
                        跳转网盘手动转存讲义
                      </button>
                    </div>
                  </div>

                  <div className="relative z-10 text-[11px] text-slate-400 text-center mb-10 truncate">
                    原视频文件：{activeEpisode.remoteFileName}
                  </div>
                </div>
              ) : isDemoCanvasMode ? (
                /* 当分享源处于演示模式时，呈现课件板书画布 */
                <div className="absolute inset-0 rounded-t-xl overflow-hidden p-4 sm:p-6 flex flex-col justify-between bg-gradient-to-br from-[#161B26] via-[#121620] to-[#0D1017]">
                  <div className="flex items-center justify-between text-xs text-slate-300/80 border-b border-white/10 pb-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="px-2 py-0.5 rounded bg-[#00AEEC]/20 text-[#4FD1FF] font-semibold shrink-0">
                        {currentQuestion?.module || activeEpisode.subjectLabel}
                      </span>
                      <span className="truncate text-slate-300">{currentQuestion?.source || course.title}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="px-1.5 py-0.5 rounded bg-white/10 text-slate-200 font-mono">
                        {questions.length > 0 ? `例题 ${currentQuestion?.id || 1} / ${questions.length}` : '待校准题目'}
                      </span>
                      <span className="hidden sm:inline text-slate-400">{providerMeta.label}透传流</span>
                    </div>
                  </div>

                  <div className="my-auto py-2 space-y-3 max-w-3xl">
                    <div className="text-sm sm:text-lg font-bold text-white leading-snug">
                      {currentQuestion?.slideTitle || activeEpisode.title}
                    </div>
                    <div className="rounded-lg bg-white/5 border border-white/10 p-3.5 space-y-2 text-xs sm:text-sm text-slate-200 leading-relaxed">
                      {(currentQuestion?.slideBoard || ['正在同步网盘分享视频流与课件板书...']).map((line, i) => (
                        <div key={i}>{line}</div>
                      ))}
                    </div>
                    {currentQuestion?.slideTip && (
                      <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#FB7299]/20 border border-[#FB7299]/40 text-xs text-[#FF9BB8] font-medium">
                        <span>⚡</span>
                        <span>{currentQuestion.slideTip}</span>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                /* 正在解析真实网盘流前的视频封面底图（绝不显示假板书或假进度） */
                <div className={`absolute inset-0 overflow-hidden bg-black ${isFullscreen ? 'rounded-none' : 'rounded-t-xl'}`}>
                  <img
                    src={`/api/courses/${course.id}/episodes/${activeEpisode.id}/cover?size=poster&v=${encodeURIComponent(course.updatedAt)}`}
                    alt=""
                    className="w-full h-full object-contain opacity-65"
                  />
                </div>
              )}

              {/* 转圈加载图标（视频流解析中 / 尚未加载完成 / 缓冲中） */}
              {(isVideoLoading || (useRealVideo && isBuffering)) && !isShareRedirectMode && !streamError && (
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2.5 z-10 bg-black/25">
                  <div className="w-12 h-12 rounded-full bg-black/70 backdrop-blur-xs border border-white/15 flex items-center justify-center shadow-lg">
                    <Loader2 className="w-6 h-6 animate-spin text-[#00AEEC]" />
                  </div>
                  <div className="px-3.5 py-1 rounded-full bg-black/70 text-white text-xs font-medium backdrop-blur-xs">
                    {isStreamResolving || !streamInfo
                      ? '正在解析网盘视频流...'
                      : useQuarkHdMp4
                        ? '正在加载夸克高清原画视频...'
                        : '正在加载视频分片...'}
                  </div>
                </div>
              )}

              {/* 浏览器策略静音起播后的一键开启声音提示 */}
              {autoMutedNotice && isPlaying && useRealVideo && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleMute();
                  }}
                  className="absolute top-3 left-3 z-20 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/75 hover:bg-[#FB7299] text-white text-xs font-semibold border border-white/20 shadow-lg backdrop-blur-xs transition-colors"
                >
                  <VolumeX className="w-3.5 h-3.5" />
                  <span>已静音自动播放 · 点击开启声音</span>
                </button>
              )}

              {/* 中央播放键 */}
              {!isPlaying && !isVideoLoading && !isBuffering && !handoutIntroVisible && !isShareRedirectMode && !streamError && (
                <button
                  onClick={togglePlay}
                  aria-label="播放视频"
                  className="absolute inset-0 m-auto w-14 h-14 rounded-full bg-black/55 hover:bg-[#FB7299] text-white flex items-center justify-center transition-all backdrop-blur-xs border border-white/20 shadow-lg"
                >
                  <Play className="w-7 h-7 fill-current ml-0.5" />
                </button>
              )}

              {/* 底部控制条 + 加载条 / 真实分段题目进度条 */}
              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/65 to-transparent pt-7 pb-2.5 px-3 sm:px-4 z-20">
                {isVideoLoading ? (
                  <div className="relative py-2 cursor-wait" title="正在加载视频时长与分片...">
                    <div className="relative h-1.5 w-full rounded-full bg-white/20 overflow-hidden">
                      <div className="kg-loading-bar absolute inset-y-0 left-0 w-2/5 rounded-full bg-gradient-to-r from-[#00AEEC] via-[#FB7299] to-[#00AEEC]" />
                    </div>
                  </div>
                ) : (
                  <div
                    className="relative py-2 cursor-pointer"
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                      seekTo(ratio * totalDuration);
                    }}
                  >
                    <div className="relative h-1.5 w-full rounded-full bg-white/25 flex gap-0.5">
                      {questions.length > 0 ? (
                        questions.map((q) => {
                          const widthPct = ((q.endSec - q.startSec) / totalDuration) * 100;
                          let fillPct = 0;
                          if (currentTime >= q.endSec) fillPct = 100;
                          else if (currentTime > q.startSec) {
                            fillPct = ((currentTime - q.startSec) / Math.max(1, q.endSec - q.startSec)) * 100;
                          }
                          const active = currentQuestion?.id === q.id;
                          return (
                            <div
                              key={q.id}
                              style={{ width: `${widthPct}%` }}
                              className="h-full bg-white/25 rounded-full overflow-hidden"
                              title={`Q${q.id} · ${formatTime(q.startSec)} ${q.module}`}
                            >
                              <div
                                className={`h-full ${active ? 'bg-[#FB7299]' : 'bg-[#00AEEC]'}`}
                                style={{ width: `${fillPct}%` }}
                              />
                            </div>
                          );
                        })
                      ) : (
                        <div className="h-full w-full rounded-full overflow-hidden bg-white/25">
                          <div
                            className="h-full bg-[#FB7299]"
                            style={{ width: `${Math.min(100, (currentTime / Math.max(1, totalDuration)) * 100)}%` }}
                          />
                        </div>
                      )}
                      <div
                        className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-white border-2 border-[#FB7299] shadow"
                        style={{ left: `${Math.min(100, (currentTime / Math.max(1, totalDuration)) * 100)}%` }}
                      />
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 text-xs text-white/90 pt-0.5">
                  <div className="flex items-center gap-1.5 sm:gap-2.5">
                    <button
                      onClick={togglePlay}
                      disabled={isVideoLoading}
                      className="hover:text-[#FB7299] disabled:opacity-50 p-1"
                      title={isVideoLoading ? '视频加载中' : isPlaying ? '暂停' : '播放'}
                    >
                      {isVideoLoading ? (
                        <Loader2 className="w-4 h-4 animate-spin text-[#00AEEC]" />
                      ) : isPlaying ? (
                        <Pause className="w-4 h-4 fill-current" />
                      ) : (
                        <Play className="w-4 h-4 fill-current" />
                      )}
                    </button>

                    {/* 上一题 | 当前题号下拉选听 | 下一题 */}
                    <div className="inline-flex items-center gap-1 relative">
                      <button
                        onClick={() => {
                          setQuestionPickerOpen(false);
                          jumpQuestion(-1);
                        }}
                        disabled={questions.length === 0}
                        className="inline-flex items-center px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 disabled:opacity-40 transition-colors"
                      >
                        上一题
                      </button>

                      <div className="relative">
                        <button
                          type="button"
                          disabled={questions.length === 0}
                          onClick={(e) => {
                            e.stopPropagation();
                            setQuestionPickerOpen((v) => !v);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded bg-[#FB7299]/25 hover:bg-[#FB7299]/40 border border-[#FB7299]/45 text-white font-semibold tabular-nums disabled:opacity-40 transition-colors"
                          title="点击展开题目列表，快速选择要听的题目序号"
                        >
                          <span>
                            {questions.length > 0
                              ? `第 ${currentQuestion?.id ?? 1} / ${questions.length} 题`
                              : '第 0 题'}
                          </span>
                          <span className="text-[10px] opacity-85">{questionPickerOpen ? '▴' : '▾'}</span>
                        </button>

                        {questionPickerOpen && questions.length > 0 && (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="absolute left-1/2 -translate-x-1/2 bottom-full mb-2 z-40 w-72 sm:w-80 rounded-xl bg-[#141822]/95 backdrop-blur-md border border-white/15 shadow-2xl overflow-hidden text-left"
                          >
                            <div className="px-3 py-2 border-b border-white/10 flex items-center justify-between text-[11px] text-slate-300">
                              <span className="font-semibold text-white">选择要听的题目序号（共 {questions.length} 题）</span>
                              <button
                                type="button"
                                onClick={() => setQuestionPickerOpen(false)}
                                className="text-slate-400 hover:text-white"
                              >
                                关闭
                              </button>
                            </div>
                            <div className="max-h-56 overflow-y-auto p-1.5 space-y-0.5">
                              {questions.map((q) => {
                                const active = q.id === currentQuestion?.id;
                                return (
                                  <button
                                    key={q.id}
                                    type="button"
                                    onClick={() => {
                                      setQuestionPickerOpen(false);
                                      setRightTab('current');
                                      seekTo(q.startSec + 1);
                                      showToast(`已跳转到第 ${q.id} 题（${formatTime(q.startSec)}）`);
                                    }}
                                    className={`w-full text-left px-2.5 py-2 rounded-lg flex items-center gap-2 transition-colors ${
                                      active
                                        ? 'bg-[#FB7299] text-white font-semibold'
                                        : 'text-slate-200 hover:bg-white/10'
                                    }`}
                                  >
                                    <span
                                      className={`px-1.5 py-0.5 rounded text-[11px] font-mono shrink-0 ${
                                        active ? 'bg-white/25 text-white' : 'bg-white/10 text-[#7ADFFF]'
                                      }`}
                                    >
                                      第{q.id}题
                                    </span>
                                    <span className="truncate flex-1 text-[11px]">
                                      {q.stem.replace(/\s+/g, ' ')}
                                    </span>
                                    <span
                                      className={`font-mono text-[10px] shrink-0 ${
                                        active ? 'text-white/90' : 'text-slate-400'
                                      }`}
                                    >
                                      {formatTime(q.startSec)}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>

                      <button
                        onClick={() => {
                          setQuestionPickerOpen(false);
                          jumpQuestion(1);
                        }}
                        disabled={questions.length === 0}
                        className="inline-flex items-center px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 disabled:opacity-40 transition-colors"
                      >
                        下一题
                      </button>
                    </div>

                    <span className="font-mono tabular-nums text-white/85">
                      {isVideoLoading ? '加载中...' : `${formatTime(currentTime)} / ${formatTime(totalDuration)}`}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    {(dynamicQualities.length > 0 || isHlsMode || useQuarkHdMp4) && (streamInfo?.provider === 'baidu' || streamInfo?.provider === 'quark') && (
                      <div className="relative">
                        <button
                          onClick={() => {
                            setQuestionPickerOpen(false);
                            setQualityMenuOpen((v) => !v);
                          }}
                          title="切换视频画质（显示该视频实际可用分辨率）"
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded transition-colors ${
                            autoDowngraded
                              ? 'bg-amber-500/30 text-amber-200 border border-amber-400/40'
                              : qualityMenuOpen
                                ? 'bg-[#00AEEC] text-white'
                                : useQuarkHdMp4
                                  ? 'bg-[#FB7299]/25 text-[#FFD0DF] border border-[#FB7299]/40 hover:bg-[#FB7299]/40'
                                  : 'bg-white/10 hover:bg-white/20 text-white'
                          }`}
                        >
                          <span>
                            {selectedQualityOption
                              ? qualityMode === 'auto'
                                ? `自动·${selectedQualityOption.shortLabel}`
                                : selectedQualityOption.shortLabel
                              : qualityMode === 'auto'
                                ? `自动·${QUALITY_META[activeQuality].short}`
                                : streamInfo?.actualQuality &&
                                    streamInfo.actualQuality !== activeQuality &&
                                    streamInfo.actualQuality in QUALITY_META
                                  ? `实际·${QUALITY_META[streamInfo.actualQuality as ConcreteQuality].short}`
                                  : useQuarkHdMp4
                                    ? `原画·${nativeResLabel || QUALITY_META[activeQuality].short}`
                                    : QUALITY_META[activeQuality].short}
                          </span>
                        </button>

                        {qualityMenuOpen && (
                          <div className="absolute right-0 bottom-full mb-2 z-40 w-60 rounded-xl bg-[#181B22]/95 border border-white/15 shadow-2xl backdrop-blur-md overflow-hidden text-left">
                            <div className="px-3 py-2 border-b border-white/10 flex items-center justify-between text-[11px] text-slate-300">
                              <span className="font-semibold text-white">清晰度切换</span>
                              <span className="text-[10px] text-slate-400">
                                {dynamicQualities.length > 0 ? '按本视频实际档位' : '低画质更流畅'}
                              </span>
                            </div>
                            <div className="p-1.5 space-y-0.5">
                              <button
                                onClick={() => handleSelectQuality('auto')}
                                className={`w-full text-left px-2.5 py-1.5 rounded-lg transition-colors flex items-center justify-between gap-2 ${
                                  qualityMode === 'auto'
                                    ? 'bg-[#00AEEC] text-white font-semibold'
                                    : 'text-slate-200 hover:bg-white/10'
                                }`}
                              >
                                <div className="min-w-0">
                                  <div className="text-xs">自动（弱网降画质）</div>
                                  <div className={`text-[10px] ${qualityMode === 'auto' ? 'text-white/85' : 'text-slate-400'}`}>
                                    当前：{selectedQualityOption ? selectedQualityOption.label : QUALITY_META[activeQuality].label}
                                  </div>
                                </div>
                                {qualityMode === 'auto' && <Check className="w-3.5 h-3.5 shrink-0" />}
                              </button>
                              {dynamicQualities.length > 0
                                ? dynamicQualities.map((opt) => {
                                    const selected =
                                      qualityMode !== 'auto' && selectedQualityOption?.id === opt.id;
                                    const resText =
                                      opt.width && opt.height ? `${opt.width}×${opt.height}` : opt.shortLabel;
                                    const descText =
                                      opt.format === 'mp4'
                                        ? `${resText} · 原生 MP4 清晰板书`
                                        : `${resText} · 省流 HLS · 弱网流畅`;
                                    return (
                                      <button
                                        key={`${opt.id}-${opt.format}`}
                                        onClick={() => handleSelectQuality(opt.id as ConcreteQuality)}
                                        className={`w-full text-left px-2.5 py-1.5 rounded-lg transition-colors flex items-center justify-between gap-2 ${
                                          selected
                                            ? 'bg-[#FB7299] text-white font-semibold'
                                            : 'text-slate-200 hover:bg-white/10'
                                        }`}
                                      >
                                        <div className="min-w-0">
                                          <div className="text-xs">{opt.label}</div>
                                          <div className={`text-[10px] ${selected ? 'text-white/85' : 'text-slate-400'}`}>
                                            {descText}
                                          </div>
                                        </div>
                                        {selected && <Check className="w-3.5 h-3.5 shrink-0" />}
                                      </button>
                                    );
                                  })
                                : (['M3U8_AUTO_1080', 'M3U8_AUTO_720', 'M3U8_AUTO_480', 'M3U8_AUTO_360'] as ConcreteQuality[]).map(
                                    (qKey) => {
                                      const meta = QUALITY_META[qKey];
                                      const selected = qualityMode === qKey;
                                      return (
                                        <button
                                          key={qKey}
                                          onClick={() => handleSelectQuality(qKey)}
                                          className={`w-full text-left px-2.5 py-1.5 rounded-lg transition-colors flex items-center justify-between gap-2 ${
                                            selected
                                              ? 'bg-[#FB7299] text-white font-semibold'
                                              : 'text-slate-200 hover:bg-white/10'
                                          }`}
                                        >
                                          <div className="min-w-0">
                                            <div className="text-xs">{meta.label}</div>
                                            <div className={`text-[10px] ${selected ? 'text-white/85' : 'text-slate-400'}`}>
                                              {meta.desc}
                                            </div>
                                          </div>
                                          {selected && <Check className="w-3.5 h-3.5 shrink-0" />}
                                        </button>
                                      );
                                    }
                                  )}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                    <button onClick={cycleSpeed} className="px-2 py-0.5 rounded hover:bg-white/15 font-mono" title="切换倍速">
                      {speed}x
                    </button>
                    {useRealVideo && (
                      <button
                        type="button"
                        onClick={toggleMute}
                        className="p-1.5 rounded hover:bg-white/15 text-white/90 hover:text-white transition-colors"
                        title={isMuted ? '开启声音' : '静音'}
                        aria-label={isMuted ? '开启声音' : '静音'}
                      >
                        {isMuted ? <VolumeX className="w-4 h-4 text-[#FB7299]" /> : <Volume2 className="w-4 h-4" />}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setIsTheaterMode((v) => !v)}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium transition-colors ${
                        isTheaterMode
                          ? 'bg-[#FB7299] text-white hover:bg-[#ff5e8c]'
                          : 'bg-white/10 hover:bg-white/20 text-white/95'
                      }`}
                      title={isTheaterMode ? '退出放大分栏刷题模式 (Esc)' : '放大视频窗口并在右侧并排显示题目与选项（不遮挡视频）'}
                      aria-label={isTheaterMode ? '退出放大分栏' : '放大刷题'}
                    >
                      {isTheaterMode ? <Minimize2 className="w-3.5 h-3.5" /> : <PanelRight className="w-3.5 h-3.5" />}
                      <span className="hidden sm:inline">{isTheaterMode ? '退出放大' : '放大刷题'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void toggleFullscreen()}
                      className="inline-flex items-center p-1.5 rounded hover:bg-white/15 text-white/90 hover:text-white transition-colors"
                      title={isFullscreen ? '退出全屏 (Esc)' : isTheaterMode ? '分栏真全屏 (F)' : '纯视频全屏 (F)'}
                      aria-label={isFullscreen ? '退出全屏' : '全屏播放'}
                    >
                      {isFullscreen ? <Minimize className="w-4 h-4" /> : <Maximize className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* 移出播放窗口外：流加载异常提示条 & 换题自动暂停提示条（手机端绝不遮挡视频或被裁切） */}
            {streamError && (
              <div className="px-3 sm:px-4 py-2.5 bg-rose-50 border-t border-rose-200 text-rose-700 text-xs flex flex-wrap items-center justify-between gap-2">
                <span className="leading-snug flex-1 min-w-[200px] font-medium">{streamError}</span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => {
                      streamRetryRef.current = 0;
                      void fetchStreamInfo(course.id, activeEpisode.id);
                    }}
                    className="px-2.5 py-1 rounded-md bg-rose-600 hover:bg-rose-700 text-white font-semibold transition-colors"
                  >
                    重试
                  </button>
                  {streamInfo?.shareDeepUrl && (
                    <button
                      onClick={openShareRedirectPlay}
                      className="px-2.5 py-1 rounded-md bg-white border border-rose-300 text-rose-600 hover:bg-rose-100 font-semibold transition-colors"
                    >
                      跳转原网盘
                    </button>
                  )}
                </div>
              </div>
            )}

            {autoPauseBanner && (
              <div className="px-3 sm:px-4 py-2 bg-[#FB7299]/10 border-t border-[#FB7299]/30 text-[#FB7299] text-xs font-semibold flex flex-wrap items-center justify-between gap-2">
                <span>已切入新题目，视频已自动暂停，请先思考/作答</span>
                <button
                  onClick={togglePlay}
                  className="px-3 py-1 rounded-md bg-[#FB7299] hover:bg-[#ff5e8c] text-white transition-colors shrink-0"
                >
                  继续听讲 ▶
                </button>
              </div>
            )}

            {/* 播放器底部速记条 */}
            <div
              className={
                isTheaterMode
                  ? 'hidden'
                  : 'px-3 sm:px-4 py-2.5 border-t border-[#E3E5E7] bg-white rounded-b-xl flex flex-wrap items-center justify-between gap-2.5 text-xs'
              }
            >
              <div className="flex flex-wrap items-center gap-3 text-[#61666D]">
                <span>
                  当前定位：
                  <strong className="text-[#FB7299]">
                    {questions.length > 0 ? `第 ${currentQuestion?.id || 1} 题 · ${stageLabel}` : '网盘原视频 · 题目待校准'}
                  </strong>
                </span>
                <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={autoPauseOnQuestion}
                    onChange={(e) => setAutoPauseOnQuestion(e.target.checked)}
                    className="accent-[#FB7299]"
                  />
                  <span className="text-[#18191C]">换题自动暂停</span>
                </label>
              </div>

              <div className="flex items-center flex-1 sm:flex-initial sm:w-80 bg-[#F6F7F8] border border-[#E3E5E7] rounded-lg overflow-hidden">
                <input
                  type="text"
                  value={quickNoteText}
                  onChange={(e) => setQuickNoteText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      void handleCreateNote(quickNoteText);
                    }
                  }}
                  placeholder="在当前进度记一条考公笔记..."
                  className="flex-1 bg-transparent px-3 py-1.5 text-xs text-[#18191C] outline-none min-w-0"
                />
                <button
                  onClick={() => handleCreateNote(quickNoteText)}
                  className="px-3.5 py-1.5 bg-[#00AEEC] hover:opacity-90 text-white font-medium shrink-0"
                >
                  记笔记
                </button>
              </div>
            </div>
          </div>

          <div className={isTheaterMode ? 'hidden' : 'space-y-3.5'}>
          {/* 3. 学习操作栏（标记掌握 + 错题本 + 自选网盘转存讲义） */}
          <div className="flex flex-wrap items-center justify-between gap-3 py-2 border-b border-[#E3E5E7] text-xs">
            <div className="flex flex-wrap items-center gap-2 sm:gap-3">
              <button
                onClick={() => {
                  setMasteredMap((prev) => ({ ...prev, [qKey]: !prev[qKey] }));
                  showToast(masteredMap[qKey] ? '已取消掌握标记' : `第 ${currentQuestion?.id} 题已标记为掌握`);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border font-medium transition-colors ${
                  masteredMap[qKey]
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-600'
                    : 'bg-white border-[#E3E5E7] hover:border-[#FB7299]'
                }`}
              >
                <Check className="w-3.5 h-3.5" />
                <span>{masteredMap[qKey] ? '本题已掌握' : '标记本题已掌握'}</span>
              </button>

              <button
                onClick={handleAddWrongbookManual}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-[#E3E5E7] hover:border-[#FB7299] font-medium transition-colors"
              >
                <BookOpen className="w-3.5 h-3.5 text-[#FB7299]" />
                <span>加入错题本</span>
              </button>

              <div className="relative">
                <button
                  onClick={() => setBarDriveMenuOpen((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border font-semibold transition-colors ${
                    savedDrives.length > 0
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-600'
                      : 'bg-[#FB7299]/15 border-[#FB7299]/50 text-[#FB7299] hover:bg-[#FB7299] hover:text-white'
                  }`}
                >
                  <Cloud className="w-3.5 h-3.5" />
                  <span>{savedDrives.length > 0 ? `✓ 讲义已转存 (${savedDrives.length})` : '一键转存本课讲义'}</span>
                  <span>▾</span>
                </button>
                {barDriveMenuOpen && (
                  <div className="absolute left-0 top-full mt-1.5 z-30 w-52 rounded-xl bg-white border border-[#E3E5E7] shadow-xl p-1.5 space-y-0.5">
                    <div className="px-2 py-1 text-[#61666D] font-medium">选择讲义转存目标：</div>
                    {availableHandoutDrives.map((d) => {
                      const label = CLOUD_PROVIDER_META[d].label;
                      const color = CLOUD_PROVIDER_META[d].color;
                      const done = savedDrives.includes(d);
                      return (
                        <button
                          key={d}
                          onClick={() => handleHandoutTransfer(d)}
                          className="w-full px-2.5 py-2 rounded-lg hover:bg-[#F6F7F8] flex items-center justify-between text-left"
                        >
                          <span className="inline-flex items-center gap-2 font-medium text-[#18191C]">
                            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: color }} />
                            {label}
                          </span>
                          <span className={done ? 'text-emerald-600 font-semibold' : 'text-[#00AEEC]'}>
                            {done ? '✓ 已转存' : '转存'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 转存本集视频 */}
              <button
                onClick={openShareRedirectPlay}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#00AEEC]/12 border border-[#00AEEC]/40 text-[#00AEEC] hover:bg-[#00AEEC] hover:text-white font-semibold transition-colors"
                title="打开本集视频所在的网盘分享目录并复制提取码，一键转存视频"
              >
                <Video className="w-3.5 h-3.5" />
                <span>转存本集视频</span>
              </button>

              {/* 按视频位置寻找讲义 */}
              <button
                onClick={() => setNearbyHandoutsOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-[#E3E5E7] hover:border-[#00AEEC] hover:text-[#00AEEC] font-medium transition-colors"
                title="根据当前视频在网盘中的目录位置，由近到远查找同目录与附近讲义"
              >
                <FolderSearch className="w-3.5 h-3.5 text-[#00AEEC]" />
                <span>按视频位置找讲义</span>
              </button>
            </div>

            <div className="text-[#61666D] flex items-center gap-2">
              <span>{streamInfo?.note || '网盘分享实时透传 · 零本地缓存'}</span>
            </div>
          </div>

          {/* 3.5 视频下方横向选集条（仅系列课程显示） */}
          {course.isSeries && course.episodes.length > 1 && (
            <div className="rounded-xl bg-white border border-[#E3E5E7] shadow-xs overflow-hidden">
              <div className="px-4 py-2.5 border-b border-[#E3E5E7] bg-[#F6F7F8]/70 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-1 h-4 rounded-full bg-[#FB7299] shrink-0" />
                  <span className="font-bold text-sm text-[#18191C] shrink-0">视频选集</span>
                  <span className="font-mono text-[#61666D]">
                    ({course.episodes.findIndex((e) => e.id === activeEpisode.id) + 1}/{course.episodes.length})
                  </span>
                  <span className="hidden sm:inline text-[#61666D] truncate">· {course.title}</span>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  {course.episodes.length > 15 && (
                    <input
                      type="text"
                      value={episodeFilter}
                      onChange={(e) => setEpisodeFilter(e.target.value)}
                      placeholder="筛选选集（如 申论/第3套）"
                      className="w-36 sm:w-44 rounded-md bg-white border border-[#E3E5E7] focus:border-[#00AEEC] px-2 py-1 text-xs outline-none"
                    />
                  )}
                  <label className="inline-flex items-center gap-1.5 cursor-pointer select-none text-[#61666D]">
                    <span>自动连播</span>
                    <input
                      type="checkbox"
                      checked={autoNext}
                      onChange={(e) => setAutoNext(e.target.checked)}
                      className="accent-[#00AEEC]"
                    />
                  </label>
                  <div className="inline-flex items-center gap-1">
                    <button
                      onClick={() => playlistScrollRef.current?.scrollBy({ left: -240, behavior: 'smooth' })}
                      className="w-6 h-6 rounded-md border border-[#E3E5E7] bg-white hover:border-[#00AEEC] flex items-center justify-center"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => playlistScrollRef.current?.scrollBy({ left: 240, behavior: 'smooth' })}
                      className="w-6 h-6 rounded-md border border-[#E3E5E7] bg-white hover:border-[#00AEEC] flex items-center justify-center"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              <div ref={playlistScrollRef} className="p-3 overflow-x-auto scroll-smooth">
                <div className="flex items-stretch gap-2.5 w-max">
                  {(() => {
                    const kw = episodeFilter.trim().toLowerCase();
                    const filtered = course.episodes.filter((ep) => {
                      if (!kw) return true;
                      return (
                        ep.title.toLowerCase().includes(kw) ||
                        ep.code.toLowerCase().includes(kw) ||
                        ep.handoutFileName.toLowerCase().includes(kw)
                      );
                    });
                    const activeIdx = filtered.findIndex((ep) => ep.id === activeEpisode.id);
                    const effectiveLimit = Math.max(visibleEpLimit, activeIdx >= 0 ? activeIdx + 12 : 24);
                    const shown = filtered.slice(0, effectiveLimit);
                    const remaining = filtered.length - shown.length;
                    return (
                      <>
                        {shown.map((ep) => {
                          const active = ep.id === activeEpisode.id;
                          const epQCount = ep.questionCount;
                          return (
                            <button
                              key={ep.id}
                              onClick={() => handleSelectEpisode(ep)}
                              className={`group w-[212px] shrink-0 text-left rounded-lg border overflow-hidden transition-all flex flex-col ${
                                active
                                  ? 'bg-[#FB7299]/10 border-[#FB7299] shadow-xs'
                                  : 'bg-[#F6F7F8] border-[#E3E5E7] hover:border-[#00AEEC]'
                              }`}
                            >
                              <div className="relative aspect-video w-full bg-[#141822] overflow-hidden">
                                <img
                                  src={`/api/courses/${course.id}/episodes/${ep.id}/cover?size=thumb&v=${encodeURIComponent(course.updatedAt)}`}
                                  width={320}
                                  height={180}
                                  fetchPriority="low"
                                  alt={ep.title}
                                  loading="lazy"
                                  decoding="async"
                                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                                />
                                <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/35 pointer-events-none" />
                                <span
                                  className={`absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded text-[11px] font-mono font-bold ${
                                    active ? 'bg-[#FB7299] text-white' : 'bg-black/65 text-white'
                                  }`}
                                >
                                  {ep.code}
                                </span>
                                {active ? (
                                  <span className="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded bg-[#FB7299] text-white text-[11px] font-semibold">
                                    播放中
                                  </span>
                                ) : epQCount > 0 ? (
                                  <span className="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded bg-emerald-600/90 text-white text-[11px] font-medium">
                                    {epQCount} 题
                                  </span>
                                ) : null}
                                <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/65 text-slate-100 text-[10px] font-mono">
                                  {ep.durationSec > 0 ? formatTime(ep.durationSec) : '云端直链'}
                                </span>
                              </div>
                              <div className="p-2 flex-1 flex flex-col justify-between">
                                <div className={`text-xs leading-snug line-clamp-2 ${active ? 'text-[#FB7299] font-semibold' : 'text-[#18191C]'}`}>
                                  {ep.title}
                                </div>
                              </div>
                            </button>
                          );
                        })}
                        {remaining > 0 && (
                          <button
                            onClick={() => setVisibleEpLimit((n) => Math.max(n, effectiveLimit) + 30)}
                            className="w-[150px] shrink-0 rounded-lg border border-dashed border-[#C9CCD0] hover:border-[#00AEEC] bg-[#F6F7F8] hover:bg-[#00AEEC]/5 text-[#61666D] hover:text-[#00AEEC] p-3 flex flex-col items-center justify-center gap-1.5 text-xs font-semibold transition-colors"
                          >
                            <span>加载更多选集</span>
                            <span className="text-[11px] font-normal text-[#9499A0]">剩余 {remaining} 集</span>
                          </button>
                        )}
                      </>
                    );
                  })()}
                </div>
              </div>
            </div>
          )}

          {/* 4. 视频下方：我的考公笔记（网站可读取 JSON + 下载/转存） & AI 考点提炼 */}
          <div className="rounded-xl bg-white border border-[#E3E5E7] overflow-hidden shadow-xs">
            <div className="flex items-center gap-6 px-4 border-b border-[#E3E5E7] text-xs font-semibold">
              <button
                onClick={() => setBottomTab('notes')}
                className={`py-3 border-b-2 ${
                  bottomTab === 'notes' ? 'border-[#FB7299] text-[#FB7299]' : 'border-transparent text-[#61666D]'
                }`}
              >
                我的考公笔记 ({notes.length})
              </button>
              <button
                onClick={() => setBottomTab('summary')}
                className={`py-3 border-b-2 ${
                  bottomTab === 'summary' ? 'border-[#00AEEC] text-[#00AEEC]' : 'border-transparent text-[#61666D]'
                }`}
              >
                课程分享源与解析信息
              </button>
            </div>

            {bottomTab === 'notes' ? (
              <div className="p-4 space-y-3.5 text-xs">
                {/* 网站可读格式工具条：预览 / 导出(下载+转存) / 导入 */}
                <div className="rounded-xl bg-[#F6F7F8] border border-[#E3E5E7] p-3 flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="px-2 py-0.5 rounded bg-[#00AEEC]/15 text-[#00AEEC] font-mono font-semibold shrink-0">
                      kg-notes v1.0
                    </span>
                    <span className="text-[#61666D] truncate">标准化网站可读格式，支持下载或免授权转存至网盘</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => setJsonPreviewOpen((v) => !v)}
                      className="px-2.5 py-1 rounded-md border border-[#E3E5E7] bg-white hover:border-[#00AEEC] hover:text-[#00AEEC] font-medium"
                    >
                      {jsonPreviewOpen ? '收起 JSON' : '预览可读 JSON'}
                    </button>

                    <div className="relative">
                      <button
                        onClick={() => setNoteExportMenuOpen((v) => !v)}
                        className="px-2.5 py-1 rounded-md bg-[#FB7299] text-white font-semibold hover:opacity-90"
                      >
                        导出笔记 ▾
                      </button>
                      {noteExportMenuOpen && (
                        <div className="absolute right-0 top-full mt-1.5 z-30 w-56 rounded-xl bg-white border border-[#E3E5E7] shadow-xl p-1.5 space-y-0.5">
                          <div className="px-2 py-1 text-[#61666D] font-medium">下载到本地</div>
                          <button
                            onClick={() => downloadNotesFile('json')}
                            className="w-full px-2.5 py-2 rounded-lg hover:bg-[#F6F7F8] flex items-center justify-between"
                          >
                            <span className="inline-flex items-center gap-1.5 font-medium">
                              <Download className="w-3.5 h-3.5 text-[#00AEEC]" /> 网站可读格式 (.json)
                            </span>
                            <span className="text-[#00AEEC]">下载</span>
                          </button>
                          <button
                            onClick={() => downloadNotesFile('md')}
                            className="w-full px-2.5 py-2 rounded-lg hover:bg-[#F6F7F8] flex items-center justify-between"
                          >
                            <span className="inline-flex items-center gap-1.5 font-medium">
                              <Download className="w-3.5 h-3.5 text-[#00AEEC]" /> Markdown 文档 (.md)
                            </span>
                            <span className="text-[#00AEEC]">下载</span>
                          </button>
                          <div className="my-1 border-t border-[#E3E5E7]" />
                          <div className="px-2 py-1 text-[#61666D] font-medium">转存到网盘（免授权）</div>
                          {configuredProviders.map((p) => (
                            <button
                              key={p}
                              onClick={() => transferNotesToCloud(p)}
                              className="w-full px-2.5 py-2 rounded-lg hover:bg-[#F6F7F8] flex items-center justify-between"
                            >
                              <span className="inline-flex items-center gap-2 font-medium">
                                <span className="w-2 h-2 rounded-full" style={{ backgroundColor: CLOUD_PROVIDER_META[p].color }} />
                                {CLOUD_PROVIDER_META[p].label}
                              </span>
                              <span className="text-[#FB7299] inline-flex items-center gap-0.5">
                                转存 <ExternalLink className="w-3 h-3" />
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <label className="px-2.5 py-1 rounded-md border border-[#E3E5E7] bg-white hover:border-emerald-500 hover:text-emerald-600 font-medium cursor-pointer">
                      <span>导入 .json</span>
                      <input type="file" accept=".json" onChange={handleImportNotes} className="hidden" />
                    </label>
                  </div>
                </div>

                {jsonPreviewOpen && (
                  <pre className="p-3 rounded-xl bg-[#F6F7F8] border border-[#E3E5E7] font-mono text-xs overflow-x-auto max-h-56 text-[#18191C]">
                    {JSON.stringify(readableNotesPayload, null, 2)}
                  </pre>
                )}

                {/* 新增结构化笔记 */}
                <div className="rounded-xl bg-[#F6F7F8]/70 border border-[#E3E5E7] p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[#61666D]">标签：</span>
                      {NOTE_TAGS.map((tag) => (
                        <button
                          key={tag}
                          onClick={() => setSelectedNoteTag(tag)}
                          className={`px-2 py-0.5 rounded-md transition-colors ${
                            selectedNoteTag === tag
                              ? 'bg-[#FB7299]/15 text-[#FB7299] font-semibold'
                              : 'bg-white border border-[#E3E5E7] text-[#61666D]'
                          }`}
                        >
                          {tag}
                        </button>
                      ))}
                    </div>

                    <div className="inline-flex items-center gap-1 bg-white border border-[#E3E5E7] rounded-md px-2 py-0.5">
                      <span className="text-[#FB7299]">▶</span>
                      <input
                        type="text"
                        value={noteTimeInput}
                        onChange={(e) => setNoteTimeInput(e.target.value)}
                        className="w-11 bg-transparent font-mono text-center outline-none"
                      />
                      <button
                        onClick={() => setNoteTimeInput(formatTime(currentTime))}
                        className="text-[#00AEEC] hover:underline pl-1 border-l border-[#E3E5E7]"
                      >
                        取当前
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={structuredNoteText}
                      onChange={(e) => setStructuredNoteText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          const m = /^(\d{1,3}):(\d{1,2})$/.exec(noteTimeInput.trim());
                          const sec = m ? Number(m[1]) * 60 + Number(m[2]) : Math.floor(currentTime);
                          void handleCreateNote(structuredNoteText, sec);
                        }
                      }}
                      placeholder="写下你的个人讲解、答题思路或易错坑点..."
                      className="flex-1 rounded-lg bg-white border border-[#E3E5E7] focus:border-[#00AEEC] px-3 py-2 outline-none"
                    />
                    <button
                      onClick={() => {
                        const m = /^(\d{1,3}):(\d{1,2})$/.exec(noteTimeInput.trim());
                        const sec = m ? Number(m[1]) * 60 + Number(m[2]) : Math.floor(currentTime);
                        handleCreateNote(structuredNoteText, sec);
                      }}
                      className="px-4 py-2 rounded-lg bg-[#00AEEC] hover:opacity-90 text-white font-semibold shrink-0"
                    >
                      保存笔记
                    </button>
                  </div>
                </div>

                {/* 笔记列表 */}
                <div className="space-y-2">
                  {notes.length === 0 ? (
                    <div className="py-5 text-center text-[#9499A0]">暂无本集笔记，随时记录时间点笔记。</div>
                  ) : (
                    notes.map((n) => (
                      <div
                        key={n.id}
                        className="p-3 rounded-xl bg-[#F6F7F8]/60 border border-[#E3E5E7] flex items-start justify-between gap-3"
                      >
                        <div className="space-y-1.5 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              onClick={() => seekTo(n.timestampSec)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#00AEEC]/15 text-[#00AEEC] hover:bg-[#00AEEC] hover:text-white font-mono font-semibold transition-colors"
                            >
                              ▶ {formatTime(n.timestampSec)}
                            </button>
                            <span
                              className={`px-1.5 py-0.5 rounded font-semibold ${
                                n.tag === '个人讲解'
                                  ? 'bg-[#FB7299]/15 text-[#FB7299]'
                                  : 'bg-white border border-[#E3E5E7] text-[#61666D]'
                              }`}
                            >
                              {n.tag}
                            </span>
                            <span className="text-[#61666D]">关联第 {n.questionId} 题</span>
                          </div>
                          <div className="text-xs sm:text-[13px] leading-relaxed text-[#18191C]">{n.content}</div>
                        </div>
                        <button
                          onClick={() => handleDeleteNote(n.id)}
                          className="text-[#9499A0] hover:text-rose-500 p-1 shrink-0"
                          title="删除"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            ) : (
              <div className="p-4 space-y-3 text-xs text-[#61666D] leading-relaxed">
                <div>
                  <strong className="text-[#18191C]">分享链接来源：</strong>
                  {providerMeta.label} · <code className="font-mono">{course.shareSource?.shareUrl}</code>
                </div>
                <div>
                  <strong className="text-[#18191C]">网盘目录路径：</strong>
                  <code className="font-mono">{course.shareSource?.folderPath}</code>
                </div>
                {isAdmin && (
                  <>
                    <div>
                      <strong className="text-[#18191C]">目录指纹：</strong>
                      <code className="font-mono">{course.shareSource?.fingerprint}</code>（最近同步：
                      {course.shareSource?.lastSyncedAt}）
                    </div>
                    <div>
                      <strong className="text-[#18191C]">存储策略：</strong>
                      后端纯流式 Range 透传，不下载或占用本地视频空间；分享源目录变化时自动通过 SSE 实时推送更新。
                    </div>
                  </>
                )}
                {activeEpisode.handoutFiles && activeEpisode.handoutFiles.length > 0 && (
                  <div className="pt-2 border-t border-[#E3E5E7] space-y-2">
                    <div className="font-bold text-[#18191C]">
                      本集已匹配讲义清单（共 {activeEpisode.handoutFiles.length} 份）
                    </div>
                    <div className="space-y-1.5">
                      {activeEpisode.handoutFiles.map((hf) => (
                        <div
                          key={hf.id}
                          className="p-2.5 rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-medium text-[#18191C] truncate" title={hf.name}>
                              {hf.name}
                            </div>
                            <div className="text-[11px] text-[#9499A0] truncate">
                              {hf.matchReason || '配套讲义'}
                              {hf.size > 0 ? ` · ${(hf.size / 1024 / 1024).toFixed(2)}MB` : ''}
                              {hf.folderPath ? ` · ${hf.folderPath}` : ''}
                            </div>
                          </div>
                          {hf.transferUrl && (
                            <a
                              href={hf.transferUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={() =>
                                void api.trackEvent({
                                  type: 'handout_transfer',
                                  courseId: course.id,
                                  episodeId: activeEpisode.id,
                                  provider: course.shareSource?.provider || 'baidu',
                                })
                              }
                              className="px-2.5 py-1 rounded-md bg-[#FB7299]/15 text-[#FB7299] hover:bg-[#FB7299] hover:text-white font-semibold shrink-0 transition-colors"
                            >
                              转存原件
                            </a>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
          </div>
        </section>

        {/* ================= 右栏：仿 B 站 UP主紧凑头像 + 题目与选项 / 申论整卷材料 ================= */}
        <aside
          className={
            isTheaterMode
              ? 'w-full lg:w-[400px] xl:w-[440px] shrink-0 h-[46vh] lg:h-full bg-white border-t lg:border-t-0 lg:border-l border-[#E3E5E7] flex flex-col overflow-hidden'
              : 'space-y-3.5 lg:sticky lg:top-[72px] min-w-0'
          }
        >
          {/* 放大刷题模式顶部条 / 普通模式仿 B 站 UP 主紧凑头像栏 */}
          {isTheaterMode ? (
            <div className="px-3.5 py-2.5 bg-[#F6F7F8] border-b border-[#E3E5E7] flex items-center justify-between gap-2 shrink-0">
              <div className="min-w-0">
                <div className="text-xs font-bold text-[#18191C] truncate" title={`【${activeEpisode.code}】${activeEpisode.title}`}>
                  【{activeEpisode.code}】{activeEpisode.title}
                </div>
                <div className="text-[11px] text-[#61666D] flex items-center gap-2">
                  <span>放大分栏刷题 · 不遮挡视频</span>
                  <label className="inline-flex items-center gap-1 cursor-pointer select-none text-[#18191C]">
                    <input
                      type="checkbox"
                      checked={autoPauseOnQuestion}
                      onChange={(e) => setAutoPauseOnQuestion(e.target.checked)}
                      className="accent-[#FB7299]"
                    />
                    <span>换题暂停</span>
                  </label>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (document.fullscreenElement) {
                    void document.exitFullscreen().catch(() => {});
                  }
                  setIsTheaterMode(false);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-[#E3E5E7] hover:border-[#FB7299] hover:text-[#FB7299] text-xs font-semibold text-[#18191C] shrink-0 transition-colors"
              >
                <Minimize2 className="w-3.5 h-3.5" />
                <span>退出放大</span>
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3 px-1">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-11 h-11 rounded-full bg-gradient-to-tr from-[#00AEEC] to-[#FB7299] flex items-center justify-center text-white font-bold text-base shrink-0 shadow-xs ring-2 ring-[#FB7299]/25">
                  师
                </div>
                <div className="min-w-0 leading-tight space-y-0.5">
                  <div className="flex items-center gap-1.5">
                    <span className="font-bold text-sm text-[#18191C] truncate">{course.teacher} · 公考主讲</span>
                    <span className="px-1.5 py-0.5 rounded bg-[#FB7299]/15 text-[#FB7299] text-xs font-medium shrink-0">讲师</span>
                  </div>
                  <div className="text-xs text-[#61666D] truncate">
                    {course.examCategory} · 共 {course.episodes.length} 集已同步
                  </div>
                </div>
              </div>
              <span className="px-2.5 py-1 rounded-full bg-[#00AEEC]/15 text-[#00AEEC] text-xs font-medium shrink-0">
                {stageLabel}
              </span>
            </div>
          )}

          {/* 右侧主卡片 */}
          <div
            className={
              isTheaterMode
                ? 'flex-1 min-h-0 overflow-y-auto bg-white flex flex-col'
                : 'rounded-xl bg-white border border-[#E3E5E7] shadow-xs overflow-hidden flex flex-col'
            }
          >
            {/* 顶部标签：行测 2 标签 / 申论 3 标签（独立整卷给定材料分页） */}
            <div
              className={`grid ${isShenlun ? 'grid-cols-3' : 'grid-cols-2'} border-b border-[#E3E5E7] bg-[#F6F7F8]/60 text-xs font-semibold`}
            >
              <button
                onClick={() => setRightTab('current')}
                className={`py-3 text-center border-b-2 flex items-center justify-center gap-1.5 ${
                  rightTab === 'current'
                    ? 'border-[#FB7299] text-[#FB7299] bg-white'
                    : 'border-transparent text-[#61666D] hover:text-[#18191C]'
                }`}
              >
                <span>当前题目</span>
                <span className="px-1.5 py-0.5 rounded-full bg-[#FB7299]/15 text-[#FB7299]">
                  {questions.length > 0 ? `${currentQuestion?.id || 1}/${questions.length}` : '0'}
                </span>
              </button>

              {isShenlun && (
                <button
                  onClick={() => setRightTab('materials')}
                  className={`py-3 text-center border-b-2 flex items-center justify-center gap-1.5 ${
                    rightTab === 'materials'
                      ? 'border-[#FB7299] text-[#FB7299] bg-white'
                      : 'border-transparent text-[#61666D] hover:text-[#18191C]'
                  }`}
                >
                  <span>给定材料</span>
                  <span className="px-1.5 py-0.5 rounded-full bg-[#00AEEC]/15 text-[#00AEEC]">{materials.length}</span>
                </button>
              )}

              <button
                onClick={() => setRightTab('questions')}
                className={`py-3 text-center border-b-2 flex items-center justify-center gap-1.5 ${
                  rightTab === 'questions'
                    ? 'border-[#FB7299] text-[#FB7299] bg-white'
                    : 'border-transparent text-[#61666D] hover:text-[#18191C]'
                }`}
              >
                <span>本集题单 ({questions.length})</span>
              </button>
            </div>

            {/* 面板 1：当前题目与选项（无题干时展示配套讲义；仅管理员可见服务器识别上传按钮） */}
            {rightTab === 'current' && !currentQuestion && (
              <div className="p-5 space-y-4 text-xs">
                <div className="rounded-xl bg-[#F6F7F8] border border-[#E3E5E7] p-4 space-y-2.5">
                  <div className="font-bold text-sm text-[#18191C] flex items-center justify-between gap-2">
                    <span>
                      {autoCalibrating
                        ? isAdmin
                          ? '正在自动读取讲义并切分题目...'
                          : '正在加载本集配套题目...'
                        : '本集配套讲义已就绪'}
                    </span>
                    {autoCalibrating && <RefreshCw className="w-4 h-4 animate-spin text-[#00AEEC] shrink-0" />}
                  </div>
                  <p className="text-[#61666D] leading-relaxed">
                    视频文件：<span className="font-mono text-[#18191C]">{activeEpisode.remoteFileName}</span>
                    {!autoCalibrating && !autoCalibrateMsg && (
                      <>
                        <br />
                        本集暂未录入随堂电子题卡，可直接转存下方配套讲义对照听课。
                      </>
                    )}
                    {autoCalibrateMsg && (
                      <>
                        <br />
                        <span className={autoCalibrating ? 'text-[#00AEEC] font-medium' : 'text-amber-600'}>
                          {autoCalibrateMsg}
                        </span>
                      </>
                    )}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {isAdmin && (
                      <button
                        disabled={autoCalibrating}
                        onClick={() => void runAutoCalibrate(true)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#FB7299] hover:opacity-90 disabled:opacity-50 text-white font-semibold transition-opacity"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${autoCalibrating ? 'animate-spin' : ''}`} />
                        <span>{autoCalibrating ? '正在读取讲义...' : '从 OpenList / 网盘读取讲义自动校准'}</span>
                      </button>
                    )}
                    <button
                      onClick={() => setNearbyHandoutsOpen(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-[#E3E5E7] hover:border-[#00AEEC] text-[#18191C] font-medium"
                    >
                      <FolderSearch className="w-3.5 h-3.5 text-[#00AEEC]" />
                      <span>按视频位置找讲义</span>
                    </button>
                    <button
                      onClick={() => {
                        setFeedbackDefaultCat('missing_questions');
                        setFeedbackOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-[#E3E5E7] hover:border-[#FB7299] text-[#61666D] hover:text-[#FB7299] font-medium"
                    >
                      <MessageSquareWarning className="w-3.5 h-3.5" />
                      <span>纠错反馈</span>
                    </button>
                  </div>
                </div>

                {activeEpisode.handoutFiles && activeEpisode.handoutFiles.length > 0 && (
                  <div className="space-y-2">
                    <div className="font-bold text-[#18191C] flex items-center justify-between">
                      <span>本集配套讲义（{activeEpisode.handoutFiles.length} 份）</span>
                      <span className="text-[#00AEEC] font-normal">已自动分配</span>
                    </div>
                    <div className="space-y-2 max-h-80 overflow-y-auto">
                      {activeEpisode.handoutFiles.map((hf) => (
                        <div
                          key={hf.id}
                          className="p-3 rounded-xl bg-white border border-[#E3E5E7] hover:border-[#00AEEC]/60 flex items-center justify-between gap-2.5"
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="font-semibold text-[#18191C] truncate" title={hf.name}>
                              {hf.name}
                            </div>
                            <div className="text-[11px] text-[#61666D]">
                              {hf.matchReason || '配套讲义'}
                              {hf.size > 0 ? ` · ${(hf.size / 1024 / 1024).toFixed(2)}MB` : ''}
                            </div>
                          </div>
                          {hf.transferUrl && (
                            <a
                              href={hf.transferUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={() =>
                                void api.trackEvent({
                                  type: 'handout_transfer',
                                  courseId: course.id,
                                  episodeId: activeEpisode.id,
                                  provider: course.shareSource?.provider || 'baidu',
                                })
                              }
                              className="px-2.5 py-1.5 rounded-lg bg-[#FB7299] text-white font-semibold shrink-0 hover:opacity-90"
                            >
                              转存讲义
                            </a>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {rightTab === 'current' && currentQuestion && (
              <div className="flex flex-col">
                {isAdmin && activeEpisode.questionBankRef && activeEpisode.questionBankRef.storage !== 'local' && (
                  <div className="px-4 py-1.5 bg-emerald-50/80 border-b border-emerald-100 flex items-center justify-between gap-2 text-[11px] text-emerald-700">
                    <span className="truncate" title={activeEpisode.questionBankRef.remotePath}>
                      ☁️ 云端题库已绑定（
                      {activeEpisode.questionBankRef.storage === 'openlist' ? 'OpenList' : '百度网盘'} · 零本地存储）：
                      <code className="font-mono">{activeEpisode.questionBankRef.remotePath.split('/').pop()}</code>
                    </span>
                    <button
                      disabled={autoCalibrating}
                      onClick={() => void runAutoCalibrate(true)}
                      className="shrink-0 text-emerald-700 hover:text-[#FB7299] font-semibold underline disabled:opacity-50"
                    >
                      {autoCalibrating ? '同步中...' : '重识别上传'}
                    </button>
                  </div>
                )}
                <div className="px-4 py-2.5 border-b border-[#E3E5E7]/70 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="px-2 py-0.5 rounded bg-[#00AEEC]/15 text-[#00AEEC] font-semibold shrink-0">
                      {currentQuestion.module}
                    </span>
                    <span className="text-[#61666D] truncate">{currentQuestion.source}</span>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <span className="font-mono text-[#61666D] bg-[#F6F7F8] px-2 py-0.5 rounded">
                      {formatTime(currentQuestion.startSec)} - {formatTime(currentQuestion.endSec)}
                    </span>
                    <label className="inline-flex items-center gap-1 cursor-pointer select-none">
                      <span className="text-[#61666D]">{isShenlun ? '先思考' : '先做题'}</span>
                      <input
                        type="checkbox"
                        checked={quizMode}
                        onChange={(e) => setQuizMode(e.target.checked)}
                        className="accent-[#00AEEC]"
                      />
                    </label>
                    <button
                      onClick={() => {
                        setFeedbackDefaultCat('wrong_answer');
                        setFeedbackOpen(true);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[#E3E5E7] text-[#61666D] hover:border-[#FB7299] hover:text-[#FB7299] transition-colors"
                      title="发现本题答案、题干或时间点有误？点击提交纠错反馈"
                    >
                      <MessageSquareWarning className="w-3 h-3" />
                      <span>纠错反馈</span>
                    </button>
                  </div>
                </div>

                <div className="p-4 sm:p-5 space-y-4">
                  <div className="text-sm sm:text-[15px] leading-7 text-[#18191C] font-medium">
                    {currentQuestion.id}. {currentQuestion.stem}
                  </div>

                  {/* 行测：A/B/C/D 选项 */}
                  {!isShenlun && currentQuestion.options && (
                    <div className="space-y-2.5">
                      {currentQuestion.options.map((opt) => {
                        let cardCls = 'border-[#E3E5E7] bg-[#F6F7F8]/60 hover:border-[#00AEEC]';
                        let badgeCls = 'bg-white border border-[#E3E5E7] text-[#18191C]';
                        let statusTag = '';
                        if (revealAnswer) {
                          if (opt.key === currentQuestion.correct) {
                            cardCls = 'border-emerald-500/70 bg-emerald-50';
                            badgeCls = 'bg-emerald-500 text-white border-emerald-500';
                            statusTag = '✓ 正确';
                          } else if (chosenOption === opt.key && opt.key !== currentQuestion.correct) {
                            cardCls = 'border-rose-500/70 bg-rose-50';
                            badgeCls = 'bg-rose-500 text-white border-rose-500';
                            statusTag = '✗ 错选';
                          }
                        }
                        return (
                          <button
                            key={opt.key}
                            onClick={() => saveAnswer(currentQuestion, opt.key)}
                            className={`w-full text-left p-2.5 rounded-lg border transition-all flex items-start gap-2.5 text-xs sm:text-sm ${cardCls}`}
                          >
                            <span className={`w-6 h-6 rounded-full flex items-center justify-center font-bold text-xs shrink-0 mt-0.5 ${badgeCls}`}>
                              {opt.key}
                            </span>
                            <span className="flex-1 leading-snug text-[#18191C]">{opt.text}</span>
                            {statusTag && (
                              <span
                                className={`text-xs font-semibold shrink-0 ${
                                  statusTag.includes('正确') ? 'text-emerald-600' : 'text-rose-600'
                                }`}
                              >
                                {statusTag}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* 申论：作答要求 + 跳转整卷独立材料入口（不混排材料） */}
                  {isShenlun && (
                    <div className="space-y-3">
                      <div className="rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3.5 py-2.5 text-xs leading-relaxed flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[#18191C]/90">{currentQuestion.requirement}</span>
                        {currentQuestion.scoreBadge && (
                          <span className="px-2 py-0.5 rounded bg-[#FB7299]/15 text-[#FB7299] font-semibold shrink-0">
                            {currentQuestion.scoreBadge}
                          </span>
                        )}
                      </div>

                      {materials.length > 0 && (
                        <button
                          onClick={() => setRightTab('materials')}
                          className="w-full px-3.5 py-2.5 rounded-lg border border-[#E3E5E7] bg-[#F6F7F8]/60 hover:border-[#00AEEC] flex items-center justify-between gap-2 text-xs transition-colors"
                        >
                          <span className="inline-flex items-center gap-2 font-semibold text-[#18191C]">
                            <FileText className="w-4 h-4 text-[#00AEEC]" />
                            查看本卷完整给定材料（共 {materials.length} 篇）
                          </span>
                          <span className="text-[#00AEEC] font-semibold shrink-0">独立分页阅读 →</span>
                        </button>
                      )}

                      <label className="block space-y-1.5 text-xs font-medium text-[#61666D]">
                        我的作答
                        <textarea
                          className="mt-2 block w-full resize-y rounded-lg border border-[#E3E5E7] bg-white p-3 text-sm leading-6 text-[#18191C] focus:border-[#00AEEC] focus:outline-none"
                          rows={5}
                          maxLength={20000}
                          placeholder="在这里写下你的答案"
                          value={drafts[qKey] ?? chosenOption ?? ''}
                          onChange={e => {
                            const value = e.target.value;
                            setDrafts(prev => ({ ...prev, [qKey]: value }));
                          }}
                        />
                      </label>
                      <button
                        className="rounded-lg bg-[#00AEEC] px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
                        disabled={!(drafts[qKey] ?? chosenOption)?.trim()}
                        onClick={() => saveAnswer(currentQuestion, drafts[qKey] ?? chosenOption ?? '')}
                      >
                        {user ? '保存并同步作答' : '提交作答'}
                      </button>
                      {!revealAnswer && (
                        <button
                          onClick={() => setShenlunRevealed((prev) => ({ ...prev, [qKey]: true }))}
                          className="w-full py-2 rounded-lg border border-dashed border-[#00AEEC]/60 bg-[#00AEEC]/5 hover:bg-[#00AEEC]/10 text-[#00AEEC] text-xs font-semibold"
                        >
                          点击对照老师参考采分点
                        </button>
                      )}
                    </div>
                  )}

                  {/* 细粒度讲解节点速跳 */}
                  {currentQuestion.anchors.length > 0 && (
                    <div className="pt-1">
                      <div className="text-xs text-[#61666D] mb-1.5">本题讲解节点速跳：</div>
                      <div className="flex flex-wrap gap-1.5 text-xs">
                        {currentQuestion.anchors.map((a, idx) => (
                          <button
                            key={idx}
                            onClick={() => seekTo(a.timeSec)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#F6F7F8] border border-[#E3E5E7] hover:border-[#FB7299] hover:text-[#FB7299]"
                          >
                            <span className="text-[#FB7299]">▶</span>
                            <span>{a.label}</span>
                            <span className="font-mono text-[#61666D]">{formatTime(a.timeSec)}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* 解析/采分点框 */}
                  {revealAnswer && (
                    <div className="rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] p-3.5 space-y-1.5 text-xs leading-relaxed">
                      <div className="flex items-center justify-between">
                        <span
                          className={`font-bold ${
                            !isShenlun && chosenOption && chosenOption !== currentQuestion.correct
                              ? 'text-rose-600'
                              : 'text-emerald-600'
                          }`}
                        >
                          {isShenlun
                            ? '参考采分点与作答思路'
                            : chosenOption
                              ? chosenOption === currentQuestion.correct
                                ? `回答正确！答案：${currentQuestion.correct}`
                                : `你选了 ${chosenOption}，正确答案：${currentQuestion.correct}`
                              : `正确答案：${currentQuestion.correct}`}
                        </span>
                        <span className="text-[#61666D]">老师思路同步</span>
                      </div>
                      {isShenlun ? (
                        <div className="space-y-1.5 text-[#18191C]/90">
                          {(currentQuestion.keyPoints || []).map((pt, i) => (
                            <div key={i}>{pt}</div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-[#18191C]/90">{currentQuestion.analysis}</div>
                      )}
                    </div>
                  )}
                </div>

                {/* 底部题号切换 */}
                <div className="px-4 py-3 border-t border-[#E3E5E7] bg-[#F6F7F8]/50 flex items-center justify-between gap-2 text-xs">
                  <button
                    onClick={() => jumpQuestion(-1)}
                    className="px-2.5 py-1 rounded-md border border-[#E3E5E7] bg-white hover:border-[#FB7299] hover:text-[#FB7299] font-medium"
                  >
                    ← 上一题
                  </button>
                  <div className="flex items-center gap-1.5">
                    {questions.map((item) => {
                      const active = item.id === currentQuestion.id;
                      const ans = userAnswers[`${activeEpisode.id}:${item.id}`];
                      let cls = 'bg-white border-[#E3E5E7] text-[#61666D] hover:border-[#00AEEC]';
                      if (active) cls = 'bg-[#FB7299] border-[#FB7299] text-white font-bold';
                      else if (ans && isShenlun) cls = 'bg-sky-50 border-sky-400 text-sky-600 font-semibold';
                      else if (ans && ans === item.correct) cls = 'bg-emerald-50 border-emerald-400 text-emerald-600 font-semibold';
                      else if (ans && ans !== item.correct) cls = 'bg-rose-50 border-rose-400 text-rose-600 font-semibold';
                      return (
                        <button
                          key={item.id}
                          onClick={() => seekTo(item.startSec + 2)}
                          className={`w-6 h-6 rounded-full border text-xs flex items-center justify-center ${cls}`}
                        >
                          {item.id}
                        </button>
                      );
                    })}
                  </div>
                  <button
                    onClick={() => jumpQuestion(1)}
                    className="px-2.5 py-1 rounded-md border border-[#E3E5E7] bg-white hover:border-[#FB7299] hover:text-[#FB7299] font-medium"
                  >
                    下一题 →
                  </button>
                </div>
              </div>
            )}

            {/* 面板 2（申论独立分页）：整卷完整纯净原卷材料（不按题目拆分、无采分句高亮） */}
            {rightTab === 'materials' && isShenlun && (
              <div className="flex flex-col">
                <div className="px-4 py-2.5 border-b border-[#E3E5E7] bg-[#F6F7F8]/60 text-xs">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {materials.map((m, idx) => (
                      <button
                        key={m.id}
                        onClick={() => setMaterialPageIdx(idx)}
                        className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                          idx === materialPageIdx
                            ? 'bg-[#FB7299] text-white'
                            : 'bg-white border border-[#E3E5E7] text-[#61666D] hover:border-[#00AEEC] hover:text-[#00AEEC]'
                        }`}
                      >
                        {m.title}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="p-4 sm:p-5 text-sm leading-7 text-[#18191C] min-h-[340px] max-h-[500px] overflow-y-auto space-y-3">
                  {materials[materialPageIdx] ? (
                    <>
                      <div className="text-xs font-semibold text-[#00AEEC] pb-1.5 border-b border-[#E3E5E7]">
                        {materials[materialPageIdx].fullTitle}
                      </div>
                      {materials[materialPageIdx].paragraphs.map((p, idx) => (
                        <p key={idx} className="indent-7">
                          {p}
                        </p>
                      ))}
                    </>
                  ) : (
                    <div className="text-center text-[#9499A0] py-10">本集暂未录入给定材料</div>
                  )}
                </div>

                <div className="px-4 py-3 border-t border-[#E3E5E7] bg-[#F6F7F8]/60 flex items-center justify-between text-xs">
                  <button
                    disabled={materialPageIdx === 0}
                    onClick={() => setMaterialPageIdx((p) => Math.max(0, p - 1))}
                    className="px-2.5 py-1 rounded-md border border-[#E3E5E7] bg-white disabled:opacity-40 hover:border-[#00AEEC]"
                  >
                    ← 上一页
                  </button>
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-[#61666D]">
                      第 {materialPageIdx + 1} / {Math.max(1, materials.length)} 页
                    </span>
                    <button onClick={() => setRightTab('current')} className="text-[#FB7299] hover:underline font-medium">
                      返回当前题目
                    </button>
                  </div>
                  <button
                    disabled={materialPageIdx >= materials.length - 1}
                    onClick={() => setMaterialPageIdx((p) => Math.min(materials.length - 1, p + 1))}
                    className="px-2.5 py-1 rounded-md border border-[#E3E5E7] bg-white disabled:opacity-40 hover:border-[#00AEEC]"
                  >
                    下一页 →
                  </button>
                </div>
              </div>
            )}

            {/* 面板 3：本集题单 */}
            {rightTab === 'questions' && (
              <div className="p-3 space-y-1.5 max-h-[520px] overflow-y-auto text-xs">
                {questions.map((q) => {
                  const active = q.id === currentQuestion?.id;
                  return (
                    <button
                      key={q.id}
                      onClick={() => {
                        seekTo(q.startSec + 2);
                        setRightTab('current');
                      }}
                      className={`w-full text-left px-3 py-2.5 rounded-lg border flex items-center justify-between gap-2 transition-colors ${
                        active ? 'bg-[#FB7299]/10 border-[#FB7299]/40' : 'border-transparent hover:bg-[#F6F7F8]'
                      }`}
                    >
                      <div className="min-w-0 flex-1 flex items-center gap-1.5">
                        <span className="font-mono text-[#61666D]">{formatTime(q.startSec)}</span>
                        <span className="px-1.5 py-0.5 rounded bg-[#F1F2F3] font-medium shrink-0">{q.module}</span>
                        <span className={`truncate ${active ? 'text-[#FB7299] font-semibold' : 'text-[#18191C]'}`}>
                          第{q.id}题 · {q.stem}
                        </span>
                      </div>
                      <span className={active ? 'text-[#FB7299] font-semibold shrink-0' : 'text-[#61666D] shrink-0'}>
                        {active ? '讲解中' : q.scoreBadge?.split('·')[0] || '跳转'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* 移出播放窗口外：开课前自选网盘一键转存讲义全屏居中提示卡（点进视频即显示，手机端完整展示不裁切） */}
      {handoutIntroVisible && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
          onClick={dismissHandoutAndPlay}
        >
          <div
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-2xl bg-[#181B22] border border-white/15 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="h-1 w-full bg-gradient-to-r from-[#FB7299] via-[#FF9BB8] to-[#00AEEC]" />
            <div className="p-4 sm:p-5 space-y-3.5 text-left">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#FB7299]/20 text-[#FF9BB8] font-semibold">
                  <FileText className="w-3.5 h-3.5" />
                  开课前建议 · 配套讲义
                </span>
                <div className="flex items-center gap-2">
                  <span className="text-slate-400 hidden sm:inline">支持站点 · 免费公益运营</span>
                  <button
                    onClick={dismissHandoutAndPlay}
                    aria-label="关闭提示"
                    className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <h2 className="text-base sm:text-lg font-bold text-white leading-snug">
                  积极转存讲义，助力网站服务器运营
                </h2>
                <p className="text-xs text-slate-300/90 leading-relaxed">
                  转存可以转化为网盘返利用于网站服务器开销，请积极保存。配合讲义使用更方便，学习效率更高。
                </p>
              </div>

              <div className="rounded-xl bg-white/5 border border-white/10 px-3 py-2.5 flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-[#FB7299]/20 text-[#FF9BB8] flex items-center justify-center font-bold text-xs shrink-0">
                  PDF
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs sm:text-sm font-medium text-white truncate" title={activeEpisode.handoutFileName}>
                    {activeEpisode.handoutFileName}
                  </div>
                  <div className="text-xs text-slate-400">{activeEpisode.handoutMeta}</div>
                </div>
              </div>

              {activeEpisode.handoutFiles && activeEpisode.handoutFiles.length > 1 && (
                <div className="rounded-xl bg-white/5 border border-white/10 px-3 py-2 space-y-1 max-h-28 overflow-y-auto text-xs">
                  <div className="text-slate-400">本集已自动匹配 {activeEpisode.handoutFiles.length} 份配套讲义：</div>
                  {activeEpisode.handoutFiles.map((hf) => (
                    <div key={hf.id} className="flex items-center justify-between gap-2 text-slate-200">
                      <span className="truncate" title={hf.name}>• {hf.name}</span>
                      {hf.transferUrl && (
                        <a
                          href={hf.transferUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() =>
                            void api.trackEvent({
                              type: 'handout_transfer',
                              courseId: course.id,
                              episodeId: activeEpisode.id,
                              provider: course.shareSource?.provider || 'baidu',
                            })
                          }
                          className="text-[#4FD1FF] hover:underline shrink-0"
                        >
                          转存
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* 自选目标网盘胶囊 */}
              <div className="space-y-1.5">
                <div className="text-xs text-slate-400">选择转存目标网盘（免站内授权）：</div>
                <div className="flex flex-wrap gap-1.5">
                  {availableHandoutDrives.map((d) => {
                    const active = selectedHandoutDrive === d;
                    const done = savedDrives.includes(d);
                    const label = CLOUD_PROVIDER_META[d].label;
                    const color = CLOUD_PROVIDER_META[d].color;
                    return (
                      <button
                        key={d}
                        onClick={() => setSelectedHandoutDrive(d)}
                        className={`px-2.5 py-1 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-all ${
                          active
                            ? 'bg-[#00AEEC]/20 border-[#00AEEC] text-white'
                            : 'bg-white/5 border-white/10 text-slate-300 hover:border-white/30'
                        }`}
                      >
                        <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: color }} />
                        <span>{label}</span>
                        {done && <Check className="w-3 h-3 text-emerald-400" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-1">
                <button
                  onClick={() => handleHandoutTransfer(selectedHandoutDrive)}
                  className={`flex-1 px-4 py-2.5 rounded-xl text-white text-xs sm:text-sm font-bold shadow-lg flex items-center justify-center gap-1.5 transition-all ${
                    savedDrives.includes(selectedHandoutDrive)
                      ? 'bg-emerald-500'
                      : 'bg-[#FB7299] hover:bg-[#ff5e8c]'
                  }`}
                >
                  <Cloud className="w-4 h-4 shrink-0" />
                  <span>
                    {savedDrives.includes(selectedHandoutDrive)
                      ? '✓ 已转存该目标'
                      : `一键转存到 ${CLOUD_PROVIDER_META[selectedHandoutDrive].label}`}
                  </span>
                </button>
                <button
                  onClick={dismissHandoutAndPlay}
                  className="px-3.5 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-slate-200 text-xs font-medium transition-colors shrink-0"
                >
                  {savedDrives.length > 0 ? '开始听课 ▶' : '已做完，直接听课 →'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <NearbyHandoutsModal
        open={nearbyHandoutsOpen}
        courseId={course.id}
        episodeId={activeEpisode.id}
        onClose={() => setNearbyHandoutsOpen(false)}
      />

      <FeedbackModal
        open={feedbackOpen}
        courseId={course.id}
        courseTitle={course.title}
        episodeId={activeEpisode.id}
        episodeTitle={`${activeEpisode.code} ${activeEpisode.title}`}
        questionId={currentQuestion?.id}
        videoTimeSec={currentTime}
        defaultCategory={feedbackDefaultCat}
        onClose={() => setFeedbackOpen(false)}
      />
    </main>
  );
};
