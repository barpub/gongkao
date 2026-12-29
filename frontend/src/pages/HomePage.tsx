import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Cloud, Play, RefreshCw } from 'lucide-react';
import { api, formatTime } from '../services/api';
import { useApp } from '../context/AppContext';
import { HandoutTransferModal } from '../components/HandoutTransferModal';
import { PapersZonePanel } from '../components/PapersZonePanel';
import { HandoutsZonePanel } from '../components/HandoutsZonePanel';
import { CLOUD_PROVIDER_META, type CloudProvider, type CourseCard, type WatchHistoryItem } from '../types';

const EXAM_CATEGORIES = [
  { id: 'all', label: '全部考试' },
  { id: '国考', label: '国考' },
  { id: '省考', label: '省考' },
  { id: '事业编', label: '事业编考试' },
  { id: '选调生', label: '选调生' },
  { id: '三支一扶', label: '三支一扶' },
  { id: '军队文职', label: '军队文职' },
  { id: '真题区', label: '真题区' },
  { id: '讲义区', label: '讲义区' },
];

const EXAM_SUB_CONFIG: Record<string, { subjects: string[]; modules: string[] }> = {
  all: {
    subjects: ['全部科目', '行测', '申论', '职测', '综应', '公基'],
    modules: ['全部模块', '资料分析', '言语理解', '判断推理', '数量关系', '常识判断', '归纳概括', '综合分析', '应用文写作', '策略制定', '公共基础'],
  },
  国考: {
    subjects: ['全部科目', '行测', '申论'],
    modules: ['全部模块', '资料分析', '言语理解', '判断推理', '数量关系', '常识判断', '归纳概括', '应用文写作'],
  },
  省考: {
    subjects: ['全部科目', '行测', '申论'],
    modules: ['全部模块', '判断推理', '数量关系', '综合分析', '言语理解', '资料分析'],
  },
  事业编: {
    subjects: ['全部科目', '职测', '综应', '公基'],
    modules: ['全部模块', '策略制定', '公共基础', '综合应用A类', '综合应用C类'],
  },
  选调生: {
    subjects: ['全部科目', '行测', '申论'],
    modules: ['全部模块', '申论大作文', '言语理解', '资料分析'],
  },
  三支一扶: {
    subjects: ['全部科目', '公基', '综应'],
    modules: ['全部模块', '公共基础', '基层实务'],
  },
  军队文职: {
    subjects: ['全部科目', '公基', '职测'],
    modules: ['全部模块', '公共基础', '岗位能力'],
  },
};

const YEAR_FILTERS = [
  { id: 'all', label: '全部年份' },
  { id: '2027', label: '2027考季' },
  { id: '2026', label: '2026考季' },
];

const PAGE_SIZE = 24;
type CourseLoad = 'initial' | 'refresh' | 'more' | 'all';

export const HomePage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, configuredProviders, shareProviders, subscribeShareUpdates, subscribeSseReconnect, showToast } = useApp();
  const requestRef = useRef<AbortController | null>(null);

  const initialTab = searchParams.get('tab');
  const [activeExam, setActiveExam] = useState(
    initialTab && EXAM_CATEGORIES.some((c) => c.id === initialTab) ? initialTab : 'all'
  );
  const [activeSubject, setActiveSubject] = useState('全部科目');
  const [activeModule, setActiveModule] = useState('全部模块');
  const [activeCollection, setActiveCollection] = useState('all');
  const [activeYear, setActiveYear] = useState('all');
  const [onlySeries, setOnlySeries] = useState(false);
  const [sortBy, setSortBy] = useState('hot');
  const [keyword, setKeyword] = useState(searchParams.get('q') || '');

  const [visibleCourses, setVisibleCourses] = useState<CourseCard[]>([]);
  const [total, setTotal] = useState(0);
  const [collections, setCollections] = useState<{ name: string; count: number }[]>([]);
  const pagination = useRef({ order: '', count: 0, expanded: false });
  const [latestHistory, setLatestHistory] = useState<WatchHistoryItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const [transferTarget, setTransferTarget] = useState<{
    courseId: string;
    episodeId: string;
    fileName: string;
    providers?: CloudProvider[];
  } | null>(null);

  useEffect(() => {
    setKeyword(searchParams.get('q') || '');
    const tab = searchParams.get('tab');
    if (tab && EXAM_CATEGORIES.some((c) => c.id === tab)) {
      setActiveExam(tab);
    } else if (!tab && (activeExam === '真题区' || activeExam === '讲义区')) {
      setActiveExam('all');
    }
  }, [searchParams]);

  const isSpecialZone = activeExam === '真题区' || activeExam === '讲义区';

  const loadData = useCallback(async (mode: CourseLoad = 'initial') => {
    requestRef.current?.abort();
    const append = mode === 'more' || mode === 'all';
    setLoadingMore(append);
    if (isSpecialZone) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    requestRef.current = controller;
    if (mode === 'initial') {
      setLoading(true);
      pagination.current = { order: '', count: 0, expanded: false };
    }
    const { order, count, expanded } = pagination.current;
    const showAll = mode === 'all' || (mode === 'refresh' && expanded);
    const limit = mode === 'refresh' ? Math.max(PAGE_SIZE, count) : PAGE_SIZE;
    try {
      const result = await api.listCourseCards({
        exam: activeExam,
        subject: activeSubject,
        module: activeModule,
        q: keyword.trim() || undefined,
        seriesOnly: onlySeries,
        sort: sortBy,
        collection: activeCollection,
        year: activeYear,
        offset: append ? count : 0,
        order,
        limit: showAll ? 'all' : limit,
      }, controller.signal);
      if (controller.signal.aborted) return;
      pagination.current = { order: result.order, count: result.start + result.items.length, expanded: showAll };
      setVisibleCourses(previous => result.start ? previous.concat(result.items) : result.items);
      setTotal(result.total);
      setCollections(result.collections);
    } catch (e) {
      if (!controller.signal.aborted && mode !== 'refresh') showToast((e as Error).message);
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [activeExam, activeSubject, activeModule, activeCollection, activeYear, keyword, onlySeries, sortBy, isSpecialZone, showToast]);

  useEffect(() => {
    void loadData();
    const offShare = subscribeShareUpdates(() => void loadData('refresh'));
    const offReconnect = subscribeSseReconnect(() => void loadData('refresh'));
    return () => {
      requestRef.current?.abort();
      offShare();
      offReconnect();
    };
  }, [subscribeShareUpdates, subscribeSseReconnect, loadData]);

  useEffect(() => {
    if (isSpecialZone) return;
    let current = true;
    const refresh = () => {
      if (document.hidden) return;
      void api.listHistory(1).then(({ items }) => {
        if (current) setLatestHistory(items[0] ?? null);
      }).catch(() => {});
    };
    setLatestHistory(null);
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      current = false;
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [isSpecialZone, user?.id]);

  const subCfg = EXAM_SUB_CONFIG[activeExam] || EXAM_SUB_CONFIG.all;

  const handleSelectExam = (id: string) => {
    setActiveExam(id);
    setActiveSubject('全部科目');
    setActiveModule('全部模块');
    const next = new URLSearchParams(searchParams);
    if (id === '真题区' || id === '讲义区') {
      next.set('tab', id);
      if (id !== '讲义区') next.delete('courseId');
    } else {
      next.delete('tab');
      next.delete('courseId');
    }
    setSearchParams(next, { replace: true });
  };

  const handleTransferSelect = async (provider: CloudProvider) => {
    if (!transferTarget) return;
    try {
      const res = await api.transferHandout(transferTarget.courseId, transferTarget.episodeId, provider);
      setTransferTarget(null);
      showToast(res.message);
      if (res.transferUrl && res.transferUrl.startsWith('http')) {
        window.open(res.transferUrl, '_blank', 'noopener,noreferrer');
      }
    } catch (e) {
      showToast((e as Error).message);
    }
  };

  const collectionFilters = useMemo(() => {
    const has360 = collections.some(item => item.name === '360全程');
    const dynamic = collections
      .filter(item => item.name !== '360全程')
      .map(({ name, count }) => ({ id: name, label: `${name} (${count})` }));
    return [
      { id: 'all', label: '全部来源' },
      ...(has360 ? [{ id: '360全程', label: '2027全程360' }] : []),
      ...dynamic,
    ];
  }, [collections]);

  const heroCourse = visibleCourses[0];

  const activeDrivesText = (shareProviders.length ? shareProviders : configuredProviders)
    .map((p) => CLOUD_PROVIDER_META[p].short)
    .join(' / ');

  return (
    <main className="max-w-[1460px] mx-auto px-3 sm:px-6 py-4 space-y-5">
      {/* 1. 一级考试大类分区 + 二级科目/模块自适应筛选 */}
      <section className="rounded-2xl bg-white border border-[#E3E5E7] p-3.5 sm:p-4 space-y-3 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
            {EXAM_CATEGORIES.map((e) => {
              const isZoneTab = e.id === '真题区' || e.id === '讲义区';
              const isActive = activeExam === e.id;
              return (
                <button
                  key={e.id}
                  onClick={() => handleSelectExam(e.id)}
                  className={`px-3.5 py-1.5 rounded-lg transition-colors ${
                    isActive
                      ? e.id === '讲义区'
                        ? 'bg-[#00AEEC] text-white shadow-xs'
                        : 'bg-[#FB7299] text-white shadow-xs'
                      : isZoneTab
                      ? 'bg-[#FFF0F5] text-[#FB7299] border border-[#FB7299]/25 hover:bg-[#FB7299]/15'
                      : 'bg-[#F1F2F3] text-[#61666D] hover:text-[#18191C]'
                  }`}
                >
                  {e.label}
                </button>
              );
            })}
          </div>

          {!isSpecialZone && (
            <div className="flex items-center gap-2.5 text-xs">
              <label className="inline-flex items-center gap-1.5 cursor-pointer select-none text-[#61666D]">
                <input
                  type="checkbox"
                  checked={onlySeries}
                  onChange={(e) => setOnlySeries(e.target.checked)}
                  className="accent-[#FB7299]"
                />
                <span>仅看系列合集</span>
              </label>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
                className="bg-[#F1F2F3] border border-[#E3E5E7] rounded-lg px-2.5 py-1 text-xs text-[#18191C] outline-none cursor-pointer"
              >
                <option value="hot">按热度推荐</option>
                <option value="latest">按最新更新</option>
                <option value="questions">按真题数量</option>
              </select>
            </div>
          )}
        </div>

        {!isSpecialZone && (
          <>
            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#E3E5E7]/70 text-xs">
          <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
            {subCfg.subjects.map((s) => (
              <button
                key={s}
                onClick={() => setActiveSubject(s)}
                className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                  activeSubject === s ? 'bg-[#00AEEC] text-white' : 'bg-[#F1F2F3] text-[#61666D] hover:text-[#18191C]'
                }`}
              >
                {s}
              </button>
            ))}
          </div>
          <span className="text-[#E3E5E7] hidden sm:inline">|</span>
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 whitespace-nowrap flex-1 min-w-0">
            {subCfg.modules.map((m) => (
              <button
                key={m}
                onClick={() => setActiveModule(m)}
                className={`px-2.5 py-1 rounded-full border transition-colors ${
                  activeModule === m
                    ? 'bg-[#00AEEC]/15 border-[#00AEEC] text-[#00AEEC] font-semibold'
                    : 'bg-[#F6F7F8] border-[#E3E5E7] text-[#61666D] hover:text-[#18191C]'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        {/* 机构 / 网盘合集 + 考季年份快捷筛选 */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#E3E5E7]/70 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[#9499A0] mr-0.5">合集来源：</span>
            {collectionFilters.map((col) => (
              <button
                key={col.id}
                onClick={() => setActiveCollection(col.id)}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                  activeCollection === col.id
                    ? 'bg-[#18191C] text-white'
                    : 'bg-[#F6F7F8] text-[#61666D] hover:text-[#18191C]'
                }`}
              >
                {col.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            {YEAR_FILTERS.map((yr) => (
              <button
                key={yr.id}
                onClick={() => setActiveYear(yr.id)}
                className={`px-2.5 py-1 rounded-full border transition-colors ${
                  activeYear === yr.id
                    ? 'bg-[#FB7299]/15 border-[#FB7299] text-[#FB7299] font-semibold'
                    : 'bg-[#F6F7F8] border-[#E3E5E7] text-[#61666D] hover:text-[#18191C]'
                }`}
              >
                {yr.label}
              </button>
            ))}
            </div>
          </div>
          </>
        )}
      </section>

      {activeExam === '真题区' ? (
        <PapersZonePanel initialKeyword={keyword} />
      ) : activeExam === '讲义区' ? (
        <HandoutsZonePanel initialKeyword={keyword} initialCourseId={searchParams.get('courseId') || 'all'} />
      ) : (
      <>
      {/* 2. 首屏主推 + 续播卡与考试专区快捷卡 */}
      <section className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] gap-4">
        {/* 主推大卡 */}
        <div className="relative rounded-2xl overflow-hidden border border-[#E3E5E7] bg-[#141822] text-white min-h-[250px] flex flex-col justify-between p-5 sm:p-6 shadow-xs">
          {heroCourse && (
            <img
              src={`/api/courses/${heroCourse.id}/cover?size=card&v=${encodeURIComponent(heroCourse.updatedAt)}`}
              fetchPriority="high"
              decoding="async"
              alt=""
              className="absolute inset-0 w-full h-full object-cover opacity-30 pointer-events-none"
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-br from-[#141822]/90 via-[#141822]/80 to-[#00AEEC]/25 pointer-events-none" />
          <div className="relative z-10 flex items-center justify-between gap-2 text-xs">
            <span className="px-2.5 py-1 rounded-full bg-[#FB7299] text-white font-semibold">
              网盘分享直链 · 零本地占用
            </span>
            <span className="px-2.5 py-1 rounded-full bg-white/10 text-slate-200 font-mono">
              {(shareProviders.length ? shareProviders : configuredProviders)
                .map((p) => CLOUD_PROVIDER_META[p].short)
                .join(' / ')}{' '}
              分享实时同步
            </span>
          </div>

          <div className="relative z-10 my-auto py-3 space-y-2 max-w-xl">
            <h1 className="text-xl sm:text-2xl font-bold leading-snug">
              {heroCourse ? heroCourse.title : '2026国考 · 省考 · 事业编高频母题智学播放器'}
            </h1>
            <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
              直接解析分享链接中的视频流，不下载、不占本地磁盘；分享目录更新时网站视频与选集实时同步变化，右侧自动联动行测选项与申论独立分页材料。
            </p>
          </div>

          <div className="relative z-10 flex flex-wrap items-center gap-2.5">
            <button
              onClick={() => navigate(`/watch/${heroCourse?.id || 'c1'}`)}
              className="px-4 py-2 rounded-xl bg-[#FB7299] hover:bg-[#ff5e8c] text-white text-xs sm:text-sm font-bold shadow-lg inline-flex items-center gap-1.5 transition-colors"
            >
              <Play className="w-4 h-4 fill-current" />
              立即开始刷课
            </button>
            {heroCourse?.firstEpisode && (
              <button
                onClick={() =>
                  setTransferTarget({
                    courseId: heroCourse.id,
                    episodeId: heroCourse.firstEpisode!.id,
                    fileName: heroCourse.firstEpisode!.handoutFileName,
                    providers: heroCourse.shareSource?.provider ? [heroCourse.shareSource.provider] : configuredProviders,
                  })
                }
                className="px-3.5 py-2 rounded-xl bg-white/12 hover:bg-white/20 text-white text-xs font-semibold border border-white/15 transition-colors"
              >
                一键转存配套讲义 ▾
              </button>
            )}
          </div>
        </div>

        {/* 右侧：续播卡 + 国考 / 省考 / 事业编快捷入口 */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          {/* 续播卡 */}
          <div
            onClick={() =>
              latestHistory
                ? navigate(`/watch/${latestHistory.courseId}?ep=${latestHistory.episodeId}&t=${latestHistory.currentSec}`)
                : navigate('/watch/c2')
            }
            className="rounded-2xl bg-white border border-[#FB7299]/50 hover:border-[#FB7299] p-4 flex flex-col justify-between gap-3 cursor-pointer shadow-xs transition-all"
          >
            <div className="flex items-center justify-between text-xs">
              <span className="px-2 py-0.5 rounded-full bg-[#FB7299]/15 text-[#FB7299] font-semibold">继续上次学习</span>
              {latestHistory && (
                <span className="font-mono text-[#61666D]">
                  {formatTime(latestHistory.currentSec)} / {formatTime(latestHistory.durationSec)}
                </span>
              )}
            </div>
            <div className="space-y-1">
              <div className="font-bold text-sm text-[#18191C] line-clamp-2">
                {latestHistory ? `【${latestHistory.episodeCode}】${latestHistory.episodeTitle}` : '还没有观看记录，点击开启第一节课'}
              </div>
              <div className="text-xs text-[#61666D]">
                {latestHistory ? `上次看到：${latestHistory.lastQuestionLabel}` : '支持断点自动保存'}
              </div>
            </div>
            <div className="space-y-1.5">
              <div className="h-1.5 w-full rounded-full bg-[#F1F2F3] overflow-hidden">
                <div
                  className="h-full bg-[#FB7299] rounded-full"
                  style={{
                    width: latestHistory
                      ? `${Math.min(100, Math.round((latestHistory.currentSec / Math.max(1, latestHistory.durationSec)) * 100))}%`
                      : '0%',
                  }}
                />
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-emerald-600">{latestHistory?.handoutSaved ? '✓ 讲义已转存' : '开课前可转存讲义'}</span>
                <span className="text-[#FB7299] font-semibold">点击续播 ▶</span>
              </div>
            </div>
          </div>

          <div
            onClick={() => handleSelectExam('国考')}
            className="rounded-2xl bg-white border border-[#E3E5E7] hover:border-[#00AEEC] p-4 flex flex-col justify-between gap-3 cursor-pointer shadow-xs transition-all"
          >
            <div className="flex items-center justify-between text-xs">
              <span className="px-2 py-0.5 rounded-full bg-[#00AEEC]/15 text-[#00AEEC] font-semibold">国考专区</span>
              <span className="text-[#61666D]">副省 / 地市 / 执法</span>
            </div>
            <div className="space-y-1">
              <div className="font-bold text-sm text-[#18191C] line-clamp-2">国家公务员考试行测 + 申论母题精讲</div>
              <div className="text-xs text-[#61666D]">右侧自动联动选项与申论独立分页材料</div>
            </div>
            <div className="flex items-center justify-between text-xs text-[#61666D]">
              <span>{activeDrivesText}直链</span>
              <span className="text-[#00AEEC] font-semibold">进入国考 →</span>
            </div>
          </div>

          <div
            onClick={() => handleSelectExam('省考')}
            className="rounded-2xl bg-white border border-[#E3E5E7] hover:border-[#FB7299] p-4 flex flex-col justify-between gap-3 cursor-pointer shadow-xs transition-all"
          >
            <div className="flex items-center justify-between text-xs">
              <span className="px-2 py-0.5 rounded-full bg-[#FB7299]/15 text-[#FB7299] font-semibold">省考联考</span>
              <span className="text-[#61666D]">多省联考 / 自主命题</span>
            </div>
            <div className="space-y-1">
              <div className="font-bold text-sm text-[#18191C] line-clamp-2">省考高频图推规律 + 数量关系 + 申论综合分析</div>
              <div className="text-xs text-[#61666D]">配套空白真题讲义多网盘一键转存</div>
            </div>
            <div className="flex items-center justify-between text-xs text-[#61666D]">
              <span>{activeDrivesText}直链</span>
              <span className="text-[#FB7299] font-semibold">进入省考 →</span>
            </div>
          </div>

          <div
            onClick={() => handleSelectExam('事业编')}
            className="rounded-2xl bg-white border border-[#E3E5E7] hover:border-emerald-500 p-4 flex flex-col justify-between gap-3 cursor-pointer shadow-xs transition-all"
          >
            <div className="flex items-center justify-between text-xs">
              <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 font-semibold">事业编统考</span>
              <span className="text-[#61666D]">职测 / 综应 / 公基</span>
            </div>
            <div className="space-y-1">
              <div className="font-bold text-sm text-[#18191C] line-clamp-2">全国事业单位 A/B/C 类职测 + 综应 + 公基精讲</div>
              <div className="text-xs text-[#61666D]">策略制定、实验设计、公基法律全覆盖</div>
            </div>
            <div className="flex items-center justify-between text-xs text-[#61666D]">
              <span>{activeDrivesText}直链</span>
              <span className="text-emerald-600 font-semibold">进入事业编 →</span>
            </div>
          </div>
        </div>
      </section>

      {/* 3. 仿 B 站 4 列课程流 */}
      <section className="space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="w-1 h-4 rounded-full bg-[#FB7299]" />
            <h2 className="font-bold text-base text-[#18191C]">
              {EXAM_CATEGORIES.find((e) => e.id === activeExam)?.label || '全部考试'} · 精选网盘精讲课程
            </h2>
            <span className="text-xs text-[#61666D]">共 {total} 门课程</span>
          </div>
          <div className="flex items-center gap-3 text-xs">
            <button onClick={() => loadData()} className="inline-flex items-center gap-1 text-[#61666D] hover:text-[#00AEEC]">
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
            <button
              onClick={() => {
                setActiveExam('all');
                setActiveSubject('全部科目');
                setActiveModule('全部模块');
                setActiveCollection('all');
                setActiveYear('all');
                setOnlySeries(false);
                setKeyword('');
              }}
              className="text-[#00AEEC] hover:underline"
            >
              重置筛选
            </button>
          </div>
        </div>

        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="rounded-xl bg-white border border-[#E3E5E7] h-64 animate-pulse" />
            ))}
          </div>
        ) : visibleCourses.length === 0 ? (
          <div className="rounded-2xl bg-white border border-[#E3E5E7] py-14 text-center text-xs text-[#61666D]">
            当前分类筛选下暂无课程，试试切换其他考试大类或重置筛选。
          </div>
        ) : (
          <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {visibleCourses.map((c) => {
              const firstEp = c.firstEpisode;
              const totalEp = c.episodeCount;
              const totalQ = c.questionCount;
              const providerKey = c.shareSource?.provider || 'quark';
              const providerMeta = CLOUD_PROVIDER_META[providerKey];
              const examBg =
                c.examCategory === '事业编'
                  ? 'bg-emerald-500'
                  : c.examCategory === '国考'
                    ? 'bg-[#FB7299]'
                    : c.examCategory === '省考'
                      ? 'bg-[#00AEEC]'
                      : 'bg-indigo-500';

              return (
                <article
                  key={c.id}
                  className="group rounded-xl bg-white border border-[#E3E5E7] hover:border-[#00AEEC]/70 overflow-hidden shadow-xs transition-all flex flex-col"
                >
                  <div
                    onClick={() => navigate(`/watch/${c.id}`)}
                    className={`relative aspect-video bg-gradient-to-br ${c.coverGradient || 'from-[#1D2B45] to-[#111827]'} text-white p-3 flex flex-col justify-between cursor-pointer overflow-hidden`}
                  >
                    <img
                      src={`/api/courses/${c.id}/cover?size=card&v=${encodeURIComponent(c.updatedAt)}`}
                      width={480}
                      height={270}
                      alt={c.title}
                      loading="lazy"
                      decoding="async"
                      className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/10 to-black/45 pointer-events-none" />

                    <div className="relative z-10 flex items-center justify-between gap-2 text-xs">
                      <span className={`px-2 py-0.5 rounded font-semibold shadow-xs ${examBg}`}>{c.examCategory}</span>
                      <span className="px-2 py-0.5 rounded bg-black/60 backdrop-blur-[2px] text-slate-100 font-medium">
                        {c.subjectLabel} · {c.module}
                      </span>
                    </div>

                    <div className="relative z-10 my-auto text-center opacity-0 group-hover:opacity-100 group-hover:scale-105 transition-all duration-200">
                      <div className="inline-flex items-center justify-center w-11 h-11 rounded-full bg-black/55 border border-white/25 backdrop-blur-xs shadow-lg">
                        <Play className="w-5 h-5 fill-current ml-0.5" />
                      </div>
                    </div>

                    <div className="relative z-10 flex items-center justify-between text-xs">
                      <span className="px-2 py-0.5 rounded bg-black/60 backdrop-blur-[2px] text-slate-100">
                        {c.isSeries ? `系列 ${totalEp} 集` : '单集'} · {totalQ} 题
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-black/65 font-mono">
                        {firstEp && firstEp.durationSec > 0 ? formatTime(firstEp.durationSec) : '云端直链'}
                      </span>
                    </div>
                  </div>

                  <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
                    <h3
                      onClick={() => navigate(`/watch/${c.id}`)}
                      className="font-bold text-sm leading-snug text-[#18191C] group-hover:text-[#00AEEC] line-clamp-2 cursor-pointer transition-colors"
                    >
                      {c.title}
                    </h3>

                    <div className="space-y-2 text-xs">
                      <div className="flex items-center justify-between text-[#61666D]">
                        <span className="inline-flex items-center gap-1.5 min-w-0">
                          <span className="w-5 h-5 rounded-full bg-gradient-to-tr from-[#00AEEC] to-[#FB7299] text-white font-bold flex items-center justify-center shrink-0">
                            师
                          </span>
                          <span className="truncate">{c.teacher}</span>
                          <span
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#F1F2F3] text-[#18191C] shrink-0"
                            title={c.shareSource?.shareUrl}
                          >
                            <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: providerMeta.color }} />
                            {providerMeta.short}直链
                          </span>
                        </span>
                        <span className="shrink-0">{(c.views / 1000).toFixed(1)}k 刷过</span>
                      </div>

                      <div className="pt-2 border-t border-[#E3E5E7]/70 flex items-center justify-between gap-2">
                        {firstEp && (
                          <button
                            onClick={() =>
                              setTransferTarget({
                                courseId: c.id,
                                episodeId: firstEp.id,
                                fileName: firstEp.handoutFileName,
                                providers: c.shareSource?.provider ? [c.shareSource.provider] : configuredProviders,
                              })
                            }
                            className="text-[#FB7299] hover:underline font-medium inline-flex items-center gap-1"
                          >
                            <Cloud className="w-3.5 h-3.5" />
                            转存讲义
                          </button>
                        )}
                        <button
                          onClick={() => navigate(`/watch/${c.id}`)}
                          className="px-2.5 py-1 rounded-md bg-[#F1F2F3] hover:bg-[#00AEEC] hover:text-white font-medium transition-colors"
                        >
                          去刷题 ▶
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
          {visibleCourses.length < total && (
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
              <button
                disabled={loadingMore}
                onClick={() => loadData('more')}
                className="px-5 py-2 rounded-xl bg-white border border-[#E3E5E7] hover:border-[#00AEEC] hover:text-[#00AEEC] text-xs font-semibold text-[#18191C] shadow-xs transition-colors"
              >
                {loadingMore ? '加载中…' : '加载更多课程'}（已显示 {visibleCourses.length} / {total} 门）
              </button>
              <button
                disabled={loadingMore}
                onClick={() => loadData('all')}
                className="px-3.5 py-2 rounded-xl bg-[#F6F7F8] hover:bg-[#E3E5E7] text-xs text-[#61666D] transition-colors"
              >
                全部展开
              </button>
            </div>
          )}
          </>
        )}
      </section>
      </>
      )}

      <HandoutTransferModal
        open={Boolean(transferTarget)}
        fileName={transferTarget?.fileName || ''}
        providers={transferTarget?.providers}
        onClose={() => setTransferTarget(null)}
        onSelectProvider={handleTransferSelect}
      />
    </main>
  );
};
