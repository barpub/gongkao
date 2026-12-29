import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Link2,
  Lock,
  Megaphone,
  Pin,
  Play,
  Plus,
  QrCode,
  Radio,
  RefreshCw,
  Save,
  Search,
  Server,
  ShieldCheck,
  Square,
  Star,
  Trash2,
} from 'lucide-react';
import { api, formatBytes, setAuthToken } from '../services/api';
import { useApp } from '../context/AppContext';
import {
  CLOUD_PROVIDER_META,
  type AnalyticsSummary,
  type BaiduM3u8Quality,
  type CloudConfigView,
  type CloudProvider,
  type Course,
  type CourseQuestion,
  type EmbeddedOpenlistStatus,
  type ExamCategory,
  type ExamPaperCollection,
  type FeedbackItem,
  type ParseTask,
  type PlaybackMode,
  type ShareLinkGroup,
  type ShareSource,
} from '../types';

const PROVIDERS: CloudProvider[] = ['baidu', 'quark', 'uc', 'aliyun', '123pan'];
const EXAM_CATS: ExamCategory[] = ['国考', '省考', '事业编', '选调生', '三支一扶', '军队文职'];

const SYNC_STATUS_LABEL: Record<string, string> = {
  synced: '已同步',
  syncing: '同步中',
  changed: '已更新',
  error: '同步异常',
};

const PLAYBACK_MODE_LABEL: Record<PlaybackMode, string> = {
  baidu_m3u8: '智能自适应播放（自动选 M3U8 / 302 直链 / 网页转链 · 推荐）',
  share_redirect: '网页转链直达（零服务器带宽）',
  direct_url: '网盘直链播放（CDN 直连）',
  proxy_stream: '服务器 Range 代理流',
};

const EVENT_TYPE_META: Record<string, { label: string; cls: string }> = {
  video_play: { label: '观看视频', cls: 'bg-[#00AEEC]/15 text-[#00AEEC]' },
  share_open: { label: '转链播放', cls: 'bg-indigo-50 text-indigo-600' },
  handout_transfer: { label: '转存讲义', cls: 'bg-[#FB7299]/15 text-[#FB7299]' },
  note_transfer: { label: '转存笔记', cls: 'bg-emerald-50 text-emerald-600' },
};

export const AdminPage: React.FC = () => {
  const navigate = useNavigate();
  const { user, refreshUser, refreshSiteOverview, showToast, subscribeShareUpdates, subscribeSseReconnect } = useApp();

  const [tab, setTab] = useState<'analytics' | 'sources' | 'papers' | 'cloud' | 'import' | 'calibrate' | 'tasks' | 'feedback'>('analytics');
  const [adminLocked, setAdminLocked] = useState(false);
  const [lockReason, setLockReason] = useState('');
  const [loginPhone, setLoginPhone] = useState('garcin');
  const [loginPassword, setLoginPassword] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);

  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null);
  const [annEnabled, setAnnEnabled] = useState(true);
  const [annTitle, setAnnTitle] = useState('站点公告');
  const [annContent, setAnnContent] = useState('');
  const [annShowMetrics, setAnnShowMetrics] = useState(true);
  const [annUpdatedAt, setAnnUpdatedAt] = useState<string | undefined>(undefined);
  const [savingAnn, setSavingAnn] = useState(false);
  const [cloudCfg, setCloudCfg] = useState<CloudConfigView | null>(null);
  const [embeddedOl, setEmbeddedOl] = useState<EmbeddedOpenlistStatus | null>(null);
  const [shareGroups, setShareGroups] = useState<ShareLinkGroup[]>([]);
  const [papers, setPapers] = useState<ExamPaperCollection[]>([]);
  const [feedbacks, setFeedbacks] = useState<FeedbackItem[]>([]);
  const [feedbackPendingCount, setFeedbackPendingCount] = useState(0);
  const [feedbackFilter, setFeedbackFilter] = useState<'pending' | 'resolved' | 'all'>('pending');
  const [recalFbId, setRecalFbId] = useState<string | null>(null);
  const [wholeCal, setWholeCal] = useState<Awaited<ReturnType<typeof api.getWholeSiteCalibrationStatus>>['status'] | null>(null);
  const [paperSearchQ, setPaperSearchQ] = useState('');
  const [dailySync, setDailySync] = useState<Awaited<ReturnType<typeof api.getDailySyncStatus>>['dailySync'] | null>(null);
  const [demoCount, setDemoCount] = useState(0);
  const [errorCount, setErrorCount] = useState(0);
  const [groupBusy, setGroupBusy] = useState(false);
  const [replacingGroupUrl, setReplacingGroupUrl] = useState<string | null>(null);
  const [replaceNewUrl, setReplaceNewUrl] = useState('');
  const [replaceNewCode, setReplaceNewCode] = useState('');
  const [checkReport, setCheckReport] = useState<
    Array<{ shareUrl: string; provider: CloudProvider; courseCount: number; valid: boolean; message: string }>
  >([]);

  // Integrated cloud hub state
  const [selectedCloud, setSelectedCloud] = useState<CloudProvider>('baidu');
  const [olBusy, setOlBusy] = useState(false);
  const [showAdvancedCloud, setShowAdvancedCloud] = useState(false);
  const [showBaiduOauth, setShowBaiduOauth] = useState(false);

  // Baidu QR login state
  const [qrSign, setQrSign] = useState<string | null>(null);
  const [qrImage, setQrImage] = useState<string | null>(null);
  const [qrStatusText, setQrStatusText] = useState<string>('');
  const [qrLoading, setQrLoading] = useState(false);

  // Quark QR login state
  const [quarkQrSign, setQuarkQrSign] = useState<string | null>(null);
  const [quarkQrImage, setQuarkQrImage] = useState<string | null>(null);
  const [quarkQrStatusText, setQuarkQrStatusText] = useState<string>('');
  const [quarkQrLoading, setQuarkQrLoading] = useState(false);

  // Provider one-click mount form inputs
  const [mountPathInput, setMountPathInput] = useState('/kaogong/baidu/10faKFxAMIGbGmkZ6-PiHsg');
  const [mountRootFolder, setMountRootFolder] = useState('/');
  const [mountRefreshToken, setMountRefreshToken] = useState('');
  const [mountDownloadApi, setMountDownloadApi] = useState<'official' | 'crack' | 'crack_video'>('crack_video');
  const [provCookieInput, setProvCookieInput] = useState('');
  const [provUsername, setProvUsername] = useState('');
  const [provPassword, setProvPassword] = useState('');
  const [provShareKey, setProvShareKey] = useState('');
  const [provSharePwd, setProvSharePwd] = useState('');
  const [provToken, setProvToken] = useState('');
  const [provMountPath, setProvMountPath] = useState('/kaogong/quark/default');
  const [provRootFolder, setProvRootFolder] = useState('0');

  const [olUrl, setOlUrl] = useState('');
  const [olToken, setOlToken] = useState('');
  const [olRoot, setOlRoot] = useState('/kaogong/{provider}/{shareId}');
  const [olPassword, setOlPassword] = useState('');
  const [olUse302, setOlUse302] = useState(true);
  const [bdCookieInput, setBdCookieInput] = useState('');
  const [bdQuality, setBdQuality] = useState<BaiduM3u8Quality>('M3U8_AUTO_480');
  const [defaultMode, setDefaultMode] = useState<PlaybackMode>('baidu_m3u8');
  const [streamOriginInput, setStreamOriginInput] = useState('');
  const [savingCloud, setSavingCloud] = useState(false);
  const [testingOl, setTestingOl] = useState(false);
  const [olTestMsg, setOlTestMsg] = useState<string | null>(null);

  const [courses, setCourses] = useState<Course[]>([]);
  const [tasks, setTasks] = useState<ParseTask[]>([]);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [batchCalCourseId, setBatchCalCourseId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Source filter & pagination
  const [searchQ, setSearchQ] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'hidden' | 'pinned' | 'demo' | 'error'>('all');
  const [page, setPage] = useState(1);
  const PAGE_SIZE = 15;

  // One-click smart share import state
  const [smartRawText, setSmartRawText] = useState('');
  const [smartImporting, setSmartImporting] = useState(false);
  const [showManualImport, setShowManualImport] = useState(false);
  const [smartJob, setSmartJob] = useState<Awaited<ReturnType<typeof api.startSmartImport>>['job'] | null>(null);

  // New share source form (advanced manual single-course)
  const [title, setTitle] = useState('');
  const [examCategory, setExamCategory] = useState<ExamCategory>('国考');
  const [subject, setSubject] = useState<'xingce' | 'shenlun'>('xingce');
  const [subjectLabel, setSubjectLabel] = useState('行测');
  const [moduleName, setModuleName] = useState('资料分析');
  const [teacher, setTeacher] = useState('名师团队');
  const [provider, setProvider] = useState<CloudProvider>('baidu');
  const [shareUrl, setShareUrl] = useState('');
  const [extractCode, setExtractCode] = useState('');
  const [folderPath, setFolderPath] = useState('/');
  const [newPlaybackMode, setNewPlaybackMode] = useState<PlaybackMode>('baidu_m3u8');
  const [handoutUrls, setHandoutUrls] = useState<Partial<Record<CloudProvider, string>>>({});

  // Share-URL live update form state per source (do not clobber dirty edits on SSE refresh)
  const [editUrls, setEditUrls] = useState<Record<string, string>>({});
  const [editCodes, setEditCodes] = useState<Record<string, string>>({});
  const dirtyUrlsRef = useRef<Set<string>>(new Set());
  const [newEpNames, setNewEpNames] = useState<Record<string, string>>({});

  // Calibration state
  const [calCourseId, setCalCourseId] = useState('');
  const [calEpisodes, setCalEpisodes] = useState<Awaited<ReturnType<typeof api.getCalibration>>['episodes']>([]);
  const [calEpisodeId, setCalEpisodeId] = useState('');
  const [calQuestions, setCalQuestions] = useState<CourseQuestion[]>([]);
  const loadSequence = useRef(0);

  useEffect(() => {
    if (tab !== 'calibrate' || !calCourseId || adminLocked) return;
    const controller = new AbortController();
    setCalEpisodes([]);
    setCalEpisodeId('');
    setCalQuestions([]);
    void api.getCalibration(calCourseId, controller.signal).then(({ episodes }) => {
      if (controller.signal.aborted) return;
      setCalEpisodes(episodes);
      setCalEpisodeId(episodes[0]?.id ?? '');
      setCalQuestions(episodes[0]?.questions ?? []);
    }).catch(error => {
      if (!controller.signal.aborted) showToast(error.message);
    });
    return () => controller.abort();
  }, [tab, calCourseId, adminLocked, showToast]);

  const loadAll = useCallback(async () => {
    const seq = ++loadSequence.current;
    setRefreshing(true);
    try {
      const [aRes, cRes, tRes, cfgRes, olRes, grpRes, dailyRes, papersRes, fbRes, wholeRes, annRes] = await Promise.all([
        api.getAdminAnalytics(),
        api.listAdminCourses(undefined, true),
        api.listTasks(),
        api.getCloudConfig(),
        api.getEmbeddedOpenlistStatus().catch(() => null),
        api.listShareGroups().catch(() => null),
        api.getDailySyncStatus().catch(() => null),
        api.listAdminPapers().catch(() => null),
        api.listAdminFeedback().catch(() => null),
        api.getWholeSiteCalibrationStatus().catch(() => null),
        api.getAdminAnnouncement().catch(() => null),
      ]);
      if (seq !== loadSequence.current) return;
      setAdminLocked(false);
      setLockReason('');
      setAnalytics(aRes);
      if (annRes?.announcement) {
        setAnnEnabled(annRes.announcement.enabled);
        setAnnTitle(annRes.announcement.title);
        setAnnContent(annRes.announcement.content);
        setAnnShowMetrics(annRes.announcement.showMetrics);
        setAnnUpdatedAt(annRes.announcement.updatedAt);
      }
      setCourses(cRes.items);
      setTasks(tRes.items);
      setCloudCfg(cfgRes.config);
      setEmbeddedOl(olRes);
      if (grpRes) {
        setShareGroups(grpRes.groups);
        setDemoCount(grpRes.demoCount);
        setErrorCount(grpRes.errorCount);
      }
      if (dailyRes) {
        setDailySync(dailyRes.dailySync);
      }
      if (papersRes) {
        setPapers(papersRes.items);
      }
      if (fbRes) {
        setFeedbacks(fbRes.items);
        setFeedbackPendingCount(fbRes.pendingCount);
      }
      if (wholeRes) {
        setWholeCal(wholeRes.status);
      }
      setOlUrl(cfgRes.config.openlistBaseUrl);
      setOlRoot(cfgRes.config.openlistRoot);
      setOlUse302(cfgRes.config.openlistUse302);
      setBdQuality(cfgRes.config.baiduM3u8Quality);
      setDefaultMode(cfgRes.config.defaultPlaybackMode);
      setStreamOriginInput(cfgRes.config.streamOrigin || '');
      setProvider(cfgRes.config.activeProvider || 'baidu');

      setEditUrls((prev) => {
        const next: Record<string, string> = {};
        cRes.items.forEach((c) => {
          const s = c.shareSource;
          if (!s) return;
          next[s.id] = dirtyUrlsRef.current.has(s.id) && prev[s.id] !== undefined ? prev[s.id] : s.shareUrl;
        });
        return next;
      });
      setEditCodes((prev) => {
        const next: Record<string, string> = {};
        cRes.items.forEach((c) => {
          const s = c.shareSource;
          if (!s) return;
          next[s.id] = dirtyUrlsRef.current.has(`code:${s.id}`) && prev[s.id] !== undefined ? prev[s.id] : (s.extractCode || '');
        });
        return next;
      });

      setCalCourseId(previous => cRes.items.some(c => c.id === previous) ? previous : cRes.items[0]?.id ?? '');
    } catch (e) {
      if (seq !== loadSequence.current) return;
      const msg = (e as Error).message || '';
      if (/登录|权限|管理员|401|403/.test(msg)) {
        setAdminLocked(true);
        setLockReason(msg);
      } else {
        showToast(msg);
      }
    } finally {
      if (seq === loadSequence.current) setRefreshing(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll, user?.id]);

  useEffect(() => {
    const offShare = subscribeShareUpdates(() => {
      if (!adminLocked) void loadAll();
    });
    const offReconnect = subscribeSseReconnect(() => {
      if (!adminLocked) void loadAll();
    });
    return () => {
      offShare();
      offReconnect();
    };
  }, [subscribeShareUpdates, subscribeSseReconnect, loadAll, adminLocked]);

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoggingIn(true);
    try {
      const res = await api.adminLogin(loginPhone.trim(), loginPassword);
      setAuthToken(res.token);
      await refreshUser();
      setLoginPassword('');
      setAdminLocked(false);
      showToast('管理员登录成功，已进入实时调控与数据看板');
      await loadAll();
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setLoggingIn(false);
    }
  };

  const handleCreateSource = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const handoutLinks = PROVIDERS.map((p) => ({
        provider: p,
        url: (handoutUrls[p] || '').trim(),
      })).filter((item) => item.url.length > 0);

      await api.createSource({
        title: title.trim(),
        examCategory,
        subject,
        subjectLabel,
        module: moduleName.trim(),
        teacher: teacher.trim(),
        provider,
        shareUrl: shareUrl.trim(),
        extractCode: extractCode.trim() || undefined,
        folderPath: folderPath.trim() || '/',
        playbackMode: newPlaybackMode,
        published: true,
        handoutLinks: handoutLinks.length > 0 ? handoutLinks : undefined,
      });
      setTitle('');
      setShareUrl('');
      setExtractCode('');
      setFolderPath('/');
      setHandoutUrls({});
      showToast(`已接入 ${CLOUD_PROVIDER_META[provider].label} 分享源并实时推送前台`);
      await loadAll();
      setTab('sources');
    } catch (err) {
      showToast((err as Error).message);
    }
  };

  const handleControlCourse = async (
    courseId: string,
    patch: { published?: boolean; pinned?: boolean; playbackMode?: PlaybackMode }
  ) => {
    setSyncingId(courseId);
    try {
      const res = await api.updateCourseControl(courseId, patch);
      setCourses((prev) => prev.map((c) => (c.id === courseId ? { ...c, ...patch } : c)));
      showToast(`实时生效：${res.summary}`);
      await loadAll();
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setSyncingId(null);
    }
  };

  const handleSyncSource = async (sourceId: string) => {
    setSyncingId(sourceId);
    try {
      const res = await api.syncSource(sourceId);
      showToast(res.changed ? `检测到变化并实时同步：${res.changeSummary}` : `目录指纹一致，无新增变更`);
      await loadAll();
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setSyncingId(null);
    }
  };

  const handleUpdateShareUrl = async (source: ShareSource, simulateNewEpisode = false) => {
    setSyncingId(source.id);
    try {
      const nextUrl = editUrls[source.id] ?? source.shareUrl;
      const nextCode = editCodes[source.id] ?? source.extractCode;
      const simTitle = simulateNewEpisode
        ? newEpNames[source.id]?.trim() || `新增真题加餐课 (${new Date().toLocaleTimeString('zh-CN', { hour12: false })})`
        : undefined;
      const res = await api.updateSource(source.id, {
        shareUrl: nextUrl,
        extractCode: nextCode || undefined,
        simulateNewEpisodeTitle: simTitle,
      });
      dirtyUrlsRef.current.delete(source.id);
      dirtyUrlsRef.current.delete(`code:${source.id}`);
      showToast(`实时同步完成：${res.changeSummary}（已 SSE 推送至所有在线网页）`);
      setNewEpNames((prev) => ({ ...prev, [source.id]: '' }));
      await loadAll();
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setSyncingId(null);
    }
  };

  const handleDeleteSource = async (course: Course) => {
    if (!course.shareSource) return;
    if (!window.confirm(`确定移除课程《${course.title}》及其分享源吗？`)) return;
    setSyncingId(course.shareSource.id);
    try {
      await api.deleteSource(course.shareSource.id);
      showToast(`已移除课程《${course.title}》`);
      await loadAll();
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setSyncingId(null);
    }
  };

  const handleSaveAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAnn(true);
    try {
      const res = await api.updateAdminAnnouncement({
        enabled: annEnabled,
        title: annTitle.trim() || '站点公告',
        content: annContent.trim(),
        showMetrics: annShowMetrics,
      });
      setAnnEnabled(res.announcement.enabled);
      setAnnTitle(res.announcement.title);
      setAnnContent(res.announcement.content);
      setAnnShowMetrics(res.announcement.showMetrics);
      setAnnUpdatedAt(res.announcement.updatedAt);
      await refreshSiteOverview();
      showToast('网站公告已保存，并已实时推送到全站在线访客！');
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setSavingAnn(false);
    }
  };

  const handleSaveCloudConfig = async (applyModeToAll = false) => {
    setSavingCloud(true);
    try {
      const payload: Parameters<typeof api.updateCloudConfig>[0] = {
        openlistBaseUrl: olUrl.trim(),
        openlistRoot: olRoot.trim() || '/kaogong/{provider}/{shareId}',
        openlistUse302: olUse302,
        baiduM3u8Quality: bdQuality,
        defaultPlaybackMode: defaultMode,
        streamOrigin: streamOriginInput.trim(),
        applyModeToAll,
      };
      if (olToken.trim()) payload.openlistToken = olToken.trim();
      if (olPassword.trim()) payload.openlistPassword = olPassword.trim();
      if (bdCookieInput.trim()) payload.baiduCookie = bdCookieInput.trim();
      const res = await api.updateCloudConfig(payload);
      setCloudCfg(res.config);
      setOlToken('');
      setOlPassword('');
      setBdCookieInput('');
      showToast(
        applyModeToAll
          ? `OpenList / M3U8 配置已热生效，并批量切换了 ${res.updatedCount} 门分享课程的播放模式`
          : 'OpenList / 百度 M3U8 配置已保存并立即热生效（无需重启服务器）'
      );
      await loadAll();
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setSavingCloud(false);
    }
  };

  const handleControlEmbeddedOl = async (action: 'start' | 'stop' | 'restart') => {
    setOlBusy(true);
    try {
      const status = await api.controlEmbeddedOpenlist(action);
      setEmbeddedOl(status);
      showToast(action === 'stop' ? '已停止内置 OpenList' : '内置 OpenList 已启动并自动连通');
      await loadAll();
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setOlBusy(false);
    }
  };

  const handleMountBaidu = async (e: React.FormEvent) => {
    e.preventDefault();
    setOlBusy(true);
    try {
      const res = await api.mountEmbeddedBaidu({
        mountPath: mountPathInput.trim(),
        refreshToken: mountRefreshToken.trim(),
        rootFolderPath: mountRootFolder.trim() || '/',
        downloadApi: mountDownloadApi,
      });
      setEmbeddedOl(res.status);
      setMountRefreshToken('');
      showToast(`已成功挂载到内置 OpenList：${res.mountPath}（OAuth 自动续期）`);
      await loadAll();
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setOlBusy(false);
    }
  };

  const handleDeleteEmbeddedStorage = async (id: number) => {
    if (!window.confirm('确定移除该内置 OpenList 挂载项吗？')) return;
    setOlBusy(true);
    try {
      const res = await api.deleteEmbeddedStorage(id);
      setEmbeddedOl(res.status);
      showToast('已移除 OpenList 挂载项');
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setOlBusy(false);
    }
  };

  const handleTestOpenlist = async () => {
    setTestingOl(true);
    setOlTestMsg(null);
    try {
      // Save latest OpenList URL/token before testing
      if (olUrl.trim() !== (cloudCfg?.openlistBaseUrl || '') || olToken.trim()) {
        await api.updateCloudConfig({
          openlistBaseUrl: olUrl.trim(),
          openlistRoot: olRoot.trim() || '/kaogong/{provider}/{shareId}',
          ...(olToken.trim() ? { openlistToken: olToken.trim() } : {}),
          ...(olPassword.trim() ? { openlistPassword: olPassword.trim() } : {}),
        });
      }
      const res = await api.testOpenlistConnection();
      setOlTestMsg(res.message);
      showToast(res.message);
    } catch (e) {
      const msg = (e as Error).message;
      setOlTestMsg(`连接失败：${msg}`);
      showToast(msg);
    } finally {
      setTestingOl(false);
    }
  };

  const handleSaveCalibration = async () => {
    if (!calCourseId || !calEpisodeId) return;
    try {
      await api.saveCalibratedQuestions(calCourseId, calEpisodeId, { questions: calQuestions });
      setCalEpisodes(episodes => episodes.map(ep => ep.id === calEpisodeId ? { ...ep, questions: calQuestions } : ep));
      showToast('题目与时间轴校准已保存并实时推送到播放页');
      await loadAll();
    } catch (e) {
      showToast((e as Error).message);
    }
  };

  useEffect(() => {
    if (!wholeCal?.running) return;
    const timer = window.setInterval(() => {
      api
        .getWholeSiteCalibrationStatus()
        .then((r) => setWholeCal(r.status))
        .catch(() => {});
    }, 3000);
    return () => window.clearInterval(timer);
  }, [wholeCal?.running]);

  // Quark QR polling effect
  useEffect(() => {
    if (!quarkQrSign) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await api.pollQuarkQrLogin(quarkQrSign);
        if (cancelled) return;
        setQuarkQrStatusText(res.message);
        if (res.status === 'confirmed') {
          setQuarkQrSign(null);
          setQuarkQrImage(null);
          if (res.config) setCloudCfg(res.config);
          showToast(res.message);
          await loadAll();
        } else if (res.status === 'expired') {
          setQuarkQrSign(null);
        }
      } catch (err) {
        if (!cancelled) setQuarkQrStatusText((err as Error).message);
      }
    };
    const timer = window.setInterval(() => void poll(), 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [quarkQrSign, loadAll, showToast]);

  const handleStartQuarkQr = async () => {
    setQuarkQrLoading(true);
    setQuarkQrStatusText('正在生成夸克官方登录二维码...');
    try {
      const res = await api.startQuarkQrLogin();
      setQuarkQrSign(res.sign);
      setQuarkQrImage(res.qrImageDataUrl);
      setQuarkQrStatusText('请打开手机「夸克 APP」扫一扫确认登录（免手工抓包 Cookie）');
    } catch (e) {
      setQuarkQrStatusText((e as Error).message);
      showToast((e as Error).message);
    } finally {
      setQuarkQrLoading(false);
    }
  };

  // Baidu QR polling effect
  useEffect(() => {
    if (!qrSign) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await api.pollBaiduQrLogin(qrSign);
        if (cancelled) return;
        setQrStatusText(res.message);
        if (res.status === 'confirmed') {
          setQrSign(null);
          setQrImage(null);
          if (res.config) setCloudCfg(res.config);
          showToast(res.message);
          await loadAll();
        } else if (res.status === 'expired') {
          setQrSign(null);
        }
      } catch (err) {
        if (!cancelled) setQrStatusText((err as Error).message);
      }
    };
    const timer = window.setInterval(() => void poll(), 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [qrSign, loadAll, showToast]);

  const handleStartBaiduQr = async () => {
    setQrLoading(true);
    setQrStatusText('正在生成百度官方登录二维码...');
    try {
      const res = await api.startBaiduQrLogin();
      setQrSign(res.sign);
      setQrImage(res.qrImageDataUrl);
      setQrStatusText('请打开手机「百度网盘」或「百度 App」扫一扫确认登录（全程免填 refresh_token）');
    } catch (e) {
      setQrStatusText((e as Error).message);
      showToast((e as Error).message);
    } finally {
      setQrLoading(false);
    }
  };

  const handleSelectActiveProvider = async (target: CloudProvider) => {
    setSavingCloud(true);
    try {
      const res = await api.updateCloudConfig({ activeProvider: target });
      setCloudCfg(res.config);
      setSelectedCloud(target);
      showToast(`已切换当前主用网盘为：${CLOUD_PROVIDER_META[target].label}`);
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setSavingCloud(false);
    }
  };

  const handleToggleEnabledProvider = async (target: CloudProvider) => {
    const current = cloudCfg?.enabledProviders ?? PROVIDERS;
    const exists = current.includes(target);
    if (exists && current.length <= 1) {
      showToast('至少需要保留 1 个启用网盘');
      return;
    }
    const next = exists ? current.filter((p) => p !== target) : [...current, target];
    setSavingCloud(true);
    try {
      const res = await api.updateCloudConfig({ enabledProviders: next });
      setCloudCfg(res.config);
      showToast(exists ? `已停用 ${CLOUD_PROVIDER_META[target].label}` : `已启用 ${CLOUD_PROVIDER_META[target].label}`);
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setSavingCloud(false);
    }
  };

  const handleOneClickMountProvider = async (e: React.FormEvent, setActive = true) => {
    e.preventDefault();
    setOlBusy(true);
    try {
      if (selectedCloud === 'quark' || selectedCloud === 'uc') {
        const ck = provCookieInput.trim();
        if (!ck) {
          showToast(`请先粘贴 ${CLOUD_PROVIDER_META[selectedCloud].label} Cookie`);
          return;
        }
        // Save directly to hot runtime config first so native playback works immediately even without OpenList mount
        await api.updateCloudConfig({
          ...(selectedCloud === 'quark' ? { quarkCookie: ck } : { ucCookie: ck }),
          ...(setActive ? { activeProvider: selectedCloud } : {}),
        });
        // Also auto-mount into embedded OpenList if running
        if (embeddedOl?.running) {
          const res = await api.mountEmbeddedProvider({
            provider: selectedCloud,
            mountPath: provMountPath.trim() || `/kaogong/${selectedCloud}/default`,
            cookie: ck,
            rootFolder: provRootFolder.trim() || '0',
            setActive,
          });
          setEmbeddedOl(res.status);
          if (res.config) setCloudCfg(res.config);
        }
        setProvCookieInput('');
        showToast(`${CLOUD_PROVIDER_META[selectedCloud].label} 已一键配置并融合生效！`);
        await loadAll();
        return;
      }

      if (selectedCloud === '123pan') {
        if (!embeddedOl?.running && !provCookieInput.trim() && !provToken.trim()) {
          showToast('请先启动内置 OpenList，或填写 123云盘账号密码/分享码');
          return;
        }
        if (provShareKey.trim() || (provUsername.trim() && provPassword.trim())) {
          const res = await api.mountEmbeddedProvider({
            provider: '123pan',
            mountPath: provMountPath.trim() || `/kaogong/123pan/${provShareKey.trim() || 'account'}`,
            username: provUsername.trim() || undefined,
            password: provPassword.trim() || undefined,
            shareKey: provShareKey.trim() || undefined,
            sharePassword: provSharePwd.trim() || undefined,
            rootFolder: provRootFolder.trim() || '0',
            setActive,
          });
          setEmbeddedOl(res.status);
          if (res.config) setCloudCfg(res.config);
          setProvPassword('');
          setProvShareKey('');
          setProvSharePwd('');
          showToast(`123云盘已一键挂载到内置引擎：${res.mountPath}`);
        } else {
          await api.updateCloudConfig({
            ...(provCookieInput.trim() ? { pan123Cookie: provCookieInput.trim() } : {}),
            ...(provToken.trim() ? { pan123AccessToken: provToken.trim() } : {}),
            ...(setActive ? { activeProvider: '123pan' } : {}),
          });
          setProvCookieInput('');
          setProvToken('');
          showToast('123云盘站端凭证已保存并热生效');
        }
        await loadAll();
        return;
      }

      if (selectedCloud === 'aliyun') {
        if (provToken.trim() && embeddedOl?.running) {
          const res = await api.mountEmbeddedProvider({
            provider: 'aliyun',
            mountPath: provMountPath.trim() || `/kaogong/aliyun/${provShareKey.trim() || 'default'}`,
            refreshToken: provToken.trim(),
            shareKey: provShareKey.trim() || undefined,
            sharePassword: provSharePwd.trim() || undefined,
            rootFolder: provRootFolder.trim() || 'root',
            setActive,
          });
          setEmbeddedOl(res.status);
          if (res.config) setCloudCfg(res.config);
          setProvToken('');
          setProvShareKey('');
          setProvSharePwd('');
          showToast(`阿里云盘已一键挂载到内置引擎：${res.mountPath}`);
        } else if (provCookieInput.trim() || provToken.trim()) {
          await api.updateCloudConfig({
            ...(provCookieInput.trim() ? { aliyunCookie: provCookieInput.trim() } : {}),
            ...(provToken.trim() ? { aliyunAccessToken: provToken.trim() } : {}),
            ...(setActive ? { activeProvider: 'aliyun' } : {}),
          });
          setProvCookieInput('');
          setProvToken('');
          showToast('阿里云盘站端凭证已保存并热生效');
        } else {
          showToast('请填写阿里云盘令牌或 Cookie');
        }
        await loadAll();
      }
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setOlBusy(false);
    }
  };

  const handleReplaceShareGroup = async (oldShareUrl: string, prov: CloudProvider) => {
    if (!replaceNewUrl.trim()) {
      showToast('请输入新的网盘分享链接');
      return;
    }
    setGroupBusy(true);
    try {
      const res = await api.replaceShareGroup({
        oldShareUrl,
        newShareUrl: replaceNewUrl.trim(),
        provider: prov,
        extractCode: replaceNewCode.trim() || undefined,
      });
      setReplacingGroupUrl(null);
      setReplaceNewUrl('');
      setReplaceNewCode('');
      showToast(`已将 ${res.updatedCourses} 门课程的旧分享链接批量替换为新链接并实时推送`);
      await loadAll();
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setGroupBusy(false);
    }
  };

  const handleDeleteShareGroup = async (
    payload: { shareUrl?: string; mode?: 'demo_fallback' | 'error' },
    confirmMsg: string
  ) => {
    if (!window.confirm(confirmMsg)) return;
    setGroupBusy(true);
    try {
      const res = await api.deleteShareGroup(payload);
      showToast(`已彻底清除 ${res.removedCourses} 门课程（共 ${res.removedEpisodes} 集视频占位与观看残留）`);
      await loadAll();
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setGroupBusy(false);
    }
  };

  const handleCheckShareGroups = async (options?: { shareUrl?: string; autoDeleteInvalid?: boolean }) => {
    setGroupBusy(true);
    try {
      const res = await api.checkShareGroups(options);
      setCheckReport(res.details);
      showToast(`检测完成：共 ${res.checked} 条链接，有效 ${res.valid} 条，异常/失效 ${res.invalid} 条`);
      await loadAll();
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setGroupBusy(false);
    }
  };

  // Poll daily sync while running
  useEffect(() => {
    if (!dailySync?.running) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void api
        .getDailySyncStatus()
        .then((res) => {
          if (cancelled) return;
          setDailySync(res.dailySync);
          if (!res.dailySync.running) {
            if (res.dailySync.lastSummary) showToast(res.dailySync.lastSummary);
            void loadAll();
          }
        })
        .catch(() => {});
    }, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [dailySync?.running, loadAll, showToast]);

  const handleTriggerDailySync = async () => {
    setGroupBusy(true);
    try {
      const res = await api.triggerDailySync();
      setDailySync(res.dailySync);
      showToast('已开始后台全站分享链接巡检与增量更新...');
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setGroupBusy(false);
    }
  };

  // Poll smart-import job progress while running
  useEffect(() => {
    if (!smartJob || smartJob.status !== 'running') return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void api
        .getSmartImportJob(smartJob.jobId)
        .then((res) => {
          if (cancelled) return;
          setSmartJob(res.job);
          if (res.job.status === 'done') {
            setSmartImporting(false);
            showToast(res.job.phase);
            void loadAll();
          } else if (res.job.status === 'error') {
            setSmartImporting(false);
            showToast(res.job.error || '导入失败');
          }
        })
        .catch(() => {});
    }, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [smartJob, loadAll, showToast]);

  const smartPreview = useMemo(() => {
    const cleaned = smartRawText.replace(/[\u00A0\u200B-\u200D\uFEFF]/g, ' ').trim();
    const m = cleaned.match(
      /https?:\/\/(?:pan\.baidu\.com|pan\.quark\.cn|drive\.uc\.cn|(?:www\.)?(?:alipan|aliyundrive)\.com|(?:www\.)?123pan\.(?:com|cn))\/s\/[A-Za-z0-9_-]+(?:\?[^\s\u4e00-\u9fa5，。！？；）】》"']*)?/i
    );
    if (!m) return null;
    const url = m[0].replace(/[.,;，。；)）\]】>》]+$/, '');
    const providerKey: CloudProvider = /quark\.cn/i.test(url)
      ? 'quark'
      : /drive\.uc\.cn/i.test(url)
        ? 'uc'
        : /alipan|aliyundrive/i.test(url)
          ? 'aliyun'
          : /123pan/i.test(url)
            ? '123pan'
            : 'baidu';
    const pwdFromUrl = url.match(/[?&](?:pwd|passcode)=([A-Za-z0-9]{4,8})/i)?.[1];
    const pwdFromText = cleaned.match(/(?:提取码|密码|访问码|口令)\s*[:：=]?\s*([A-Za-z0-9]{4,8})/i)?.[1];
    return { provider: providerKey, url, extractCode: pwdFromUrl || pwdFromText || '' };
  }, [smartRawText]);

  const handleStartSmartImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!smartRawText.trim()) {
      showToast('请先粘贴网盘分享链接或完整分享文案');
      return;
    }
    setSmartImporting(true);
    try {
      const res = await api.startSmartImport({
        rawText: smartRawText.trim(),
        playbackMode: newPlaybackMode,
      });
      setSmartJob(res.job);
      showToast('已开始后台智能扫描分支与讲义，请稍候...');
    } catch (err) {
      setSmartImporting(false);
      showToast((err as Error).message);
    }
  };

  const filteredCourses = useMemo(() => {
    const kw = searchQ.trim().toLowerCase();
    return courses.filter((c) => {
      if (statusFilter === 'published' && c.published === false) return false;
      if (statusFilter === 'hidden' && c.published !== false) return false;
      if (statusFilter === 'pinned' && !c.pinned) return false;
      if (statusFilter === 'demo' && c.shareSource?.liveMode !== 'demo_fallback') return false;
      if (statusFilter === 'error' && c.shareSource?.syncStatus !== 'error') return false;
      if (!kw) return true;
      return (
        c.title.toLowerCase().includes(kw) ||
        c.teacher.toLowerCase().includes(kw) ||
        c.examCategory.toLowerCase().includes(kw) ||
        (c.shareSource?.shareUrl || '').toLowerCase().includes(kw) ||
        (c.shareSource?.folderPath || '').toLowerCase().includes(kw)
      );
    });
  }, [courses, searchQ, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredCourses.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedCourses = filteredCourses.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  // Admin Gate: requires dedicated admin account login while keeping public site 100% login-free.
  if (adminLocked) {
    return (
      <main className="max-w-md mx-auto px-4 py-14">
        <div className="rounded-2xl bg-white border border-[#E3E5E7] shadow-sm overflow-hidden">
          <div className="h-1.5 bg-gradient-to-r from-[#FB7299] to-[#00AEEC]" />
          <form onSubmit={handleAdminLogin} className="p-6 space-y-4 text-xs">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-xl bg-[#FB7299]/15 text-[#FB7299] flex items-center justify-center">
                <Lock className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-base font-bold text-[#18191C]">管理员后台登录</h1>
                <p className="text-[#61666D]">配置网盘分享链接、实时调控视频与查看数据看板</p>
              </div>
            </div>

            {lockReason && (
              <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-amber-700">
                {lockReason}
              </div>
            )}

            <div className="space-y-1">
              <label className="font-semibold text-[#18191C]">管理员账号</label>
              <input
                type="text"
                value={loginPhone}
                onChange={(e) => setLoginPhone(e.target.value)}
                required
                placeholder="请输入管理员账号"
                className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] focus:border-[#00AEEC] px-3 py-2 font-mono outline-none"
              />
            </div>

            <div className="space-y-1">
              <label className="font-semibold text-[#18191C]">管理员密码</label>
              <input
                type="password"
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                required
                placeholder="请输入 backend/.env 中配置的 ADMIN_PASSWORD"
                className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] focus:border-[#00AEEC] px-3 py-2 outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={loggingIn}
              className="w-full py-2.5 rounded-xl bg-[#FB7299] hover:opacity-90 disabled:opacity-50 text-white text-sm font-bold transition-opacity"
            >
              {loggingIn ? '验证中...' : '登录管理后台'}
            </button>

            <div className="text-[11px] text-[#9499A0] text-center">
              普通访客无需登录即可访问首页、刷题与跳转网盘转存；仅后台调控需要管理员鉴权。
            </div>
          </form>
        </div>
      </main>
    );
  }

  const daily = analytics?.daily || [];
  const maxDailyVal = Math.max(
    1,
    ...daily.map((d) => Math.max(d.videoClicks, d.handoutTransfers + d.noteTransfers))
  );
  const providerEntries = Object.entries(analytics?.byProvider || {}).sort((a, b) => b[1] - a[1]);
  const totalProviderTransfers = providerEntries.reduce((s, [, v]) => s + v, 0);

  return (
    <main className="max-w-[1440px] mx-auto px-3 sm:px-6 py-5 space-y-5 text-xs">
      {/* 顶部后台导航条 */}
      <div className="rounded-2xl bg-white border border-[#E3E5E7] p-4 flex flex-wrap items-center justify-between gap-3 shadow-xs">
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setTab('analytics')}
            className={`px-3.5 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 ${
              tab === 'analytics' ? 'bg-[#FB7299] text-white' : 'bg-[#F1F2F3] text-[#61666D]'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            ① 观看与转存看板
          </button>
          <button
            onClick={() => setTab('sources')}
            className={`px-3.5 py-1.5 rounded-lg font-semibold ${
              tab === 'sources' ? 'bg-[#00AEEC] text-white' : 'bg-[#F1F2F3] text-[#61666D]'
            }`}
          >
            ② 分享视频实时调控 ({courses.length})
          </button>
          <button
            onClick={() => setTab('cloud')}
            className={`px-3.5 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 ${
              tab === 'cloud' ? 'bg-emerald-600 text-white' : 'bg-[#F1F2F3] text-[#61666D]'
            }`}
          >
            <Server className="w-3.5 h-3.5" />
            ③ 一键网盘配置与切换
          </button>
          <button
            onClick={() => setTab('import')}
            className={`px-3.5 py-1.5 rounded-lg font-semibold ${
              tab === 'import' ? 'bg-[#00AEEC] text-white' : 'bg-[#F1F2F3] text-[#61666D]'
            }`}
          >
            ④ 接入新分享链接
          </button>
          <button
            onClick={() => setTab('calibrate')}
            className={`px-3.5 py-1.5 rounded-lg font-semibold ${
              tab === 'calibrate' ? 'bg-[#00AEEC] text-white' : 'bg-[#F1F2F3] text-[#61666D]'
            }`}
          >
            ⑤ AI 题目校准台
          </button>
          <button
            onClick={() => setTab('tasks')}
            className={`px-3.5 py-1.5 rounded-lg font-semibold ${
              tab === 'tasks' ? 'bg-[#00AEEC] text-white' : 'bg-[#F1F2F3] text-[#61666D]'
            }`}
          >
            ⑥ 解析队列 ({tasks.length})
          </button>
          <button
            onClick={() => setTab('feedback')}
            className={`px-3.5 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 ${
              tab === 'feedback' ? 'bg-[#FB7299] text-white' : 'bg-[#F1F2F3] text-[#61666D]'
            }`}
          >
            <span>⑦ 纠错反馈</span>
            {feedbackPendingCount > 0 && (
              <span
                className={`px-1.5 py-0.5 rounded-full text-[11px] font-bold ${
                  tab === 'feedback' ? 'bg-white/25 text-white' : 'bg-[#FB7299] text-white'
                }`}
              >
                {feedbackPendingCount}
              </span>
            )}
          </button>
        </div>

        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-600 font-medium">
            <Radio className="w-3.5 h-3.5" />
            SSE 在线 {analytics?.totals.onlineClients ?? 0} 人 · 修改实时生效
          </span>
          <button
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#E3E5E7] bg-[#F6F7F8] hover:border-[#00AEEC] font-medium"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            刷新
          </button>
        </div>
      </div>

      {/* Tab 1: 可视化数据看板（观看视频点击量 + 转存量） */}
      {tab === 'analytics' && analytics && (
        <div className="space-y-4">
          {/* 核心 KPI 卡片 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3.5">
            <div className="rounded-2xl bg-white border border-[#E3E5E7] p-4 shadow-xs space-y-1.5">
              <div className="text-[#61666D]">历史访问人数</div>
              <div className="text-2xl font-bold font-mono text-[#00AEEC]">
                {analytics.totals.totalVisitors.toLocaleString()}
              </div>
              <div className="text-[11px] text-[#9499A0]">
                当前实时在线 {analytics.totals.onlineClients.toLocaleString()} 人
              </div>
            </div>

            <div className="rounded-2xl bg-white border border-[#E3E5E7] p-4 shadow-xs space-y-1.5">
              <div className="text-[#61666D]">历史流量消耗量</div>
              <div className="text-2xl font-bold font-mono text-indigo-600">
                {formatBytes(analytics.totals.totalTrafficBytes)}
              </div>
              <div className="text-[11px] text-[#9499A0]">实时统计并自动落盘持久化</div>
            </div>

            <div className="rounded-2xl bg-white border border-[#E3E5E7] p-4 shadow-xs space-y-1.5">
              <div className="text-[#61666D]">累计点击观看视频</div>
              <div className="text-2xl font-bold font-mono text-[#00AEEC]">
                {analytics.totals.videoClicks.toLocaleString()}
              </div>
              <div className="text-[11px] text-[#9499A0]">
                其中网页转链直达原网盘 {analytics.totals.shareRedirects.toLocaleString()} 次
              </div>
            </div>

            <div className="rounded-2xl bg-white border border-[#E3E5E7] p-4 shadow-xs space-y-1.5">
              <div className="text-[#61666D]">累计讲义 / 笔记转存量</div>
              <div className="text-2xl font-bold font-mono text-[#FB7299]">
                {(analytics.totals.handoutTransfers + analytics.totals.noteTransfers).toLocaleString()}
              </div>
              <div className="text-[11px] text-[#9499A0]">
                讲义转存 {analytics.totals.handoutTransfers} 次 · 笔记转存 {analytics.totals.noteTransfers} 次
              </div>
            </div>

            <div className="rounded-2xl bg-white border border-[#E3E5E7] p-4 shadow-xs space-y-1.5">
              <div className="text-[#61666D]">讲义转存转化率</div>
              <div className="text-2xl font-bold font-mono text-emerald-600">
                {analytics.totals.conversionRate}%
              </div>
              <div className="text-[11px] text-[#9499A0]">讲义转存量 ÷ 视频观看点击量</div>
            </div>

            <div className="rounded-2xl bg-white border border-[#E3E5E7] p-4 shadow-xs space-y-1.5">
              <div className="text-[#61666D]">在线分享课程与视频规模</div>
              <div className="text-2xl font-bold font-mono text-[#18191C]">
                {analytics.totals.publishedCourses} / {analytics.totals.totalCourses} 门
              </div>
              <div className="text-[11px] text-[#9499A0]">
                共索引 {analytics.totals.totalEpisodes.toLocaleString()} 集视频 · 零本地存储
              </div>
            </div>
          </div>

          {/* 网站公告管理（支持实时修改并推送至全站前台公告栏） */}
          <form
            id="announcement"
            onSubmit={handleSaveAnnouncement}
            className="rounded-2xl bg-white border border-[#E3E5E7] p-5 shadow-xs space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#E3E5E7]/70">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-[#FB7299]/15 text-[#FB7299] flex items-center justify-center">
                  <Megaphone className="w-4 h-4" />
                </span>
                <div>
                  <h2 className="font-bold text-sm text-[#18191C]">网站顶部公告与实时数据展示配置</h2>
                  <p className="text-[11px] text-[#9499A0]">
                    修改后点击保存立即全站热生效（通过 SSE 实时推送，访客无需刷新即可看到最新公告）
                    {annUpdatedAt ? ` · 上次更新：${new Date(annUpdatedAt).toLocaleString()}` : ''}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex items-center gap-1.5 cursor-pointer select-none font-medium text-[#18191C]">
                  <input
                    type="checkbox"
                    checked={annEnabled}
                    onChange={(e) => setAnnEnabled(e.target.checked)}
                    className="accent-[#FB7299]"
                  />
                  <span>前台开启公告栏</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer select-none font-medium text-[#18191C]">
                  <input
                    type="checkbox"
                    checked={annShowMetrics}
                    onChange={(e) => setAnnShowMetrics(e.target.checked)}
                    className="accent-[#00AEEC]"
                  />
                  <span>显示历史访问 / 实时在线 / 历史转存 / 历史流量</span>
                </label>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)] gap-3">
              <div className="space-y-1">
                <label className="font-semibold text-[#18191C]">公告徽章标题</label>
                <input
                  type="text"
                  maxLength={80}
                  value={annTitle}
                  onChange={(e) => setAnnTitle(e.target.value)}
                  placeholder="例如：站点公告 / 维护通知"
                  className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] focus:border-[#FB7299] focus:bg-white px-3 py-2 outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="font-semibold text-[#18191C]">公告正文内容（支持换行，最多 2000 字）</label>
                <textarea
                  rows={2}
                  maxLength={2000}
                  value={annContent}
                  onChange={(e) => setAnnContent(e.target.value)}
                  placeholder="输入要展示给全站考生的公告内容..."
                  className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] focus:border-[#00AEEC] focus:bg-white px-3 py-2 outline-none leading-relaxed"
                />
              </div>
            </div>

            {/* 实时效果预览 */}
            <div className="rounded-xl border border-[#FB7299]/25 bg-gradient-to-r from-[#FFF5F8] via-white to-[#F2FBFF] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <span className="px-2 py-0.5 rounded-full bg-[#FB7299] text-white font-semibold shrink-0">
                  {annTitle.trim() || '站点公告'}
                </span>
                <span className="text-[#18191C] truncate">
                  {annEnabled ? annContent.trim() || '（仅展示右侧实时数据）' : '（当前已关闭前台公告栏）'}
                </span>
              </div>
              {annShowMetrics && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] shrink-0">
                  <span className="px-2 py-0.5 rounded-full bg-[#00AEEC]/10 text-[#0077A8] font-medium">
                    历史访问 <strong className="font-mono">{analytics.totals.totalVisitors.toLocaleString()}</strong> 人
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-medium">
                    实时在线 <strong className="font-mono">{analytics.totals.onlineClients.toLocaleString()}</strong> 人
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-[#FB7299]/10 text-[#D63C6B] font-medium">
                    历史转存{' '}
                    <strong className="font-mono">
                      {(analytics.totals.handoutTransfers + analytics.totals.noteTransfers).toLocaleString()}
                    </strong>{' '}
                    次
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-medium">
                    历史流量 <strong className="font-mono">{formatBytes(analytics.totals.totalTrafficBytes)}</strong>
                  </span>
                </div>
              )}
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingAnn}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#FB7299] hover:opacity-90 disabled:opacity-50 text-white font-semibold transition-opacity"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{savingAnn ? '保存推送中...' : '保存公告并实时推送全站'}</span>
              </button>
            </div>
          </form>

          {/* 趋势柱状图 + 网盘转存渠道分布 */}
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-4">
            <div className="rounded-2xl bg-white border border-[#E3E5E7] p-5 shadow-xs space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-bold text-sm text-[#18191C]">近 14 天视频观看点击 & 转存趋势</h2>
                  <p className="text-[11px] text-[#9499A0]">免登录自动埋点统计，实时落盘持久化</p>
                </div>
                <div className="flex items-center gap-3 text-[11px]">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#00AEEC]" />
                    观看点击
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#FB7299]" />
                    讲义/笔记转存
                  </span>
                </div>
              </div>

              <div className="w-full overflow-x-auto">
                <svg viewBox="0 0 700 210" className="w-full min-w-[520px] h-52">
                  {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
                    const y = 175 - ratio * 145;
                    return (
                      <g key={ratio}>
                        <line x1="36" y1={y} x2="690" y2={y} stroke="#E3E5E7" strokeDasharray="3 3" />
                        <text x="30" y={y + 4} textAnchor="end" fontSize="10" fill="#9499A0">
                          {Math.round(maxDailyVal * ratio)}
                        </text>
                      </g>
                    );
                  })}
                  {daily.map((pt, idx) => {
                    const slotW = (690 - 44) / Math.max(1, daily.length);
                    const x0 = 44 + idx * slotW;
                    const barW = Math.min(14, slotW * 0.34);
                    const vH = (pt.videoClicks / maxDailyVal) * 145;
                    const trTotal = pt.handoutTransfers + pt.noteTransfers;
                    const tH = (trTotal / maxDailyVal) * 145;
                    return (
                      <g key={pt.date}>
                        <rect
                          x={x0 + slotW / 2 - barW - 1.5}
                          y={175 - vH}
                          width={barW}
                          height={Math.max(pt.videoClicks > 0 ? 3 : 0, vH)}
                          rx="2"
                          fill="#00AEEC"
                        >
                          <title>{`${pt.date} 观看点击: ${pt.videoClicks}`}</title>
                        </rect>
                        <rect
                          x={x0 + slotW / 2 + 1.5}
                          y={175 - tH}
                          width={barW}
                          height={Math.max(trTotal > 0 ? 3 : 0, tH)}
                          rx="2"
                          fill="#FB7299"
                        >
                          <title>{`${pt.date} 转存量: ${trTotal}`}</title>
                        </rect>
                        <text
                          x={x0 + slotW / 2}
                          y="194"
                          textAnchor="middle"
                          fontSize="9.5"
                          fill="#61666D"
                        >
                          {pt.date.slice(5)}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>
            </div>

            <div className="rounded-2xl bg-white border border-[#E3E5E7] p-5 shadow-xs space-y-4">
              <div>
                <h2 className="font-bold text-sm text-[#18191C]">各网盘转存渠道分布</h2>
                <p className="text-[11px] text-[#9499A0]">用户自主选择目标网盘手动转存统计</p>
              </div>
              {providerEntries.length === 0 ? (
                <div className="py-12 text-center text-[#9499A0]">暂无转存记录，前台点击转存后将实时统计</div>
              ) : (
                <div className="space-y-3">
                  {providerEntries.map(([prov, count]) => {
                    const meta = CLOUD_PROVIDER_META[prov as CloudProvider];
                    const label = prov === 'local' ? '本地 PDF 下载' : meta?.label || prov;
                    const color = prov === 'local' ? '#61666D' : meta?.color || '#00AEEC';
                    const pct = totalProviderTransfers > 0 ? Math.round((count / totalProviderTransfers) * 100) : 0;
                    return (
                      <div key={prov} className="space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="inline-flex items-center gap-2 font-medium text-[#18191C]">
                            <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: color }} />
                            {label}
                          </span>
                          <span className="font-mono text-[#61666D]">
                            {count} 次 ({pct}%)
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-[#F1F2F3] overflow-hidden">
                          <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: color }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* 热门课程排行 + 实时访问流水 */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-2xl bg-white border border-[#E3E5E7] p-5 shadow-xs space-y-3">
              <h2 className="font-bold text-sm text-[#18191C]">热门课程观看 & 转存转化 TOP 12</h2>
              {analytics.topCourses.length === 0 ? (
                <div className="py-8 text-center text-[#9499A0]">尚无观看/转存数据</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[#E3E5E7] text-[#61666D]">
                        <th className="py-2 pr-2 font-medium">课程</th>
                        <th className="py-2 px-2 font-medium text-right">观看点击</th>
                        <th className="py-2 px-2 font-medium text-right">讲义转存</th>
                        <th className="py-2 pl-2 font-medium text-right">转化率</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E3E5E7]/60">
                      {analytics.topCourses.map((row) => (
                        <tr key={row.courseId} className="hover:bg-[#F6F7F8]">
                          <td className="py-2 pr-2 max-w-[260px]">
                            <button
                              onClick={() => navigate(`/watch/${row.courseId}`)}
                              className="font-medium text-[#18191C] hover:text-[#00AEEC] truncate block max-w-full text-left"
                              title={row.courseTitle}
                            >
                              {row.courseTitle}
                            </button>
                          </td>
                          <td className="py-2 px-2 text-right font-mono text-[#00AEEC] font-semibold">
                            {row.videoClicks}
                          </td>
                          <td className="py-2 px-2 text-right font-mono text-[#FB7299] font-semibold">
                            {row.handoutTransfers}
                          </td>
                          <td className="py-2 pl-2 text-right font-mono text-emerald-600">{row.conversionRate}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="rounded-2xl bg-white border border-[#E3E5E7] p-5 shadow-xs space-y-3">
              <h2 className="font-bold text-sm text-[#18191C]">最近观看与转存实时明细</h2>
              {analytics.recentEvents.length === 0 ? (
                <div className="py-8 text-center text-[#9499A0]">等待访客产生观看或转存事件...</div>
              ) : (
                <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                  {analytics.recentEvents.map((ev) => {
                    const meta = EVENT_TYPE_META[ev.type] || { label: ev.type, cls: 'bg-[#F1F2F3] text-[#61666D]' };
                    return (
                      <div
                        key={ev.id}
                        className="p-2.5 rounded-xl bg-[#F6F7F8] border border-[#E3E5E7] flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-1.5">
                            <span className={`px-1.5 py-0.5 rounded font-semibold shrink-0 ${meta.cls}`}>
                              {meta.label}
                            </span>
                            <span className="font-medium text-[#18191C] truncate" title={ev.courseTitle}>
                              {ev.courseTitle}
                            </span>
                          </div>
                          <div className="text-[11px] text-[#61666D] truncate">
                            {ev.episodeCode ? `${ev.episodeCode} ${ev.episodeTitle || ''}` : '整课操作'}
                            {ev.provider ? ` · 渠道: ${ev.provider}` : ''}
                          </div>
                        </div>
                        <span className="font-mono text-[11px] text-[#9499A0] shrink-0">
                          {new Date(ev.createdAt).toLocaleTimeString('zh-CN', { hour12: false })}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: 分享视频实时调控台 */}
      {tab === 'sources' && (
        <div className="space-y-4">
          {/* 顶部：旧分享链接分组管理 & 失效/演示占位一键清理 */}
          <div className="rounded-2xl bg-white border border-[#E3E5E7] p-4 space-y-3 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-bold text-sm text-[#18191C] inline-flex items-center gap-1.5">
                  <Link2 className="w-4 h-4 text-[#00AEEC]" />
                  分享链接总览 & 旧链接批量管理（共 {shareGroups.length} 条链接 / {courses.length} 门课程）
                </div>
                <p className="text-[11px] text-[#61666D] mt-0.5">
                  支持按整条分享链接一键检测有效性、批量换新链接或彻底删除全部视频占位（同步清理观看记录残留）。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={groupBusy}
                  onClick={() => void handleCheckShareGroups()}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#00AEEC] text-[#00AEEC] hover:bg-[#00AEEC] hover:text-white font-semibold disabled:opacity-40 transition-colors"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  一键检测全部链接有效性
                </button>
                {demoCount > 0 && (
                  <button
                    type="button"
                    disabled={groupBusy}
                    onClick={() =>
                      void handleDeleteShareGroup(
                        { mode: 'demo_fallback' },
                        `确定一键彻底清理全部 ${demoCount} 门内置演示占位课程吗？清理后前台只保留你的真实网盘分享课程。`
                      )
                    }
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-semibold disabled:opacity-40"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    一键清理演示占位 ({demoCount}门)
                  </button>
                )}
                {errorCount > 0 && (
                  <button
                    type="button"
                    disabled={groupBusy}
                    onClick={() =>
                      void handleDeleteShareGroup(
                        { mode: 'error' },
                        `确定一键彻底清理全部 ${errorCount} 门已失效/同步异常的旧课程及视频占位吗？`
                      )
                    }
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-600 text-white font-semibold disabled:opacity-40"
                  >
                    <AlertTriangle className="w-3.5 h-3.5" />
                    一键清理失效占位 ({errorCount}门)
                  </button>
                )}
              </div>
            </div>

            {dailySync && (
              <div className="rounded-xl bg-emerald-50/60 border border-emerald-200 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-[#18191C]">
                    <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white font-semibold">
                      定时巡检 · {dailySync.schedule}
                    </span>
                    <span className="font-medium">
                      每天凌晨 3 点自动检测全部网盘分享链接：失效自动清除，有新增分支/视频/讲义自动更新
                    </span>
                  </div>
                  <div className="text-[#61666D]">
                    {dailySync.nextRunAt && (
                      <span>
                        下次自动执行：{new Date(dailySync.nextRunAt).toLocaleString('zh-CN', { hour12: false })}
                      </span>
                    )}
                    {dailySync.lastSummary && (
                      <span className="ml-3">
                        上次结果（{dailySync.lastRunAt ? new Date(dailySync.lastRunAt).toLocaleString('zh-CN', { hour12: false }) : ''}）：
                        {dailySync.lastSummary}
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={groupBusy || dailySync.running}
                  onClick={() => void handleTriggerDailySync()}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-emerald-300 text-emerald-700 hover:bg-emerald-600 hover:text-white font-semibold disabled:opacity-50 shrink-0 transition-colors"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${dailySync.running ? 'animate-spin' : ''}`} />
                  {dailySync.running ? '正在全站巡检更新中...' : '立即执行一次全站更新'}
                </button>
              </div>
            )}

            {checkReport.length > 0 && (
              <div className="rounded-xl bg-[#F6F7F8] border border-[#E3E5E7] p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#18191C]">最近一次链接有效性检测结果</span>
                  <button
                    type="button"
                    onClick={() => setCheckReport([])}
                    className="text-[11px] text-[#9499A0] hover:text-[#18191C]"
                  >
                    收起
                  </button>
                </div>
                {checkReport.map((item) => (
                  <div key={item.shareUrl} className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-mono text-[#18191C] truncate max-w-lg">{item.shareUrl}</span>
                    <span className={item.valid ? 'text-emerald-600 font-medium' : 'text-rose-600 font-semibold'}>
                      {item.valid ? '✓ ' : '✗ '}
                      {item.message}（{item.courseCount} 门）
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* 真实分享链接列表（每条链接一行）；演示占位课合并为一条折叠提示避免占屏 */}
            <div className="space-y-2">
              {shareGroups
                .filter((g) => g.liveMode === 'live_share')
                .map((g) => {
                  const meta = CLOUD_PROVIDER_META[g.provider];
                  const isReplacing = replacingGroupUrl === g.shareUrl;
                  return (
                    <div
                      key={g.key}
                      className={`rounded-xl border p-3 space-y-2 ${
                        g.errorCount > 0 ? 'border-rose-300 bg-rose-50/40' : 'border-[#E3E5E7] bg-[#F6F7F8]/60'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span
                            className="px-2 py-0.5 rounded text-white font-semibold shrink-0"
                            style={{ backgroundColor: meta.color }}
                          >
                            {meta.label}
                          </span>
                          <span className="font-mono font-semibold text-[#18191C] truncate max-w-md" title={g.shareUrl}>
                            {g.shareUrl}
                          </span>
                          {g.extractCode && (
                            <span className="px-1.5 py-0.5 rounded bg-white border border-[#E3E5E7] font-mono text-[#61666D]">
                              码: {g.extractCode}
                            </span>
                          )}
                          <span className="px-2 py-0.5 rounded-full bg-[#00AEEC]/15 text-[#00AEEC] font-semibold">
                            {g.courseCount} 门课 · {g.episodeCount.toLocaleString()} 集
                          </span>
                          {g.errorCount > 0 && (
                            <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-600 font-semibold">
                              异常/失效 {g.errorCount} 门
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setSearchQ(g.shareUrl);
                              setStatusFilter('all');
                              setPage(1);
                            }}
                            className="px-2.5 py-1 rounded-md border border-[#E3E5E7] bg-white hover:border-[#00AEEC] text-[#18191C] font-medium"
                          >
                            筛选下属课程
                          </button>
                          <button
                            type="button"
                            disabled={groupBusy}
                            onClick={() => void handleCheckShareGroups({ shareUrl: g.shareUrl })}
                            className="px-2.5 py-1 rounded-md border border-[#E3E5E7] bg-white hover:border-[#00AEEC] text-[#00AEEC] font-medium"
                          >
                            检测
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (isReplacing) {
                                setReplacingGroupUrl(null);
                              } else {
                                setReplacingGroupUrl(g.shareUrl);
                                setReplaceNewUrl(g.shareUrl);
                                setReplaceNewCode(g.extractCode || '');
                              }
                            }}
                            className="px-2.5 py-1 rounded-md bg-[#00AEEC] text-white font-semibold hover:opacity-90"
                          >
                            {isReplacing ? '取消换链' : '批量换链'}
                          </button>
                          <button
                            type="button"
                            disabled={groupBusy}
                            onClick={() =>
                              void handleDeleteShareGroup(
                                { shareUrl: g.shareUrl },
                                `确定整组彻底删除该分享链接下的全部 ${g.courseCount} 门课程（共 ${g.episodeCount} 集视频占位）吗？删除后前台立即移除不留占位。`
                              )
                            }
                            className="px-2.5 py-1 rounded-md border border-rose-200 bg-white text-rose-600 hover:bg-rose-500 hover:text-white font-semibold transition-colors"
                          >
                            整组删除
                          </button>
                        </div>
                      </div>

                      <div className="text-[11px] text-[#61666D] truncate">
                        包含课程示例：{g.sampleTitles.join(' / ')}
                        {g.errorMessage ? ` · 异常原因：${g.errorMessage}` : ''}
                      </div>

                      {isReplacing && (
                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1.5 border-t border-[#E3E5E7]">
                          <input
                            type="url"
                            value={replaceNewUrl}
                            onChange={(e) => setReplaceNewUrl(e.target.value)}
                            placeholder="输入替换后的新网盘分享链接..."
                            className="flex-1 rounded-lg bg-white border border-[#00AEEC] px-2.5 py-1.5 font-mono outline-none"
                          />
                          <input
                            type="text"
                            value={replaceNewCode}
                            onChange={(e) => setReplaceNewCode(e.target.value)}
                            placeholder="新提取码"
                            className="sm:w-28 rounded-lg bg-white border border-[#E3E5E7] px-2.5 py-1.5 font-mono outline-none"
                          />
                          <button
                            type="button"
                            disabled={groupBusy}
                            onClick={() => void handleReplaceShareGroup(g.shareUrl, g.provider)}
                            className="px-3.5 py-1.5 rounded-lg bg-[#FB7299] text-white font-semibold hover:opacity-90 shrink-0"
                          >
                            确认批量替换 {g.courseCount} 门课
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}

              {demoCount > 0 && (
                <div className="rounded-xl border border-amber-300 bg-amber-50/60 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="text-amber-800">
                    <strong>检测到 {demoCount} 门内置演示占位课程</strong>（如 <code className="font-mono">kg_demo_c1</code> 等旧演示链接，非真实网盘资源）——如不需要可直接点击右上角「一键清理演示占位」彻底移除，或点击右侧查看。
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQ('');
                      setStatusFilter('demo');
                      setPage(1);
                    }}
                    className="px-2.5 py-1 rounded-md border border-amber-400 bg-white text-amber-700 hover:bg-amber-100 font-semibold shrink-0"
                  >
                    只看演示占位 ({demoCount})
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* 全站去重批量自动校准并上传云端题库 (.kgq.json) */}
          {wholeCal && (
            <div className="rounded-2xl bg-gradient-to-r from-emerald-50 via-white to-[#F0FAFF] border border-emerald-200 p-4 space-y-3 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="font-bold text-sm text-[#18191C] flex items-center gap-2">
                    <span>☁️ 全站一键自动校准所有视频并上传云端题库 (.kgq.json)</span>
                    {wholeCal.running && (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[11px] font-semibold animate-pulse">
                        后台运行中
                      </span>
                    )}
                  </div>
                  <div className="text-[#61666D]">
                    按唯一讲义自动去重解析一次 → 上传 OpenList / 百度网盘 → 批量自动绑定全部对应选集（本地不存题干，下次打开秒读）。已校准{' '}
                    <strong className="text-emerald-700">{wholeCal.alreadyCalibratedEpisodes}</strong> / {wholeCal.totalEpisodes} 集（待校准 {wholeCal.pendingEpisodes} 集）。
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {wholeCal.running ? (
                    <button
                      onClick={async () => {
                        const r = await api.stopWholeSiteCalibration();
                        setWholeCal(r.status);
                        showToast('已发送暂停指令，正在保存已完成进度');
                      }}
                      className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-semibold"
                    >
                      暂停校准任务
                    </button>
                  ) : (
                    <button
                      onClick={async () => {
                        try {
                          const r = await api.startWholeSiteCalibration({ provider: 'all' });
                          setWholeCal(r.status);
                          showToast(`已启动全站后台自动校准（共 ${r.status.uniqueHandoutsTotal} 份唯一讲义）`);
                        } catch (e) {
                          showToast((e as Error).message);
                        }
                      }}
                      className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold shadow-xs"
                    >
                      一键校准全站视频并上传网盘
                    </button>
                  )}
                </div>
              </div>

              {(wholeCal.running || wholeCal.uniqueHandoutsProcessed > 0) && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#61666D]">
                    <span>
                      唯一讲义进度：<strong className="text-[#18191C]">{wholeCal.uniqueHandoutsProcessed}</strong> / {wholeCal.uniqueHandoutsTotal} 份（成功{' '}
                      <strong className="text-emerald-600">{wholeCal.uniqueHandoutsSucceeded}</strong>，跳过 {wholeCal.uniqueHandoutsFailed}）· 本轮新绑定{' '}
                      <strong className="text-[#FB7299]">{wholeCal.episodesNewlyBound}</strong> 集
                    </span>
                    {wholeCal.currentHandoutName && (
                      <span className="truncate max-w-md text-[#00AEEC]">
                        当前：{wholeCal.currentCourseTitle} / {wholeCal.currentHandoutName}
                      </span>
                    )}
                  </div>
                  <div className="h-2 rounded-full bg-white border border-emerald-200 overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-emerald-500 to-[#00AEEC] transition-all duration-300"
                      style={{
                        width: `${
                          wholeCal.uniqueHandoutsTotal > 0
                            ? Math.min(100, Math.round((wholeCal.uniqueHandoutsProcessed / wholeCal.uniqueHandoutsTotal) * 100))
                            : 0
                        }%`,
                      }}
                    />
                  </div>
                  {wholeCal.recentLogs.length > 0 && (
                    <div className="max-h-28 overflow-y-auto rounded-lg bg-white/90 border border-[#E3E5E7] p-2 space-y-1 text-[11px] font-mono">
                      {wholeCal.recentLogs.slice(0, 8).map((l, idx) => (
                        <div key={idx} className={l.ok ? 'text-[#18191C]' : 'text-amber-700'}>
                          {l.message}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="rounded-2xl bg-white border border-[#E3E5E7] p-3.5 flex flex-wrap items-center justify-between gap-3 shadow-xs">
            <div className="flex items-center gap-2 flex-1 min-w-[220px] bg-[#F6F7F8] border border-[#E3E5E7] rounded-lg px-3 py-1.5">
              <Search className="w-3.5 h-3.5 text-[#9499A0] shrink-0" />
              <input
                type="text"
                value={searchQ}
                onChange={(e) => {
                  setSearchQ(e.target.value);
                  setPage(1);
                }}
                placeholder="搜索课程名、机构（粉笔/超格/上岸村/360）、分享链接或路径..."
                className="flex-1 bg-transparent outline-none text-[#18191C]"
              />
              {searchQ && (
                <button
                  type="button"
                  onClick={() => setSearchQ('')}
                  className="text-[11px] text-[#9499A0] hover:text-[#18191C]"
                >
                  清空
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['all', `全部 (${courses.length})`],
                  ['published', `已上架 (${courses.filter((c) => c.published !== false).length})`],
                  ['hidden', `已下架 (${courses.filter((c) => c.published === false).length})`],
                  ['pinned', `已置顶 (${courses.filter((c) => c.pinned).length})`],
                  ['demo', `演示占位 (${demoCount})`],
                  ['error', `失效/异常 (${errorCount})`],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  onClick={() => {
                    setStatusFilter(k);
                    setPage(1);
                  }}
                  className={`px-2.5 py-1 rounded-md font-medium ${
                    statusFilter === k ? 'bg-[#18191C] text-white' : 'bg-[#F1F2F3] text-[#61666D]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-3">
            {pagedCourses.map((c) => {
              const src = c.shareSource;
              if (!src) return null;
              const meta = CLOUD_PROVIDER_META[src.provider];
              const isPublished = c.published !== false;
              const mode: PlaybackMode = c.playbackMode || cloudCfg?.defaultPlaybackMode || 'baidu_m3u8';

              return (
                <div
                  key={c.id}
                  className={`rounded-2xl bg-white border p-4 space-y-3 shadow-xs ${
                    isPublished ? 'border-[#E3E5E7]' : 'border-amber-300 bg-amber-50/30'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span className="px-2 py-0.5 rounded text-white font-semibold shrink-0" style={{ backgroundColor: meta.color }}>
                        {meta.label}
                      </span>
                      <span className="font-bold text-sm text-[#18191C] truncate max-w-lg" title={c.title}>
                        {c.title}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full font-medium ${
                          isPublished ? 'bg-emerald-50 text-emerald-600' : 'bg-amber-100 text-amber-700'
                        }`}
                      >
                        {isPublished ? '前台已上架' : '已下架隐藏'}
                      </span>
                      {c.pinned && (
                        <span className="px-2 py-0.5 rounded-full bg-[#FB7299]/15 text-[#FB7299] font-semibold">
                          置顶推荐
                        </span>
                      )}
                      <span className="px-2 py-0.5 rounded-full bg-[#F1F2F3] text-[#61666D]">
                        {SYNC_STATUS_LABEL[src.syncStatus] || src.syncStatus} · {src.fileCount} 集
                      </span>
                    </div>

                    {/* 实时调控操作按钮组 */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <select
                        value={mode}
                        onChange={(e) => void handleControlCourse(c.id, { playbackMode: e.target.value as PlaybackMode })}
                        className="px-2 py-1 rounded-md border border-[#E3E5E7] bg-[#F6F7F8] text-[#18191C] outline-none cursor-pointer"
                        title="切换该课程的视频分发模式"
                      >
                        <option value="baidu_m3u8">{PLAYBACK_MODE_LABEL.baidu_m3u8}</option>
                        <option value="share_redirect">{PLAYBACK_MODE_LABEL.share_redirect}</option>
                        <option value="direct_url">{PLAYBACK_MODE_LABEL.direct_url}</option>
                        <option value="proxy_stream">{PLAYBACK_MODE_LABEL.proxy_stream}</option>
                      </select>

                      <button
                        onClick={() => void handleControlCourse(c.id, { pinned: !c.pinned })}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border font-medium ${
                          c.pinned
                            ? 'border-[#FB7299] bg-[#FB7299]/10 text-[#FB7299]'
                            : 'border-[#E3E5E7] bg-white hover:border-[#FB7299]'
                        }`}
                      >
                        <Pin className="w-3 h-3" />
                        {c.pinned ? '取消置顶' : '置顶'}
                      </button>

                      <button
                        onClick={() => void handleControlCourse(c.id, { published: !isPublished })}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border font-medium ${
                          isPublished
                            ? 'border-[#E3E5E7] bg-white hover:border-amber-500 hover:text-amber-600'
                            : 'border-emerald-500 bg-emerald-50 text-emerald-700'
                        }`}
                      >
                        {isPublished ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                        {isPublished ? '下架隐藏' : '立即上架'}
                      </button>

                      <button
                        onClick={() => navigate(`/watch/${c.id}`)}
                        className="px-2.5 py-1 rounded-md border border-[#E3E5E7] hover:border-[#00AEEC] text-[#00AEEC] font-medium"
                      >
                        预览
                      </button>

                      <button
                        onClick={async () => {
                          setBatchCalCourseId(c.id);
                          try {
                            const r = await api.batchAutoCalibrateCourse(c.id, { limit: 10 });
                            showToast(
                              `已自动识别并上传 ${r.succeeded} 集云端题库 (.kgq.json)（跳过 ${r.skipped}，失败 ${r.failed}，剩余 ${r.remaining} 集）`
                            );
                            await loadAll();
                          } catch (e) {
                            showToast((e as Error).message);
                          } finally {
                            setBatchCalCourseId(null);
                          }
                        }}
                        disabled={batchCalCourseId === c.id}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 hover:bg-emerald-600 hover:text-white font-semibold transition-colors disabled:opacity-50"
                        title="自动读取讲义 → 识别题目 → 通过 OpenList/网盘上传 .kgq.json → 自动绑定题库链接"
                      >
                        <RefreshCw className={`w-3 h-3 ${batchCalCourseId === c.id ? 'animate-spin' : ''}`} />
                        {batchCalCourseId === c.id ? '识别上传中...' : '识别上传云题库'}
                      </button>

                      <button
                        onClick={() => void handleSyncSource(src.id)}
                        disabled={syncingId === src.id}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#F1F2F3] hover:bg-[#00AEEC] hover:text-white font-semibold transition-colors"
                      >
                        <RefreshCw className={`w-3 h-3 ${syncingId === src.id ? 'animate-spin' : ''}`} />
                        同步
                      </button>

                      <button
                        onClick={() => void handleDeleteSource(c)}
                        className="p-1.5 rounded-md border border-[#E3E5E7] text-[#9499A0] hover:border-rose-500 hover:text-rose-500"
                        title="删除课程与分享源"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* 修改分享链接、提取码或模拟新增选集 */}
                  <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] gap-2.5">
                    <div className="flex items-center gap-2 bg-[#F6F7F8] border border-[#E3E5E7] rounded-lg px-2.5 py-1.5">
                      <span className="text-[#61666D] shrink-0">分享链接：</span>
                      <input
                        type="text"
                        value={editUrls[src.id] ?? src.shareUrl}
                        onChange={(e) => {
                          dirtyUrlsRef.current.add(src.id);
                          setEditUrls((prev) => ({ ...prev, [src.id]: e.target.value }));
                        }}
                        className="flex-1 bg-transparent font-mono text-[#18191C] outline-none min-w-0"
                      />
                      <input
                        type="text"
                        value={editCodes[src.id] ?? src.extractCode ?? ''}
                        onChange={(e) => {
                          dirtyUrlsRef.current.add(`code:${src.id}`);
                          setEditCodes((prev) => ({ ...prev, [src.id]: e.target.value }));
                        }}
                        placeholder="提取码"
                        className="w-16 bg-white border border-[#E3E5E7] rounded px-1.5 py-0.5 font-mono text-center outline-none"
                      />
                      <button
                        onClick={() => void handleUpdateShareUrl(src, false)}
                        className="px-2.5 py-1 rounded bg-[#00AEEC] text-white font-semibold shrink-0 hover:opacity-90"
                      >
                        更新推送
                      </button>
                    </div>

                    <div className="flex items-center gap-2 bg-[#F6F7F8] border border-[#E3E5E7] rounded-lg px-2.5 py-1.5">
                      <span className="text-[#61666D] shrink-0">测试新增选集：</span>
                      <input
                        type="text"
                        value={newEpNames[src.id] || ''}
                        onChange={(e) => setNewEpNames((prev) => ({ ...prev, [src.id]: e.target.value }))}
                        placeholder="新增选集标题（可选）"
                        className="flex-1 bg-transparent text-[#18191C] outline-none min-w-0"
                      />
                      <button
                        onClick={() => void handleUpdateShareUrl(src, true)}
                        className="px-2.5 py-1 rounded bg-[#FB7299] text-white font-semibold shrink-0 hover:opacity-90"
                      >
                        触发变动
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[#9499A0] font-mono text-[11px]">
                    <span className="truncate max-w-md" title={src.folderPath}>
                      目录：{src.folderPath}
                    </span>
                    <span>提取码：{src.extractCode || '无'}</span>
                    <span>轮询：每 {src.autoPollSeconds}s</span>
                    <span>最近同步：{src.lastSyncedAt}</span>
                  </div>
                  {src.errorMessage && (
                    <div className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-1.5 text-rose-600">
                      最近异常：{src.errorMessage}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between rounded-xl bg-white border border-[#E3E5E7] px-4 py-2.5">
              <span className="text-[#61666D]">
                共 {filteredCourses.length} 门课程 · 第 {safePage} / {totalPages} 页
              </span>
              <div className="flex items-center gap-2">
                <button
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1 rounded-md border border-[#E3E5E7] disabled:opacity-40"
                >
                  上一页
                </button>
                <button
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="px-3 py-1 rounded-md border border-[#E3E5E7] disabled:opacity-40"
                >
                  下一页
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab: 真题区管理（无视频纯真题 / PDF / Word 资料合集） */}
      {tab === 'papers' && (
        <div className="space-y-4">
          <div className="rounded-2xl bg-white border border-[#E3E5E7] p-4 flex flex-wrap items-center justify-between gap-3 shadow-xs">
            <div className="space-y-0.5">
              <div className="font-bold text-sm text-[#18191C]">
                真题资料区管理（共 {papers.length} 组 · {papers.reduce((s, p) => s + p.fileCount, 0).toLocaleString()} 份文档）
              </div>
              <p className="text-[11px] text-[#61666D]">
                网盘分享链接里没有视频的纯真题、模考卷、背诵手册等 PDF/Word 分支会自动归入此专区，与视频课程分开管理。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-2 bg-[#F6F7F8] border border-[#E3E5E7] rounded-lg px-3 py-1.5">
                <Search className="w-3.5 h-3.5 text-[#9499A0]" />
                <input
                  type="text"
                  value={paperSearchQ}
                  onChange={(e) => setPaperSearchQ(e.target.value)}
                  placeholder="搜索真题名称、机构或文件名..."
                  className="bg-transparent outline-none text-[#18191C] w-48"
                />
              </div>
              <button
                type="button"
                disabled={groupBusy || Boolean(dailySync?.running)}
                onClick={() => void handleTriggerDailySync()}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 hover:opacity-90 disabled:opacity-40 text-white font-semibold"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${dailySync?.running ? 'animate-spin' : ''}`} />
                {dailySync?.running ? '正在扫描提取中...' : '从现有分享链接扫描提取全部真题'}
              </button>
              <button
                type="button"
                onClick={() => navigate('/papers')}
                className="px-3 py-1.5 rounded-lg border border-[#00AEEC] text-[#00AEEC] hover:bg-[#00AEEC] hover:text-white font-semibold transition-colors"
              >
                打开前台真题区
              </button>
            </div>
          </div>

          {papers.length === 0 ? (
            <div className="rounded-2xl bg-white border border-[#E3E5E7] p-10 text-center text-[#61666D]">
              暂无真题合集，点击右上角「从现有分享链接扫描提取全部真题」或接入新分享链接即可自动归类上线。
            </div>
          ) : (
            <div className="space-y-2.5">
              {papers
                .filter((p) => {
                  const kw = paperSearchQ.trim().toLowerCase();
                  if (!kw) return true;
                  return (
                    p.title.toLowerCase().includes(kw) ||
                    p.institution.toLowerCase().includes(kw) ||
                    p.examCategory.toLowerCase().includes(kw) ||
                    p.files.some((f) => f.name.toLowerCase().includes(kw))
                  );
                })
                .map((p) => {
                  const meta = CLOUD_PROVIDER_META[p.provider];
                  const isPub = p.published !== false;
                  return (
                    <div
                      key={p.id}
                      className={`rounded-2xl bg-white border p-4 space-y-2 shadow-xs ${
                        isPub ? 'border-[#E3E5E7]' : 'border-amber-300 bg-amber-50/30'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span
                            className="px-2 py-0.5 rounded text-white font-semibold shrink-0"
                            style={{ backgroundColor: meta.color }}
                          >
                            {meta.label}
                          </span>
                          <span className="font-bold text-sm text-[#18191C] truncate max-w-lg" title={p.title}>
                            {p.title}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-600 font-semibold">
                            共 {p.fileCount} 份文档
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full font-medium ${
                              isPub ? 'bg-emerald-50 text-emerald-600' : 'bg-amber-100 text-amber-700'
                            }`}
                          >
                            {isPub ? '前台已上架' : '已隐藏'}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <select
                            value={p.examCategory}
                            onChange={(e) => {
                              const nextCat = e.target.value as ExamCategory;
                              void api
                                .updateAdminPaper(p.id, { examCategory: nextCat })
                                .then(() => {
                                  showToast(`已将《${p.title}》分类调整为 ${nextCat}`);
                                  void loadAll();
                                })
                                .catch((err) => showToast((err as Error).message));
                            }}
                            className="px-2 py-1 rounded-md border border-[#E3E5E7] bg-[#F6F7F8] outline-none"
                          >
                            {EXAM_CATS.map((cat) => (
                              <option key={cat} value={cat}>
                                {cat}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => {
                              void api
                                .updateAdminPaper(p.id, { pinned: !p.pinned })
                                .then(() => {
                                  showToast(p.pinned ? '已取消置顶' : '已置顶到真题区顶部');
                                  void loadAll();
                                })
                                .catch((err) => showToast((err as Error).message));
                            }}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border font-medium ${
                              p.pinned
                                ? 'border-[#FB7299] bg-[#FB7299]/10 text-[#FB7299]'
                                : 'border-[#E3E5E7] bg-white hover:border-[#FB7299]'
                            }`}
                          >
                            <Pin className="w-3 h-3" />
                            {p.pinned ? '取消置顶' : '置顶'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              void api
                                .updateAdminPaper(p.id, { published: !isPub })
                                .then(() => {
                                  showToast(isPub ? '已从真题区隐藏' : '已恢复上架真题区');
                                  void loadAll();
                                })
                                .catch((err) => showToast((err as Error).message));
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#E3E5E7] bg-white hover:border-amber-500 font-medium"
                          >
                            {isPub ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                            {isPub ? '隐藏' : '上架'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (!window.confirm(`确定从真题区删除《${p.title}》吗？`)) return;
                              void api
                                .deleteAdminPaper(p.id)
                                .then(() => {
                                  showToast(`已移除真题合集《${p.title}》`);
                                  void loadAll();
                                })
                                .catch((err) => showToast((err as Error).message));
                            }}
                            className="p-1.5 rounded-md border border-[#E3E5E7] text-[#9499A0] hover:border-rose-500 hover:text-rose-500"
                            title="删除真题合集"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <div className="text-[11px] text-[#61666D] truncate">
                        目录：<code className="font-mono">{p.folderPath}</code> · 示例文件：
                        {p.files
                          .slice(0, 3)
                          .map((f) => f.name)
                          .join(' / ')}
                      </div>
                    </div>
                  );
                })}
            </div>
          )}
        </div>
      )}

      {/* Tab 3: 融合式一键网盘配置与选盘中心（默认免登内置 OpenList + 手机扫码一键登录） */}
      {tab === 'cloud' && (
        <div className="space-y-4 max-w-6xl">
          {cloudCfg?.lastAuthError && (
            <div className="rounded-xl bg-rose-50 border border-rose-200 p-3.5 text-rose-700 flex items-center justify-between gap-3">
              <div>
                <strong>凭证告警：</strong>
                {cloudCfg.lastAuthError}（前台已自动平滑降级为网页转链直达，未中断用户访问）
              </div>
            </div>
          )}

          {/* 顶部引擎状态精简条：默认已自动免登内置 OpenList，无需再跳外部后台登录 */}
          {embeddedOl && (
            <div className="rounded-2xl bg-white border border-emerald-300 px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-xs">
              <div className="flex flex-wrap items-center gap-2.5">
                <span
                  className={`w-2.5 h-2.5 rounded-full ${
                    embeddedOl.running ? 'bg-emerald-500 animate-pulse' : 'bg-amber-400'
                  }`}
                />
                <span className="font-bold text-sm text-[#18191C]">内置网盘融合引擎</span>
                <span
                  className={`px-2 py-0.5 rounded-full font-semibold ${
                    embeddedOl.running ? 'bg-emerald-50 text-emerald-600' : 'bg-amber-50 text-amber-600'
                  }`}
                >
                  {embeddedOl.running ? `已自动默认登录运行中 · 已挂载 ${embeddedOl.storages.length} 项` : '未启动'}
                </span>
                <span className="text-[11px] text-[#61666D]">
                  所有网盘配置已直接融合在本页，无需额外登录 OpenList 或手动寻找 refresh_token
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                {embeddedOl.running ? (
                  <>
                    <button
                      type="button"
                      disabled={olBusy}
                      onClick={() => void handleControlEmbeddedOl('restart')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#E3E5E7] bg-[#F6F7F8] hover:border-[#00AEEC] font-medium"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${olBusy ? 'animate-spin' : ''}`} />
                      重启引擎
                    </button>
                    <button
                      type="button"
                      disabled={olBusy}
                      onClick={() => void handleControlEmbeddedOl('stop')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#E3E5E7] bg-white hover:border-rose-500 hover:text-rose-500 font-medium"
                    >
                      <Square className="w-3 h-3" />
                      停止
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={olBusy || !embeddedOl.installed}
                    onClick={() => void handleControlEmbeddedOl('start')}
                    className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-emerald-600 text-white font-semibold hover:opacity-90 disabled:opacity-40"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    一键启动引擎
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 区块 1：选择当前使用的网盘（5 大网盘融合卡片） */}
          <div className="rounded-2xl bg-white border border-[#E3E5E7] p-5 space-y-3.5 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-bold text-sm text-[#18191C]">第一步：选择要配置与使用的网盘</h2>
                <p className="text-[11px] text-[#61666D]">
                  点击卡片立即配置该网盘；支持勾选启用多个网盘，并指定全站默认主用网盘（接入新分享链接时自动默认选中）。
                </p>
              </div>
              {cloudCfg?.activeProvider && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#FB7299]/10 text-[#FB7299] font-semibold">
                  <Star className="w-3.5 h-3.5 fill-current" />
                  当前主用网盘：{CLOUD_PROVIDER_META[cloudCfg.activeProvider].label}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              {PROVIDERS.map((p) => {
                const meta = CLOUD_PROVIDER_META[p];
                const stat = cloudCfg?.providers?.find((item) => item.provider === p);
                const isActive = (cloudCfg?.activeProvider ?? 'baidu') === p;
                const isEnabled = (cloudCfg?.enabledProviders ?? PROVIDERS).includes(p);
                const isSelected = selectedCloud === p;
                return (
                  <div
                    key={p}
                    onClick={() => {
                      setSelectedCloud(p);
                      setProvMountPath(`/kaogong/${p}/default`);
                      setProvRootFolder(p === 'aliyun' ? 'root' : '0');
                    }}
                    className={`rounded-xl border p-3.5 space-y-2.5 cursor-pointer transition-all ${
                      isSelected
                        ? 'border-[#00AEEC] ring-2 ring-[#00AEEC]/15 bg-[#00AEEC]/[0.03]'
                        : 'border-[#E3E5E7] bg-[#F6F7F8]/60 hover:border-[#9499A0]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="inline-flex items-center gap-1.5 font-bold text-[#18191C]">
                        <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: meta.color }} />
                        {meta.label}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${
                          stat?.configured ? 'bg-emerald-50 text-emerald-600' : 'bg-white text-[#9499A0] border border-[#E3E5E7]'
                        }`}
                      >
                        {stat?.configured ? '已配置' : '待配置'}
                      </span>
                    </div>

                    <div className="text-[11px] text-[#61666D] min-h-[16px] truncate">
                      {stat?.configured
                        ? stat.mountCount > 0
                          ? `内置挂载 ${stat.mountCount} 项${stat.preview ? ` · ${stat.preview}` : ''}`
                          : stat.preview || '已就绪'
                        : p === 'baidu'
                          ? '支持手机扫码一键登录'
                          : p === '123pan'
                            ? '账号密码 / 分享码直挂'
                            : '粘贴 Cookie 一键生效'}
                    </div>

                    <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-[#E3E5E7]/70">
                      <button
                        type="button"
                        disabled={savingCloud}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          void handleSelectActiveProvider(p);
                        }}
                        className={`flex-1 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                          isActive
                            ? 'bg-[#FB7299] text-white'
                            : 'bg-white border border-[#E3E5E7] text-[#18191C] hover:border-[#FB7299] hover:text-[#FB7299]'
                        }`}
                      >
                        {isActive ? '★ 当前主用' : '设为主用'}
                      </button>
                      <button
                        type="button"
                        disabled={savingCloud}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          void handleToggleEnabledProvider(p);
                        }}
                        className={`px-2 py-1 rounded-md text-[11px] font-medium border ${
                          isEnabled
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                            : 'border-[#E3E5E7] bg-white text-[#9499A0]'
                        }`}
                      >
                        {isEnabled ? '已启用' : '已停用'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 区块 2：当前选中网盘的一键配置面板 */}
          <div className="rounded-2xl bg-white border border-[#E3E5E7] p-5 space-y-4 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#E3E5E7]/70">
              <div className="flex items-center gap-2">
                <span
                  className="px-2.5 py-0.5 rounded-md text-white font-bold"
                  style={{ backgroundColor: CLOUD_PROVIDER_META[selectedCloud].color }}
                >
                  {CLOUD_PROVIDER_META[selectedCloud].label}
                </span>
                <h2 className="font-bold text-sm text-[#18191C]">第二步：内置一键配置（实时生效 · 免重启）</h2>
              </div>
              <div className="flex items-center gap-2">
                <label className="text-[#61666D]">全站分发模式：</label>
                <select
                  value={defaultMode}
                  onChange={(e) => setDefaultMode(e.target.value as PlaybackMode)}
                  className="rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-2.5 py-1.5 outline-none"
                >
                  <option value="baidu_m3u8">{PLAYBACK_MODE_LABEL.baidu_m3u8}</option>
                  <option value="share_redirect">{PLAYBACK_MODE_LABEL.share_redirect}</option>
                  <option value="direct_url">{PLAYBACK_MODE_LABEL.direct_url}</option>
                  <option value="proxy_stream">{PLAYBACK_MODE_LABEL.proxy_stream}</option>
                </select>
                <button
                  type="button"
                  disabled={savingCloud}
                  onClick={() => void handleSaveCloudConfig(true)}
                  className="px-3 py-1.5 rounded-lg bg-[#FB7299] text-white font-semibold hover:opacity-90 disabled:opacity-50"
                >
                  一键应用到全站课程
                </button>
              </div>
            </div>

            {/* 视频独立直连域名分流（避免视频流消耗主站 CDN / 加速流量） */}
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5 min-w-[240px] flex-1">
                <div className="font-bold text-xs text-emerald-900 flex items-center gap-2">
                  <span>视频独立直连域名分流（省主站加速流量）</span>
                  {cloudCfg?.streamOrigin ? (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-semibold">
                      已分流：{cloudCfg.streamOrigin}
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-white border border-emerald-300 text-emerald-700 text-[10px] font-semibold">
                      百度已直连 CDN · 夸克预留分流
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-emerald-800/85 leading-relaxed">
                  百度 M3U8 已默认由浏览器直连百度 CDN（0 加速流量、0 服务器带宽）。如需让夸克视频也完全不走主站加速流量，请填写一个<strong>不走加速/灰云直连源站</strong>的 HTTPS 子域名（如 <code className="font-mono">https://stream.tangarcin.com</code>），留空则走主站域名。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                <input
                  type="url"
                  value={streamOriginInput}
                  onChange={(e) => setStreamOriginInput(e.target.value)}
                  placeholder="https://stream.tangarcin.com（留空不启用）"
                  className="w-full sm:w-72 rounded-lg bg-white border border-emerald-300 focus:border-emerald-500 px-3 py-1.5 font-mono text-xs outline-none"
                />
                <button
                  type="button"
                  disabled={savingCloud}
                  onClick={() => void handleSaveCloudConfig(false)}
                  className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold shrink-0"
                >
                  保存分流域名
                </button>
              </div>
            </div>

            {/* 百度网盘：首推手机扫码一键登录 */}
            {selectedCloud === 'baidu' && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {/* 左：手机扫码一键登录（最省心，零 refresh_token） */}
                  <div className="rounded-xl border border-[#00AEEC]/40 bg-[#00AEEC]/[0.03] p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="font-bold text-sm text-[#18191C] inline-flex items-center gap-1.5">
                        <QrCode className="w-4 h-4 text-[#00AEEC]" />
                        手机百度网盘 App 扫码一键登录（推荐）
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-full font-semibold ${
                          cloudCfg?.hasBaiduCookie ? 'bg-emerald-50 text-emerald-600' : 'bg-white text-[#61666D] border border-[#E3E5E7]'
                        }`}
                      >
                        {cloudCfg?.hasBaiduCookie ? `已登录 (${cloudCfg.baiduCookiePreview})` : '未登录'}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#61666D] leading-relaxed">
                      无需手动抓包 Cookie、无需寻找 <code className="font-mono">refresh_token</code>！点击下方按钮生成百度官方登录二维码，手机扫一下确认，系统自动保存凭证并全站开启百度 M3U8 流畅播放（普通学员全程免登录）。
                    </p>

                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        disabled={qrLoading}
                        onClick={() => void handleStartBaiduQr()}
                        className="px-4 py-2 rounded-xl bg-[#00AEEC] hover:opacity-90 disabled:opacity-50 text-white font-bold inline-flex items-center gap-1.5"
                      >
                        <QrCode className="w-4 h-4" />
                        {qrLoading ? '生成中...' : qrImage ? '刷新二维码' : '生成百度扫码登录二维码'}
                      </button>
                      {qrImage && (
                        <button
                          type="button"
                          onClick={() => {
                            setQrSign(null);
                            setQrImage(null);
                            setQrStatusText('');
                          }}
                          className="px-3 py-2 rounded-xl border border-[#E3E5E7] bg-white text-[#61666D] hover:text-[#18191C]"
                        >
                          取消扫码
                        </button>
                      )}
                    </div>

                    {qrImage && (
                      <div className="flex items-center gap-4 pt-2">
                        <img
                          src={qrImage}
                          alt="百度网盘登录二维码"
                          className="w-36 h-36 rounded-xl border border-[#E3E5E7] bg-white p-1.5 shadow-xs"
                        />
                        <div className="space-y-1.5 text-[#18191C]">
                          <div className="font-semibold text-[#00AEEC]">{qrStatusText || '等待扫码...'}</div>
                          <div className="text-[11px] text-[#61666D]">
                            打开手机「百度网盘 App」或「百度 App」→ 右上角扫一扫 → 点击确认登录即可自动完成配置。
                          </div>
                        </div>
                      </div>
                    )}
                    {!qrImage && qrStatusText && (
                      <div className="text-[11px] text-[#00AEEC] font-medium">{qrStatusText}</div>
                    )}
                  </div>

                  {/* 右：画质与手动 Cookie 兜底 */}
                  <div className="rounded-xl border border-[#E3E5E7] bg-[#F6F7F8]/60 p-4 space-y-3">
                    <div className="font-bold text-sm text-[#18191C]">画质设置 & 手动 Cookie 备用</div>
                    <div className="space-y-1">
                      <label className="font-semibold text-[#18191C]">百度 M3U8 默认播放画质</label>
                      <select
                        value={bdQuality}
                        onChange={(e) => setBdQuality(e.target.value as BaiduM3u8Quality)}
                        className="w-full rounded-lg bg-white border border-[#E3E5E7] px-3 py-2 outline-none"
                      >
                        <option value="M3U8_AUTO_480">480P 流畅省流（默认推荐 · 低码率秒播）</option>
                        <option value="M3U8_AUTO_360">360P 极速弱网（最省流量）</option>
                        <option value="M3U8_AUTO_720">720P 自动高清</option>
                        <option value="M3U8_AUTO_1080">1080P 超清（需 SVIP）</option>
                        <option value="M3U8_FLV_264_480">480P 兼容流</option>
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="font-semibold text-[#18191C]">手动粘贴 Cookie（扫码不便时备用）</label>
                      <textarea
                        rows={2}
                        value={bdCookieInput}
                        onChange={(e) => setBdCookieInput(e.target.value)}
                        placeholder={
                          cloudCfg?.hasBaiduCookie
                            ? `当前已保存 ${cloudCfg.baiduCookiePreview}；留空保持不变`
                            : '选填：粘贴含 BDUSS=...; STOKEN=... 的 Cookie'
                        }
                        className="w-full rounded-lg bg-white border border-[#E3E5E7] focus:border-[#00AEEC] p-2 font-mono outline-none"
                      />
                    </div>

                    <button
                      type="button"
                      disabled={savingCloud}
                      onClick={() => void handleSaveCloudConfig(false)}
                      className="px-4 py-1.5 rounded-lg bg-[#18191C] hover:opacity-90 disabled:opacity-50 text-white font-semibold inline-flex items-center gap-1.5"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      保存百度设置
                    </button>
                  </div>
                </div>

                {/* 折叠的进阶 OAuth refresh_token 挂载（不打扰普通用户） */}
                <div className="rounded-xl border border-[#E3E5E7] overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowBaiduOauth((v) => !v)}
                    className="w-full px-4 py-2.5 bg-[#F6F7F8] flex items-center justify-between text-[#61666D] hover:text-[#18191C] font-medium"
                  >
                    <span>进阶选项：使用百度 OAuth refresh_token 挂载到内置 OpenList（可选，适合长期挂机免掉线）</span>
                    {showBaiduOauth ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                  </button>
                  {showBaiduOauth && (
                    <form onSubmit={handleMountBaidu} className="p-4 space-y-2.5 bg-white">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <input
                          type="text"
                          value={mountPathInput}
                          onChange={(e) => setMountPathInput(e.target.value)}
                          required
                          placeholder="挂载路径，如 /kaogong/baidu/分享ID"
                          className="rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-2.5 py-1.5 font-mono outline-none"
                        />
                        <input
                          type="text"
                          value={mountRootFolder}
                          onChange={(e) => setMountRootFolder(e.target.value)}
                          placeholder="网盘内根文件夹，如 /"
                          className="rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-2.5 py-1.5 font-mono outline-none"
                        />
                        <select
                          value={mountDownloadApi}
                          onChange={(e) => setMountDownloadApi(e.target.value as 'official' | 'crack' | 'crack_video')}
                          className="rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-2.5 py-1.5 outline-none"
                        >
                          <option value="crack_video">视频转码流 (M3U8)</option>
                          <option value="official">官方直链接口</option>
                          <option value="crack">加速直链接口</option>
                        </select>
                      </div>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="password"
                          value={mountRefreshToken}
                          onChange={(e) => setMountRefreshToken(e.target.value)}
                          required
                          placeholder="粘贴百度 OAuth refresh_token"
                          className="flex-1 rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-2.5 py-1.5 font-mono outline-none"
                        />
                        <button
                          type="submit"
                          disabled={olBusy}
                          className="px-4 py-1.5 rounded-lg bg-[#FB7299] text-white font-semibold hover:opacity-90 shrink-0"
                        >
                          一键挂载百度 OAuth
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              </div>
            )}

            {/* 夸克网盘：手机夸克 APP 扫码一键登录 + 手动 Cookie 兜底 */}
            {selectedCloud === 'quark' && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* 左：夸克 APP 扫码一键登录 */}
                <div className="rounded-xl border border-[#00AEEC]/40 bg-[#00AEEC]/5 p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-bold text-sm text-[#18191C] inline-flex items-center gap-1.5">
                      <QrCode className="w-4 h-4 text-[#00AEEC]" />
                      手机夸克 APP 扫码一键登录（推荐）
                    </div>
                    {(() => {
                      const qStatus = cloudCfg?.providers.find((p) => p.provider === 'quark');
                      return (
                        <span
                          className={`px-2 py-0.5 rounded-full font-semibold ${
                            qStatus?.configured ? 'bg-emerald-50 text-emerald-600' : 'bg-white text-[#61666D] border border-[#E3E5E7]'
                          }`}
                        >
                          {qStatus?.configured ? `已登录 (${qStatus.preview || '已挂载'})` : '未登录'}
                        </span>
                      );
                    })()}
                  </div>
                  <p className="text-[11px] text-[#61666D] leading-relaxed">
                    无需手工抓包 Cookie！点击下方按钮生成夸克官方登录二维码，手机打开「夸克 APP」扫一扫确认后，系统自动保存凭证、挂载内置 OpenList，并为全部夸克课程开启<strong>站内低码率 M3U8 流畅播放（支持弱网自动降画质）</strong>与自动讲义校准。
                  </p>

                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      disabled={quarkQrLoading}
                      onClick={() => void handleStartQuarkQr()}
                      className="px-4 py-2 rounded-xl bg-[#00AEEC] hover:opacity-90 disabled:opacity-50 text-white font-bold inline-flex items-center gap-1.5"
                    >
                      <QrCode className="w-4 h-4" />
                      {quarkQrLoading ? '生成中...' : quarkQrImage ? '刷新夸克二维码' : '生成夸克扫码登录二维码'}
                    </button>
                    {quarkQrImage && (
                      <button
                        type="button"
                        onClick={() => {
                          setQuarkQrSign(null);
                          setQuarkQrImage(null);
                          setQuarkQrStatusText('');
                        }}
                        className="px-3 py-2 rounded-xl border border-[#E3E5E7] bg-white text-[#61666D] hover:text-[#18191C]"
                      >
                        取消扫码
                      </button>
                    )}
                  </div>

                  {quarkQrImage && (
                    <div className="flex items-center gap-4 pt-2">
                      <img
                        src={quarkQrImage}
                        alt="夸克网盘登录二维码"
                        className="w-36 h-36 rounded-xl border border-[#E3E5E7] bg-white p-1.5 shadow-xs"
                      />
                      <div className="space-y-1.5 text-[#18191C]">
                        <div className="font-semibold text-[#00AEEC]">{quarkQrStatusText || '等待扫码...'}</div>
                        <div className="text-[11px] text-[#61666D]">
                          打开手机「夸克 APP」→ 点击右上角扫一扫 → 确认登录后自动配置并热生效。
                        </div>
                      </div>
                    </div>
                  )}
                  {!quarkQrImage && quarkQrStatusText && (
                    <div className="text-[11px] text-[#00AEEC] font-medium">{quarkQrStatusText}</div>
                  )}
                </div>

                {/* 右：手动粘贴夸克 Cookie 备用 */}
                <form
                  onSubmit={(e) => void handleOneClickMountProvider(e, true)}
                  className="rounded-xl border border-[#E3E5E7] bg-[#F6F7F8]/60 p-4 space-y-3"
                >
                  <div className="font-bold text-sm text-[#18191C]">手动粘贴夸克 Cookie（扫码不便时备用）</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div className="space-y-1">
                      <label className="font-semibold text-[#18191C]">内置挂载路径</label>
                      <input
                        type="text"
                        value={provMountPath}
                        onChange={(e) => setProvMountPath(e.target.value)}
                        placeholder="/kaogong/quark/default"
                        className="w-full rounded-lg bg-white border border-[#E3E5E7] px-3 py-2 font-mono outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="font-semibold text-[#18191C]">网盘根目录 ID（默认 0）</label>
                      <input
                        type="text"
                        value={provRootFolder}
                        onChange={(e) => setProvRootFolder(e.target.value)}
                        placeholder="0"
                        className="w-full rounded-lg bg-white border border-[#E3E5E7] px-3 py-2 font-mono outline-none"
                      />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-[#18191C]">夸克网盘 Cookie</label>
                    <textarea
                      rows={3}
                      value={provCookieInput}
                      onChange={(e) => setProvCookieInput(e.target.value)}
                      required
                      placeholder="粘贴 pan.quark.cn 网页版登录 Cookie（含 __pus / __puus）"
                      className="w-full rounded-lg bg-white border border-[#E3E5E7] focus:border-[#00AEEC] p-2.5 font-mono outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={olBusy}
                    className="px-4 py-2 rounded-xl bg-[#00AEEC] hover:opacity-90 disabled:opacity-50 text-white font-bold inline-flex items-center gap-1.5"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    保存 Cookie 并一键融合挂载
                  </button>
                </form>
              </div>
            )}

            {/* UC 网盘：融合一键配置（同时写入站端热配置 + 自动挂载内置 OpenList） */}
            {selectedCloud === 'uc' && (
              <form onSubmit={(e) => void handleOneClickMountProvider(e, true)} className="space-y-3">
                <p className="text-[#61666D]">
                  粘贴一次 <strong>{CLOUD_PROVIDER_META[selectedCloud].label}</strong> 网页版 Cookie，点击下方按钮即可<strong>同时完成站端分享解析 + 内置引擎自动挂载</strong>，并自动切换为主用网盘。
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="space-y-1">
                    <label className="font-semibold text-[#18191C]">内置挂载路径</label>
                    <input
                      type="text"
                      value={provMountPath}
                      onChange={(e) => setProvMountPath(e.target.value)}
                      placeholder={`/kaogong/${selectedCloud}/default`}
                      className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 font-mono outline-none"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-[#18191C]">网盘根目录 ID（默认 0）</label>
                    <input
                      type="text"
                      value={provRootFolder}
                      onChange={(e) => setProvRootFolder(e.target.value)}
                      placeholder="0"
                      className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 font-mono outline-none"
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="font-semibold text-[#18191C]">{CLOUD_PROVIDER_META[selectedCloud].label} Cookie</label>
                  <textarea
                    rows={3}
                    value={provCookieInput}
                    onChange={(e) => setProvCookieInput(e.target.value)}
                    required
                    placeholder={`粘贴 ${CLOUD_PROVIDER_META[selectedCloud].label} 网页版登录 Cookie`}
                    className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] focus:border-[#00AEEC] p-2.5 font-mono outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={olBusy}
                  className="px-5 py-2 rounded-xl bg-[#00AEEC] hover:opacity-90 disabled:opacity-50 text-white font-bold inline-flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  一键融合配置并设为当前使用网盘
                </button>
              </form>
            )}

            {/* 123云盘：支持账号密码直登 或 分享码免登挂载 */}
            {selectedCloud === '123pan' && (
              <form onSubmit={(e) => void handleOneClickMountProvider(e, true)} className="space-y-3">
                <p className="text-[#61666D]">
                  <strong>123云盘</strong>支持<strong>账号密码直接挂载</strong>或<strong>粘贴分享码免登录直挂</strong>（二选一填写即可，系统自动通过内置引擎完成对接）。
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    value={provMountPath}
                    onChange={(e) => setProvMountPath(e.target.value)}
                    placeholder="挂载路径，如 /kaogong/123pan/default"
                    className="rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 font-mono outline-none"
                  />
                  <input
                    type="text"
                    value={provRootFolder}
                    onChange={(e) => setProvRootFolder(e.target.value)}
                    placeholder="根目录 ID（默认 0）"
                    className="rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 font-mono outline-none"
                  />
                  <input
                    type="text"
                    value={provUsername}
                    onChange={(e) => setProvUsername(e.target.value)}
                    placeholder="方式 A：123云盘账号（手机号/邮箱）"
                    className="rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 outline-none"
                  />
                  <input
                    type="password"
                    value={provPassword}
                    onChange={(e) => setProvPassword(e.target.value)}
                    placeholder="方式 A：123云盘密码"
                    className="rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 outline-none"
                  />
                  <input
                    type="text"
                    value={provShareKey}
                    onChange={(e) => setProvShareKey(e.target.value)}
                    placeholder="方式 B（免登）：123云盘分享码 shareKey"
                    className="rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 font-mono outline-none"
                  />
                  <input
                    type="text"
                    value={provSharePwd}
                    onChange={(e) => setProvSharePwd(e.target.value)}
                    placeholder="方式 B（免登）：分享提取码（无留空）"
                    className="rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 font-mono outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={olBusy}
                  className="px-5 py-2 rounded-xl bg-[#00AEEC] hover:opacity-90 disabled:opacity-50 text-white font-bold inline-flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  一键挂载 123云盘并设为当前使用网盘
                </button>
              </form>
            )}

            {/* 阿里云盘：融合一键配置 */}
            {selectedCloud === 'aliyun' && (
              <form onSubmit={(e) => void handleOneClickMountProvider(e, true)} className="space-y-3">
                <p className="text-[#61666D]">
                  填写阿里云盘授权令牌（可同时填分享 ID 直接挂载分享目录）或 Cookie，一键融合挂载到内置引擎并设为当前使用网盘。
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    value={provMountPath}
                    onChange={(e) => setProvMountPath(e.target.value)}
                    placeholder="挂载路径，如 /kaogong/aliyun/default"
                    className="rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 font-mono outline-none"
                  />
                  <input
                    type="text"
                    value={provRootFolder}
                    onChange={(e) => setProvRootFolder(e.target.value)}
                    placeholder="根目录 ID（默认 root）"
                    className="rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 font-mono outline-none"
                  />
                  <input
                    type="password"
                    value={provToken}
                    onChange={(e) => setProvToken(e.target.value)}
                    placeholder="阿里云盘授权令牌（refresh_token / access_token）"
                    className="sm:col-span-2 rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 font-mono outline-none"
                  />
                  <input
                    type="text"
                    value={provShareKey}
                    onChange={(e) => setProvShareKey(e.target.value)}
                    placeholder="可选：阿里云盘分享 share_id（留空挂载个人盘）"
                    className="rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 font-mono outline-none"
                  />
                  <input
                    type="text"
                    value={provSharePwd}
                    onChange={(e) => setProvSharePwd(e.target.value)}
                    placeholder="可选：分享提取码"
                    className="rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 font-mono outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={olBusy}
                  className="px-5 py-2 rounded-xl bg-[#00AEEC] hover:opacity-90 disabled:opacity-50 text-white font-bold inline-flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  一键挂载阿里云盘并设为当前使用网盘
                </button>
              </form>
            )}
          </div>

          {/* 区块 3：已融合挂载的网盘存储列表 + 折叠的高级外部 OpenList 设置 */}
          <div className="rounded-2xl bg-white border border-[#E3E5E7] p-5 space-y-3 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-sm text-[#18191C]">
                已融合挂载的网盘存储 ({embeddedOl?.storages.length ?? 0})
              </div>
              <button
                type="button"
                onClick={() => setShowAdvancedCloud((v) => !v)}
                className="inline-flex items-center gap-1 text-[#61666D] hover:text-[#18191C] font-medium"
              >
                {showAdvancedCloud ? '收起高级外部 OpenList 配置' : '高级：自定义外部 OpenList / 302 设置'}
                {showAdvancedCloud ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            </div>

            {!embeddedOl || embeddedOl.storages.length === 0 ? (
              <div className="rounded-xl bg-[#F6F7F8] border border-[#E3E5E7] p-3.5 text-[#61666D]">
                当前尚无额外挂载存储。若使用<strong>百度网盘</strong>，直接用上方「手机扫码一键登录」即可播放全站百度分享视频，无需手动挂载。
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {embeddedOl.storages.map((st) => (
                  <div
                    key={st.id}
                    className="px-3.5 py-2.5 rounded-xl bg-[#F6F7F8] border border-[#E3E5E7] flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-mono font-semibold text-[#18191C] truncate">{st.mountPath}</div>
                      <div className="text-[11px] text-[#61666D]">
                        驱动：{st.driver} · 状态：{st.status} {st.remark ? `· ${st.remark}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDeleteEmbeddedStorage(st.id)}
                      className="text-[#9499A0] hover:text-rose-500 p-1 shrink-0"
                      title="移除挂载"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {showAdvancedCloud && (
              <div className="pt-3 border-t border-[#E3E5E7] space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="space-y-1">
                    <label className="font-semibold text-[#18191C]">OpenList 服务地址（默认自动使用内置引擎）</label>
                    <input
                      type="url"
                      value={olUrl}
                      onChange={(e) => setOlUrl(e.target.value)}
                      placeholder="http://127.0.0.1:5244"
                      className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 font-mono outline-none"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-[#18191C]">
                      OpenList Token（{cloudCfg?.hasOpenlistToken ? '已自动鉴权，留空保持不变' : '留空自动使用内置'}）
                    </label>
                    <input
                      type="password"
                      value={olToken}
                      onChange={(e) => setOlToken(e.target.value)}
                      placeholder="••••••••（默认自动免登，无需填写）"
                      className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 font-mono outline-none"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-[#18191C]">挂载根路径模板</label>
                    <input
                      type="text"
                      value={olRoot}
                      onChange={(e) => setOlRoot(e.target.value)}
                      placeholder="/kaogong/{provider}/{shareId}"
                      className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 font-mono outline-none"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-[#18191C]">挂载访问密码（可选）</label>
                    <input
                      type="password"
                      value={olPassword}
                      onChange={(e) => setOlPassword(e.target.value)}
                      placeholder="无密码留空"
                      className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 font-mono outline-none"
                    />
                  </div>
                </div>
                <label className="flex items-center gap-2 cursor-pointer select-none text-[#18191C]">
                  <input
                    type="checkbox"
                    checked={olUse302}
                    onChange={(e) => setOlUse302(e.target.checked)}
                    className="accent-emerald-600"
                  />
                  <span>优先使用 302 / CDN 直链播放（零服务器视频带宽；遇跨域自动回退代理）</span>
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleTestOpenlist()}
                    disabled={testingOl || !olUrl.trim()}
                    className="px-3.5 py-1.5 rounded-lg border border-[#00AEEC] text-[#00AEEC] hover:bg-[#00AEEC] hover:text-white disabled:opacity-40 font-semibold transition-colors"
                  >
                    {testingOl ? '测试中...' : '测试连通性'}
                  </button>
                  <button
                    type="button"
                    disabled={savingCloud}
                    onClick={() => void handleSaveCloudConfig(false)}
                    className="px-3.5 py-1.5 rounded-lg bg-[#18191C] text-white font-semibold hover:opacity-90"
                  >
                    保存高级配置
                  </button>
                  {olTestMsg && <span className="text-[#61666D]">{olTestMsg}</span>}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 4: 一键接入新网盘分享链接（仅需粘贴链接/文案，自动拆分支并对应讲义） */}
      {tab === 'import' && (
        <div className="space-y-4 max-w-5xl">
          <form
            onSubmit={handleStartSmartImport}
            className="rounded-2xl bg-white border border-[#00AEEC]/40 p-5 space-y-4 shadow-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-bold text-base text-[#18191C] inline-flex items-center gap-2">
                  <Link2 className="w-4 h-4 text-[#00AEEC]" />
                  只需粘贴分享链接或整段分享文案 · 一键自动识别分支、对应讲义并校准题目
                </div>
                <p className="text-[#61666D] mt-0.5">
                  直接粘贴百度 / 夸克 / UC / 阿里云盘 / 123云盘的分享文案（含提取码），系统自动递归扫描分支与 PDF/Word 讲义，并在导入完成后自动于后台识别讲义题目、上传云端题库（.kgq.json）并绑定到每一集视频。
                </p>
              </div>
            </div>

            <textarea
              rows={3}
              value={smartRawText}
              onChange={(e) => setSmartRawText(e.target.value)}
              placeholder="直接粘贴完整分享文案或链接，例如：复制这段内容后打开百度网盘APP，操作更方便哦。 链接:https://pan.baidu.com/s/1Cs0wFFPsa5qQGC8uGrVO8w?pwd=aoia"
              className="w-full rounded-xl bg-[#F6F7F8] border border-[#E3E5E7] focus:border-[#00AEEC] p-3 font-mono text-xs outline-none leading-relaxed"
            />

            {smartPreview && (
              <div className="rounded-xl bg-emerald-50/70 border border-emerald-200 px-3.5 py-2 flex flex-wrap items-center gap-2.5 text-[11px]">
                <span
                  className="px-2 py-0.5 rounded text-white font-semibold"
                  style={{ backgroundColor: CLOUD_PROVIDER_META[smartPreview.provider].color }}
                >
                  已识别：{CLOUD_PROVIDER_META[smartPreview.provider].label}
                </span>
                <span className="font-mono text-[#18191C] truncate max-w-lg">{smartPreview.url}</span>
                {smartPreview.extractCode && (
                  <span className="px-2 py-0.5 rounded bg-white border border-emerald-200 font-mono text-emerald-700 font-semibold">
                    提取码：{smartPreview.extractCode}
                  </span>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="text-[#61666D]">导入后默认播放模式：</span>
                <select
                  value={newPlaybackMode}
                  onChange={(e) => setNewPlaybackMode(e.target.value as PlaybackMode)}
                  className="rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-2.5 py-1.5 outline-none"
                >
                  <option value="baidu_m3u8">{PLAYBACK_MODE_LABEL.baidu_m3u8}</option>
                  <option value="share_redirect">{PLAYBACK_MODE_LABEL.share_redirect}</option>
                  <option value="direct_url">{PLAYBACK_MODE_LABEL.direct_url}</option>
                  <option value="proxy_stream">{PLAYBACK_MODE_LABEL.proxy_stream}</option>
                </select>
              </div>

              <button
                type="submit"
                disabled={smartImporting || !smartRawText.trim()}
                className="px-5 py-2.5 rounded-xl bg-[#FB7299] hover:opacity-90 disabled:opacity-40 text-white text-sm font-bold inline-flex items-center gap-1.5"
              >
                <RefreshCw className={`w-4 h-4 ${smartImporting ? 'animate-spin' : ''}`} />
                {smartImporting ? '正在智能扫描分支与讲义...' : '一键智能扫描分支并接入全站'}
              </button>
            </div>

            {smartJob && (
              <div
                className={`rounded-xl border p-4 space-y-2.5 ${
                  smartJob.status === 'done'
                    ? 'border-emerald-300 bg-emerald-50/40'
                    : smartJob.status === 'error'
                      ? 'border-rose-300 bg-rose-50/50'
                      : 'border-[#00AEEC]/40 bg-[#00AEEC]/[0.03]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-[#18191C]">{smartJob.phase}</div>
                  <div className="font-mono text-[11px] text-[#61666D]">
                    已扫描目录 {smartJob.scannedFolders} 个 · 识别分支 {smartJob.discoveredBranches} 个
                  </div>
                </div>
                {smartJob.status === 'done' && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap gap-2 text-[11px]">
                      <span className="px-2.5 py-1 rounded-full bg-white border border-emerald-200 font-semibold text-emerald-700">
                        新增课程：{smartJob.importedCourses} 门（更新 {smartJob.updatedCourses} 门）
                      </span>
                      <span className="px-2.5 py-1 rounded-full bg-white border border-emerald-200 font-semibold text-[#00AEEC]">
                        视频总集数：{smartJob.importedEpisodes.toLocaleString()} 集
                      </span>
                      <span className="px-2.5 py-1 rounded-full bg-white border border-emerald-200 font-semibold text-[#FB7299]">
                        自动对应讲义：{smartJob.matchedEpisodes.toLocaleString()} 集 / 共 {smartJob.totalHandouts.toLocaleString()} 份讲义
                      </span>
                    </div>
                    {smartJob.branches.length > 0 && (
                      <div className="max-h-60 overflow-y-auto rounded-lg bg-white border border-[#E3E5E7] divide-y divide-[#E3E5E7]/60">
                        {smartJob.branches.map((b) => (
                          <div key={b.folderPath} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <div className="min-w-0 flex-1">
                              <span className="font-semibold text-[#18191C]">{b.title}</span>
                              <span className="ml-2 text-[#9499A0]">
                                {b.examCategory} · {b.subjectLabel}
                              </span>
                            </div>
                            <span className="font-mono text-[#61666D] shrink-0">
                              {b.episodeCount} 集视频 · {b.handoutCount} 份讲义（已匹配 {b.matchedEpisodes} 集）
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </form>

          {/* 折叠的手动单课接入表单（高级备用） */}
          <div className="rounded-2xl bg-white border border-[#E3E5E7] overflow-hidden shadow-xs">
            <button
              type="button"
              onClick={() => setShowManualImport((v) => !v)}
              className="w-full px-5 py-3 bg-[#F6F7F8] flex items-center justify-between text-[#61666D] hover:text-[#18191C] font-semibold"
            >
              <span>高级选项：手动指定单个自定义目录与讲义链接</span>
              {showManualImport ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {showManualImport && (
              <form onSubmit={handleCreateSource} className="p-5 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="space-y-1">
                    <label className="font-semibold text-[#18191C]">课程名称</label>
                    <input
                      type="text"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      required
                      placeholder="如：2027国考资料分析高频速算特训班"
                className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 outline-none focus:border-[#00AEEC]"
              />
            </div>

            <div className="space-y-1">
              <label className="font-semibold text-[#18191C]">考试大类</label>
              <select
                value={examCategory}
                onChange={(e) => setExamCategory(e.target.value as ExamCategory)}
                className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 outline-none"
              >
                {EXAM_CATS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="font-semibold text-[#18191C]">右侧题目模式</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSubject('xingce');
                    setSubjectLabel(examCategory === '事业编' ? '职测' : '行测');
                  }}
                  className={`py-2 rounded-lg border font-semibold ${
                    subject === 'xingce'
                      ? 'border-[#00AEEC] bg-[#00AEEC]/15 text-[#00AEEC]'
                      : 'border-[#E3E5E7] bg-[#F6F7F8] text-[#61666D]'
                  }`}
                >
                  客观题（A/B/C/D）
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSubject('shenlun');
                    setSubjectLabel(examCategory === '事业编' ? '综应' : '申论');
                  }}
                  className={`py-2 rounded-lg border font-semibold ${
                    subject === 'shenlun'
                      ? 'border-[#FB7299] bg-[#FB7299]/15 text-[#FB7299]'
                      : 'border-[#E3E5E7] bg-[#F6F7F8] text-[#61666D]'
                  }`}
                >
                  申论/综应（独立分页材料）
                </button>
              </div>
            </div>

            <div className="space-y-1">
              <label className="font-semibold text-[#18191C]">视频分发策略（控制服务器负载）</label>
              <select
                value={newPlaybackMode}
                onChange={(e) => setNewPlaybackMode(e.target.value as PlaybackMode)}
                className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 outline-none"
              >
                <option value="baidu_m3u8">{PLAYBACK_MODE_LABEL.baidu_m3u8}</option>
                <option value="share_redirect">{PLAYBACK_MODE_LABEL.share_redirect}</option>
                <option value="direct_url">{PLAYBACK_MODE_LABEL.direct_url}</option>
                <option value="proxy_stream">{PLAYBACK_MODE_LABEL.proxy_stream}</option>
              </select>
            </div>

            <div className="space-y-1 sm:col-span-2">
              <label className="font-semibold text-[#18191C]">网盘类型</label>
              <div className="flex flex-wrap gap-1.5">
                {PROVIDERS.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setProvider(p)}
                    className={`px-2.5 py-1.5 rounded-lg border font-semibold ${
                      provider === p
                        ? 'border-[#00AEEC] bg-[#00AEEC]/15 text-[#00AEEC]'
                        : 'border-[#E3E5E7] bg-[#F6F7F8] text-[#61666D]'
                    }`}
                  >
                    {CLOUD_PROVIDER_META[p].label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1 sm:col-span-2">
              <label className="font-semibold text-[#18191C]">网盘分享链接（百度 / 夸克 / UC / 阿里 / 123云盘）</label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="url"
                  value={shareUrl}
                  onChange={(e) => setShareUrl(e.target.value)}
                  required
                  placeholder="https://pan.baidu.com/s/... 或 https://pan.quark.cn/s/... 或 https://drive.uc.cn/s/..."
                  className="flex-1 rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 font-mono outline-none focus:border-[#00AEEC]"
                />
                <input
                  type="text"
                  value={extractCode}
                  onChange={(e) => setExtractCode(e.target.value)}
                  placeholder="提取码（可选）"
                  className="sm:w-32 rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 font-mono outline-none"
                />
              </div>
            </div>

            <div className="space-y-1 sm:col-span-2">
              <label className="font-semibold text-[#18191C]">分享内目标目录路径（留空 / 表示根目录）</label>
              <input
                type="text"
                value={folderPath}
                onChange={(e) => setFolderPath(e.target.value)}
                placeholder="/例如/视频课程/资料分析"
                className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 font-mono outline-none focus:border-[#00AEEC]"
              />
            </div>

            <div className="space-y-1">
              <label className="font-semibold text-[#18191C]">模块标签</label>
              <input
                type="text"
                value={moduleName}
                onChange={(e) => setModuleName(e.target.value)}
                className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 outline-none"
              />
            </div>

            <div className="space-y-1">
              <label className="font-semibold text-[#18191C]">主讲老师</label>
              <input
                type="text"
                value={teacher}
                onChange={(e) => setTeacher(e.target.value)}
                className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 outline-none"
              />
            </div>

            <div className="space-y-2 sm:col-span-2 pt-2 border-t border-[#E3E5E7]/70">
              <div className="font-semibold text-[#18191C]">
                额外讲义转存链接（可选，留空时自动匹配分享目录内的 PDF 讲义）
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {PROVIDERS.map((p) => (
                  <div key={p} className="flex items-center gap-2 bg-[#F6F7F8] border border-[#E3E5E7] rounded-lg px-2.5 py-1.5">
                    <span className="text-[#61666D] shrink-0 w-16">{CLOUD_PROVIDER_META[p].label}</span>
                    <input
                      type="url"
                      value={handoutUrls[p] || ''}
                      onChange={(e) => setHandoutUrls((prev) => ({ ...prev, [p]: e.target.value }))}
                      placeholder={`填写 ${CLOUD_PROVIDER_META[p].label} 讲义链接（选填）`}
                      className="flex-1 bg-transparent font-mono outline-none min-w-0"
                    />
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="submit"
              className="px-5 py-2.5 rounded-xl bg-[#FB7299] hover:opacity-90 text-white text-sm font-bold inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              接入分享源并实时发布到前台
            </button>
          </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Tab 4: AI 题目校准台 */}
      {tab === 'calibrate' && (
        <div className="space-y-4">
          <div className="rounded-2xl bg-white border border-[#E3E5E7] p-4 flex flex-wrap items-center justify-between gap-3 shadow-xs">
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                value={calCourseId}
                onChange={(e) => setCalCourseId(e.target.value)}
                className="rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-1.5 outline-none max-w-sm"
              >
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>

              <select
                value={calEpisodeId}
                onChange={(e) => {
                  const eid = e.target.value;
                  setCalEpisodeId(eid);
                  const found = calEpisodes.find(ep => ep.id === eid);
                  if (found) setCalQuestions(found.questions);
                }}
                className="rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-1.5 outline-none max-w-sm"
              >
                {calEpisodes.map((ep) => (
                  <option key={ep.id} value={ep.id}>
                    {ep.code} · {ep.title}
                  </option>
                ))}
              </select>
            </div>

            <button
              onClick={() => void handleSaveCalibration()}
              disabled={!calEpisodeId}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[#FB7299] text-white font-semibold hover:opacity-90"
            >
              <Save className="w-3.5 h-3.5" />
              保存并实时生效到播放页
            </button>
          </div>

          <div className="space-y-3">
            {calQuestions.length === 0 ? (
              <div className="rounded-xl bg-white border border-[#E3E5E7] p-8 text-center text-[#61666D]">
                当前选集尚未录入题目，可先在下方新增或从已校准选集切换查看。
              </div>
            ) : (
              calQuestions.map((q, idx) => (
                <div key={q.id} className="rounded-xl bg-white border border-[#E3E5E7] p-4 space-y-2.5 shadow-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2 py-0.5 rounded bg-[#00AEEC]/15 text-[#00AEEC] font-bold">第 {q.id} 题</span>
                      <input
                        type="text"
                        value={q.module}
                        onChange={(e) =>
                          setCalQuestions((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, module: e.target.value } : item))
                          )
                        }
                        className="w-28 rounded bg-[#F6F7F8] border border-[#E3E5E7] px-2 py-1 outline-none"
                      />
                      <span className="text-[#61666D]">起始秒：</span>
                      <input
                        type="number"
                        value={q.startSec}
                        onChange={(e) =>
                          setCalQuestions((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, startSec: Number(e.target.value) } : item))
                          )
                        }
                        className="w-20 rounded bg-[#F6F7F8] border border-[#E3E5E7] px-2 py-1 font-mono outline-none"
                      />
                      <span className="text-[#61666D]">结束秒：</span>
                      <input
                        type="number"
                        value={q.endSec}
                        onChange={(e) =>
                          setCalQuestions((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, endSec: Number(e.target.value) } : item))
                          )
                        }
                        className="w-20 rounded bg-[#F6F7F8] border border-[#E3E5E7] px-2 py-1 font-mono outline-none"
                      />
                    </div>
                    {q.type === 'xingce' && (
                      <span className="font-semibold">
                        答案：
                        <input
                          type="text"
                          value={q.correct || ''}
                          onChange={(e) =>
                            setCalQuestions((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, correct: e.target.value.toUpperCase() } : item))
                            )
                          }
                          placeholder="A-D"
                          className="w-12 text-center rounded bg-[#F6F7F8] border border-[#E3E5E7] py-0.5 font-bold text-[#FB7299] outline-none"
                        />
                      </span>
                    )}
                  </div>

                  <textarea
                    rows={2}
                    value={q.stem}
                    onChange={(e) =>
                      setCalQuestions((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, stem: e.target.value } : item))
                      )
                    }
                    className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] p-2.5 outline-none focus:border-[#00AEEC]"
                  />
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Tab 5: 解析任务队列 */}
      {tab === 'tasks' && (
        <div className="rounded-2xl bg-white border border-[#E3E5E7] p-5 space-y-3 shadow-xs">
          {tasks.slice(0, 40).map((t) => (
            <div key={t.id} className="p-3.5 rounded-xl bg-[#F6F7F8] border border-[#E3E5E7] space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className="px-2 py-0.5 rounded text-white font-semibold"
                    style={{ backgroundColor: CLOUD_PROVIDER_META[t.provider].color }}
                  >
                    {CLOUD_PROVIDER_META[t.provider].label}
                  </span>
                  <span className="font-bold text-sm text-[#18191C]">{t.courseTitle}</span>
                </div>
                <span className={t.progress === 100 ? 'text-emerald-600 font-semibold' : 'text-[#00AEEC] font-semibold'}>
                  {t.status} ({t.progress}%)
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-white overflow-hidden">
                <div
                  className={`h-full rounded-full ${t.progress === 100 ? 'bg-emerald-500' : 'bg-[#FB7299]'}`}
                  style={{ width: `${t.progress}%` }}
                />
              </div>
              <div className="text-[#61666D]">{t.detail}</div>
            </div>
          ))}
        </div>
      )}

      {/* Tab 7: 学员纠错反馈管理 */}
      {tab === 'feedback' && (
        <div className="rounded-2xl bg-white border border-[#E3E5E7] p-5 space-y-4 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-[#18191C]">学员纠错反馈列表</h2>
              <p className="text-[#61666D] mt-0.5">
                待处理 <strong className="text-[#FB7299]">{feedbackPendingCount}</strong> 条 · 累计 {feedbacks.length} 条；可直接定位播放页或一键重识别上传该集云端题库。
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              {(
                [
                  ['pending', `待处理 (${feedbackPendingCount})`],
                  ['resolved', `已处理 (${feedbacks.length - feedbackPendingCount})`],
                  ['all', `全部 (${feedbacks.length})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  onClick={() => setFeedbackFilter(key)}
                  className={`px-3 py-1 rounded-lg font-semibold ${
                    feedbackFilter === key ? 'bg-[#FB7299] text-white' : 'bg-[#F1F2F3] text-[#61666D]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {(() => {
            const visible =
              feedbackFilter === 'all' ? feedbacks : feedbacks.filter((f) => f.status === feedbackFilter);
            if (visible.length === 0) {
              return <div className="py-10 text-center text-[#9499A0]">当前筛选下暂无纠错反馈。</div>;
            }
            return (
              <div className="space-y-2.5">
                {visible.map((fb) => (
                  <div
                    key={fb.id}
                    className={`p-3.5 rounded-xl border space-y-2 ${
                      fb.status === 'pending' ? 'bg-[#FFF9FB] border-[#FB7299]/30' : 'bg-[#F6F7F8] border-[#E3E5E7]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span
                          className={`px-2 py-0.5 rounded font-semibold ${
                            fb.status === 'pending'
                              ? 'bg-[#FB7299] text-white'
                              : 'bg-emerald-100 text-emerald-700'
                          }`}
                        >
                          {fb.status === 'pending' ? '待处理' : '已处理'}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-[#00AEEC]/15 text-[#00AEEC] font-semibold">
                          {fb.categoryLabel}
                        </span>
                        <span className="font-bold text-[#18191C] truncate">{fb.courseTitle}</span>
                        <span className="text-[#61666D] truncate">· {fb.episodeTitle}</span>
                        {fb.questionId && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold">
                            第 {fb.questionId} 题
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-[#9499A0] shrink-0">
                        {fb.reporter ? `${fb.reporter} · ` : ''}
                        {new Date(fb.createdAt).toLocaleString('zh-CN')}
                      </span>
                    </div>

                    <div className="text-[#18191C] leading-relaxed bg-white rounded-lg border border-[#E3E5E7] p-2.5">
                      {fb.detail}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        onClick={() =>
                          navigate(
                            `/watch/${encodeURIComponent(fb.courseId)}?ep=${encodeURIComponent(fb.episodeId)}${
                              fb.videoTimeSec ? `&t=${fb.videoTimeSec}` : ''
                            }`
                          )
                        }
                        className="px-2.5 py-1 rounded-lg bg-white border border-[#E3E5E7] hover:border-[#00AEEC] text-[#00AEEC] font-medium"
                      >
                        去播放页定位
                      </button>
                      <button
                        disabled={recalFbId === fb.id}
                        onClick={async () => {
                          setRecalFbId(fb.id);
                          try {
                            const r = await api.autoCalibrateEpisode(fb.courseId, fb.episodeId, { force: true });
                            showToast(`已重新识别 ${r.parsedCount} 道题并更新云端题库 (${r.uploadStorage})`);
                          } catch (e) {
                            showToast((e as Error).message);
                          } finally {
                            setRecalFbId(null);
                          }
                        }}
                        className="px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 hover:bg-emerald-600 hover:text-white font-semibold disabled:opacity-50"
                      >
                        {recalFbId === fb.id ? '重识别中...' : '重识别上传本集'}
                      </button>
                      <button
                        onClick={async () => {
                          try {
                            const nextStatus = fb.status === 'pending' ? 'resolved' : 'pending';
                            await api.updateAdminFeedback(fb.id, { status: nextStatus });
                            showToast(nextStatus === 'resolved' ? '已标记为已处理' : '已重新打开为待处理');
                            await loadAll();
                          } catch (e) {
                            showToast((e as Error).message);
                          }
                        }}
                        className="px-2.5 py-1 rounded-lg bg-white border border-[#E3E5E7] hover:border-emerald-500 text-[#18191C] font-medium"
                      >
                        {fb.status === 'pending' ? '标记已处理' : '标回待处理'}
                      </button>
                      <button
                        onClick={async () => {
                          try {
                            await api.deleteAdminFeedback(fb.id);
                            showToast('已删除该条反馈');
                            await loadAll();
                          } catch (e) {
                            showToast((e as Error).message);
                          }
                        }}
                        className="px-2.5 py-1 rounded-lg bg-white border border-[#E3E5E7] hover:border-rose-500 text-rose-500 font-medium ml-auto"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            );
          })()}
        </div>
      )}
    </main>
  );
};
