import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BookOpen,
  Building2,
  ChevronLeft,
  ChevronRight,
  CloudDownload,
  Copy,
  FileText,
  FolderOpen,
  Play,
  RotateCcw,
  Search,
  Video,
} from 'lucide-react';
import { api } from '../services/api';
import { useApp } from '../context/AppContext';
import { CLOUD_PROVIDER_META, type HandoutLibraryItem, type HandoutLibraryResponse } from '../types';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '云端原件';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

interface Props {
  initialKeyword?: string;
  initialCourseId?: string;
}

export const HandoutsZonePanel: React.FC<Props> = ({ initialKeyword = '', initialCourseId = 'all' }) => {
  const navigate = useNavigate();
  const { showToast } = useApp();

  const [institution, setInstitution] = useState('all');
  const [examCategory, setExamCategory] = useState('all');
  const [subject, setSubject] = useState('all');
  const [courseId, setCourseId] = useState(initialCourseId);
  const [keyword, setKeyword] = useState(initialKeyword);
  const [debouncedKw, setDebouncedKw] = useState(initialKeyword);
  const [page, setPage] = useState(1);
  const [showAllInsts, setShowAllInsts] = useState(false);

  const [data, setData] = useState<HandoutLibraryResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setKeyword(initialKeyword);
    setDebouncedKw(initialKeyword);
    setPage(1);
  }, [initialKeyword]);

  useEffect(() => {
    setCourseId(initialCourseId);
    setPage(1);
  }, [initialCourseId]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedKw(keyword);
      setPage(1);
    }, 220);
    return () => window.clearTimeout(t);
  }, [keyword]);

  const load = useCallback(async (signal: AbortSignal) => {
    setLoading(true);
    try {
      const res = await api.listHandoutLibrary({
        institution,
        examCategory,
        subject,
        courseId,
        q: debouncedKw.trim() || undefined,
        page,
        pageSize: 36,
      }, signal);
      if (!signal.aborted) setData(res);
    } catch (e) {
      if (!signal.aborted) showToast((e as Error).message);
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [institution, examCategory, subject, courseId, debouncedKw, page, showToast]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const handleTransfer = (item: HandoutLibraryItem) => {
    if (item.extractCode && navigator.clipboard) {
      navigator.clipboard.writeText(item.extractCode).catch(() => {});
    }
    void api.trackEvent({
      type: 'handout_transfer',
      courseId: item.courseId || item.id,
      provider: item.provider,
    });
    const url = item.transferUrl || item.shareUrl;
    if (url && (url.startsWith('http') || url.startsWith('/'))) {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
    const meta = CLOUD_PROVIDER_META[item.provider];
    showToast(
      item.extractCode
        ? `已打开${meta.label}转存讲义（提取码 ${item.extractCode} 已复制）`
        : `已打开${meta.label}转存讲义`,
    );
  };

  const resetAll = () => {
    setInstitution('all');
    setExamCategory('all');
    setSubject('all');
    setCourseId('all');
    setKeyword('');
    setDebouncedKw('');
    setPage(1);
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const insts = data?.facets.institutions ?? [];
  const visibleInsts = showAllInsts ? insts : insts.slice(0, 16);

  return (
    <div className="space-y-4">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-[#F0FAFF] via-white to-[#FFF0F5] border border-[#E3E5E7] rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 rounded-md bg-[#00AEEC] text-white text-[11px] font-bold">全站讲义库</span>
            <h2 className="text-base sm:text-lg font-bold text-[#18191C]">讲义区（按机构 / 名师 · 视频课程分类）</h2>
          </div>
          <p className="text-xs text-[#61666D] mt-1">
            汇总全站全部课程配套讲义与资料手册，按机构与对应视频课程归类，找不到视频讲义时可在此一键搜索、转存或直达对应视频。
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0 text-xs">
          <div className="px-3 py-1.5 rounded-xl bg-white border border-[#E3E5E7] text-[#18191C] font-semibold">
            当前匹配 <span className="text-[#00AEEC]">{data?.total ?? 0}</span> 份讲义
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white border border-[#E3E5E7] rounded-2xl p-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex-1 min-w-[220px] flex items-center gap-2 px-3 py-2 rounded-xl bg-[#F6F7F8] border border-transparent focus-within:border-[#00AEEC] focus-within:bg-white transition-colors">
            <Search className="w-4 h-4 text-[#9499A0] shrink-0" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜索讲义文件名、机构名师、视频课程名称或目录路径..."
              className="w-full bg-transparent outline-none text-[#18191C] placeholder-[#9499A0]"
            />
          </div>
          {(institution !== 'all' || examCategory !== 'all' || subject !== 'all' || courseId !== 'all' || keyword) && (
            <button
              onClick={resetAll}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-[#E3E5E7] text-[#61666D] hover:text-[#FB7299] hover:border-[#FB7299]/40 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>重置筛选</span>
            </button>
          )}
        </div>

        {/* Row 1: Institution / Teacher */}
        <div className="flex items-start gap-2.5">
          <span className="text-[#9499A0] font-semibold shrink-0 pt-1 w-20 inline-flex items-center gap-1">
            <Building2 className="w-3 h-3" /> 机构名师
          </span>
          <div className="flex flex-wrap gap-1.5 flex-1">
            <button
              onClick={() => { setInstitution('all'); setCourseId('all'); setPage(1); }}
              className={`px-3 py-1 rounded-lg font-medium transition-colors ${
                institution === 'all' ? 'bg-[#FB7299] text-white' : 'bg-[#F6F7F8] text-[#61666D] hover:text-[#FB7299]'
              }`}
            >
              全部机构
            </button>
            {visibleInsts.map((f) => (
              <button
                key={f.label}
                onClick={() => { setInstitution(f.label); setCourseId('all'); setPage(1); }}
                className={`px-3 py-1 rounded-lg font-medium transition-colors ${
                  institution === f.label ? 'bg-[#FB7299] text-white' : 'bg-[#F6F7F8] text-[#61666D] hover:text-[#FB7299]'
                }`}
              >
                {f.label} <span className="opacity-70 ml-0.5">{f.count}</span>
              </button>
            ))}
            {insts.length > 16 && (
              <button
                onClick={() => setShowAllInsts((v) => !v)}
                className="px-2.5 py-1 rounded-lg text-[#00AEEC] hover:bg-[#00AEEC]/10 font-medium"
              >
                {showAllInsts ? '收起机构 ▲' : `展开全部 ${insts.length} 个机构 ▼`}
              </button>
            )}
          </div>
        </div>

        {/* Row 2: Exam Category & Subject */}
        <div className="flex items-start gap-2.5 border-t border-[#F1F2F3] pt-2.5">
          <span className="text-[#9499A0] font-semibold shrink-0 pt-1 w-20 inline-flex items-center gap-1">
            <BookOpen className="w-3 h-3" /> 视频分类
          </span>
          <div className="flex flex-wrap items-center gap-1.5 flex-1">
            <button
              onClick={() => { setExamCategory('all'); setCourseId('all'); setPage(1); }}
              className={`px-2.5 py-1 rounded-lg font-medium transition-colors ${
                examCategory === 'all' ? 'bg-[#00AEEC] text-white' : 'bg-[#F6F7F8] text-[#61666D] hover:text-[#00AEEC]'
              }`}
            >
              全部考试
            </button>
            {(data?.facets.examCategories ?? []).map((f) => (
              <button
                key={f.label}
                onClick={() => { setExamCategory(f.label); setCourseId('all'); setPage(1); }}
                className={`px-2.5 py-1 rounded-lg font-medium transition-colors ${
                  examCategory === f.label ? 'bg-[#00AEEC] text-white' : 'bg-[#F6F7F8] text-[#61666D] hover:text-[#00AEEC]'
                }`}
              >
                {f.label} <span className="opacity-70 ml-0.5">{f.count}</span>
              </button>
            ))}
            <span className="text-[#E3E5E7] mx-1">|</span>
            <button
              onClick={() => { setSubject('all'); setCourseId('all'); setPage(1); }}
              className={`px-2.5 py-1 rounded-lg font-medium transition-colors ${
                subject === 'all' ? 'bg-[#18191C] text-white' : 'bg-[#F6F7F8] text-[#61666D] hover:text-[#18191C]'
              }`}
            >
              全部科目
            </button>
            {(data?.facets.subjects ?? []).map((f) => (
              <button
                key={f.label}
                onClick={() => { setSubject(f.label); setCourseId('all'); setPage(1); }}
                className={`px-2.5 py-1 rounded-lg font-medium transition-colors ${
                  subject === f.label ? 'bg-[#18191C] text-white' : 'bg-[#F6F7F8] text-[#61666D] hover:text-[#18191C]'
                }`}
              >
                {f.label} <span className="opacity-70 ml-0.5">{f.count}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Row 3: Video Courses selector */}
        {(data?.facets.courses?.length ?? 0) > 0 && (
          <div className="flex items-start gap-2.5 border-t border-[#F1F2F3] pt-2.5">
            <span className="text-[#9499A0] font-semibold shrink-0 pt-1 w-20 inline-flex items-center gap-1">
              <Video className="w-3 h-3" /> 对应视频
            </span>
            <div className="flex flex-wrap gap-1.5 flex-1 max-h-24 overflow-y-auto pr-1">
              <button
                onClick={() => { setCourseId('all'); setPage(1); }}
                className={`px-2.5 py-1 rounded-lg font-medium transition-colors ${
                  courseId === 'all' ? 'bg-indigo-600 text-white' : 'bg-[#F6F7F8] text-[#61666D] hover:text-indigo-600'
                }`}
              >
                全部课程讲义
              </button>
              {(data?.facets.courses ?? []).map((c) => (
                <button
                  key={c.id}
                  onClick={() => { setCourseId(c.id); setPage(1); }}
                  className={`px-2.5 py-1 rounded-lg font-medium transition-colors max-w-[260px] truncate ${
                    courseId === c.id ? 'bg-indigo-600 text-white' : 'bg-[#F6F7F8] text-[#61666D] hover:text-indigo-600'
                  }`}
                  title={c.title}
                >
                  {c.title} <span className="opacity-75">({c.count})</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Results List */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-28 rounded-2xl bg-white border border-[#E3E5E7] animate-pulse" />
          ))}
        </div>
      ) : !data || data.items.length === 0 ? (
        <div className="bg-white border border-[#E3E5E7] rounded-2xl p-10 text-center text-sm text-[#9499A0]">
          当前筛选条件下暂无讲义，试试切换机构、视频分类或清空关键词。
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {data.items.map((item) => {
            const pMeta = CLOUD_PROVIDER_META[item.provider];
            const isPdf = item.ext === 'pdf';
            return (
              <div
                key={item.id}
                className="bg-white border border-[#E3E5E7] hover:border-[#00AEEC]/60 rounded-2xl p-3.5 flex flex-col justify-between gap-2.5 transition-all shadow-2xs hover:shadow-sm"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div
                    className={`w-10 h-10 rounded-xl shrink-0 flex flex-col items-center justify-center font-bold text-[10px] ${
                      isPdf ? 'bg-rose-50 text-rose-600 border border-rose-100' : 'bg-sky-50 text-sky-600 border border-sky-100'
                    }`}
                  >
                    <FileText className="w-4 h-4 mb-0.5" />
                    <span>{item.ext.toUpperCase()}</span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-semibold text-[#18191C] leading-snug line-clamp-2" title={item.name}>
                      {item.name}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-[11px]">
                      <span className="px-1.5 py-0.5 rounded bg-[#FB7299]/10 text-[#FB7299] font-semibold">{item.institution}</span>
                      <span className="px-1.5 py-0.5 rounded bg-[#00AEEC]/10 text-[#00AEEC] font-medium">{item.examCategory}</span>
                      <span className="px-1.5 py-0.5 rounded bg-[#F1F2F3] text-[#61666D]">{item.subjectLabel}</span>
                      <span className="text-[#9499A0]">{formatBytes(item.size)}</span>
                      <span className="text-[#9499A0]">· {pMeta.label}</span>
                    </div>
                    <div className="mt-1.5 text-[11px] text-[#61666D] truncate flex items-center gap-1" title={`${item.courseTitle} / ${item.relativeFolder}`}>
                      <FolderOpen className="w-3 h-3 text-[#9499A0] shrink-0" />
                      <span className="truncate">
                        所属课程：<strong className="text-[#18191C] font-medium">{item.courseTitle}</strong>
                        {item.relativeFolder ? ` / ${item.relativeFolder}` : ''}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#F1F2F3] text-xs">
                  {item.extractCode ? (
                    <button
                      onClick={() => {
                        navigator.clipboard?.writeText(item.extractCode!).catch(() => {});
                        showToast(`已复制提取码：${item.extractCode}`);
                      }}
                      className="inline-flex items-center gap-1 text-[11px] text-[#61666D] hover:text-[#FB7299]"
                    >
                      <span>提取码: {item.extractCode}</span>
                      <Copy className="w-3 h-3" />
                    </button>
                  ) : (
                    <span className="text-[11px] text-[#9499A0]">免提取码直达</span>
                  )}

                  <div className="flex items-center gap-2">
                    {item.courseId && (
                      <button
                        onClick={() => navigate(`/watch/${item.courseId}`)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#F1F2F3] hover:bg-[#00AEEC]/15 text-[#18191C] hover:text-[#00AEEC] font-medium transition-colors"
                      >
                        <Play className="w-3 h-3" />
                        <span>看对应视频</span>
                      </button>
                    )}
                    <button
                      onClick={() => handleTransfer(item)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#FB7299] hover:opacity-90 text-white font-semibold transition-opacity"
                    >
                      <CloudDownload className="w-3.5 h-3.5" />
                      <span>转存讲义</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      {data && totalPages > 1 && (
        <div className="flex items-center justify-center gap-3 pt-2 text-xs">
          <button
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-[#E3E5E7] disabled:opacity-40 hover:border-[#00AEEC] text-[#18191C]"
          >
            <ChevronLeft className="w-3.5 h-3.5" /> 上一页
          </button>
          <span className="text-[#61666D]">
            第 <strong className="text-[#18191C]">{page}</strong> / {totalPages} 页（共 {data.total} 份讲义）
          </span>
          <button
            disabled={page >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-[#E3E5E7] disabled:opacity-40 hover:border-[#00AEEC] text-[#18191C]"
          >
            下一页 <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
};
