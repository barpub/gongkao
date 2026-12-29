import React, { useCallback, useEffect, useState } from 'react';
import { CloudDownload, Copy, FileText, MapPin, Calendar, Search, RotateCcw, ChevronLeft, ChevronRight } from 'lucide-react';
import { api } from '../services/api';
import { useApp } from '../context/AppContext';
import { CLOUD_PROVIDER_META, type PaperFileIndexItem, type PaperFilesResponse } from '../types';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '云端原件';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

interface Props {
  initialKeyword?: string;
}

export const PapersZonePanel: React.FC<Props> = ({ initialKeyword = '' }) => {
  const { showToast } = useApp();
  const [examType, setExamType] = useState('all');
  const [region, setRegion] = useState('all');
  const [year, setYear] = useState('all');
  const [keyword, setKeyword] = useState(initialKeyword);
  const [debouncedKw, setDebouncedKw] = useState(initialKeyword);
  const [page, setPage] = useState(1);
  const [showAllRegions, setShowAllRegions] = useState(false);

  const [data, setData] = useState<PaperFilesResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setKeyword(initialKeyword);
    setDebouncedKw(initialKeyword);
    setPage(1);
  }, [initialKeyword]);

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
      const res = await api.listPaperFiles({
        examType,
        region,
        year,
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
  }, [examType, region, year, debouncedKw, page, showToast]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const handleTransfer = (item: PaperFileIndexItem) => {
    if (item.extractCode && navigator.clipboard) {
      navigator.clipboard.writeText(item.extractCode).catch(() => {});
    }
    void api.trackEvent({
      type: 'handout_transfer',
      courseId: item.collectionId,
      provider: item.provider,
    });
    const url = item.transferUrl || item.shareUrl;
    if (url && (url.startsWith('http') || url.startsWith('/'))) {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
    const meta = CLOUD_PROVIDER_META[item.provider];
    showToast(
      item.extractCode
        ? `已打开${meta.label}转存真题卷（提取码 ${item.extractCode} 已复制）`
        : `已打开${meta.label}转存真题卷`,
    );
  };

  const resetAll = () => {
    setExamType('all');
    setRegion('all');
    setYear('all');
    setKeyword('');
    setDebouncedKw('');
    setPage(1);
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const regions = data?.facets.regions ?? [];
  const visibleRegions = showAllRegions ? regions : regions.slice(0, 16);

  return (
    <div className="space-y-4">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-[#FFF0F5] via-white to-[#F0FAFF] border border-[#E3E5E7] rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 rounded-md bg-[#FB7299] text-white text-[11px] font-bold">纯真题卷 PDF</span>
            <h2 className="text-base sm:text-lg font-bold text-[#18191C]">历年真题区（按考试类型 · 地区 · 年份）</h2>
          </div>
          <p className="text-xs text-[#61666D] mt-1">
            仅展示真题试卷与解析文档（不显示视频），按考试类型、地区、年份精准筛选，点击即可跳转网盘一键转存。
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0 text-xs">
          <div className="px-3 py-1.5 rounded-xl bg-white border border-[#E3E5E7] text-[#18191C] font-semibold">
            当前匹配 <span className="text-[#FB7299]">{data?.total ?? 0}</span> 份真题卷
          </div>
        </div>
      </div>

      {/* Multi-dimension Filter Box */}
      <div className="bg-white border border-[#E3E5E7] rounded-2xl p-4 space-y-3 text-xs">
        {/* Search Bar */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex-1 min-w-[220px] flex items-center gap-2 px-3 py-2 rounded-xl bg-[#F6F7F8] border border-transparent focus-within:border-[#00AEEC] focus-within:bg-white transition-colors">
            <Search className="w-4 h-4 text-[#9499A0] shrink-0" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜索真题卷名称，如：2027国考申论、江苏行测A卷、山东联考、行政执法..."
              className="w-full bg-transparent outline-none text-[#18191C] placeholder-[#9499A0]"
            />
          </div>
          {(examType !== 'all' || region !== 'all' || year !== 'all' || keyword) && (
            <button
              onClick={resetAll}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-[#E3E5E7] text-[#61666D] hover:text-[#FB7299] hover:border-[#FB7299]/40 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>重置筛选</span>
            </button>
          )}
        </div>

        {/* Row 1: Exam Type */}
        <div className="flex items-start gap-2.5">
          <span className="text-[#9499A0] font-semibold shrink-0 pt-1 w-16">考试类型</span>
          <div className="flex flex-wrap gap-1.5">
            <button
              onClick={() => { setExamType('all'); setPage(1); }}
              className={`px-3 py-1 rounded-lg font-medium transition-colors ${
                examType === 'all' ? 'bg-[#FB7299] text-white' : 'bg-[#F6F7F8] text-[#61666D] hover:text-[#FB7299]'
              }`}
            >
              全部类型
            </button>
            {(data?.facets.examTypes ?? []).map((f) => (
              <button
                key={f.label}
                onClick={() => { setExamType(f.label); setPage(1); }}
                className={`px-3 py-1 rounded-lg font-medium transition-colors ${
                  examType === f.label ? 'bg-[#FB7299] text-white' : 'bg-[#F6F7F8] text-[#61666D] hover:text-[#FB7299]'
                }`}
              >
                {f.label} <span className="opacity-70 ml-0.5">{f.count}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Row 2: Region */}
        <div className="flex items-start gap-2.5 border-t border-[#F1F2F3] pt-2.5">
          <span className="text-[#9499A0] font-semibold shrink-0 pt-1 w-16 inline-flex items-center gap-1">
            <MapPin className="w-3 h-3" /> 地区
          </span>
          <div className="flex flex-wrap gap-1.5 flex-1">
            <button
              onClick={() => { setRegion('all'); setPage(1); }}
              className={`px-2.5 py-1 rounded-lg font-medium transition-colors ${
                region === 'all' ? 'bg-[#00AEEC] text-white' : 'bg-[#F6F7F8] text-[#61666D] hover:text-[#00AEEC]'
              }`}
            >
              全部地区
            </button>
            {visibleRegions.map((f) => (
              <button
                key={f.label}
                onClick={() => { setRegion(f.label); setPage(1); }}
                className={`px-2.5 py-1 rounded-lg font-medium transition-colors ${
                  region === f.label ? 'bg-[#00AEEC] text-white' : 'bg-[#F6F7F8] text-[#61666D] hover:text-[#00AEEC]'
                }`}
              >
                {f.label} <span className="opacity-70 ml-0.5">{f.count}</span>
              </button>
            ))}
            {regions.length > 16 && (
              <button
                onClick={() => setShowAllRegions((v) => !v)}
                className="px-2.5 py-1 rounded-lg text-[#00AEEC] hover:bg-[#00AEEC]/10 font-medium"
              >
                {showAllRegions ? '收起省份 ▲' : `展开全部 ${regions.length} 个地区 ▼`}
              </button>
            )}
          </div>
        </div>

        {/* Row 3: Year */}
        <div className="flex items-start gap-2.5 border-t border-[#F1F2F3] pt-2.5">
          <span className="text-[#9499A0] font-semibold shrink-0 pt-1 w-16 inline-flex items-center gap-1">
            <Calendar className="w-3 h-3" /> 年份
          </span>
          <div className="flex flex-wrap gap-1.5">
            <button
              onClick={() => { setYear('all'); setPage(1); }}
              className={`px-2.5 py-1 rounded-lg font-medium transition-colors ${
                year === 'all' ? 'bg-[#18191C] text-white' : 'bg-[#F6F7F8] text-[#61666D] hover:text-[#18191C]'
              }`}
            >
              全部年份
            </button>
            {(data?.facets.years ?? []).map((f) => (
              <button
                key={f.label}
                onClick={() => { setYear(f.label); setPage(1); }}
                className={`px-2.5 py-1 rounded-lg font-medium transition-colors ${
                  year === f.label ? 'bg-[#18191C] text-white' : 'bg-[#F6F7F8] text-[#61666D] hover:text-[#18191C]'
                }`}
              >
                {f.label} <span className="opacity-70 ml-0.5">{f.count}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Results List */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-24 rounded-2xl bg-white border border-[#E3E5E7] animate-pulse" />
          ))}
        </div>
      ) : !data || data.items.length === 0 ? (
        <div className="bg-white border border-[#E3E5E7] rounded-2xl p-10 text-center text-sm text-[#9499A0]">
          当前筛选条件下暂无真题试卷，试试切换地区、年份或清空关键词。
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {data.items.map((item) => {
            const pMeta = CLOUD_PROVIDER_META[item.provider];
            const isPdf = item.ext === 'pdf';
            return (
              <div
                key={item.id}
                className="bg-white border border-[#E3E5E7] hover:border-[#FB7299]/50 rounded-2xl p-3.5 flex items-center justify-between gap-3 transition-all shadow-2xs hover:shadow-sm"
              >
                <div className="flex items-start gap-3 min-w-0 flex-1">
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
                      <span className="px-1.5 py-0.5 rounded bg-[#FB7299]/10 text-[#FB7299] font-semibold">{item.examType}</span>
                      <span className="px-1.5 py-0.5 rounded bg-[#00AEEC]/10 text-[#00AEEC] font-medium">{item.region}</span>
                      <span className="px-1.5 py-0.5 rounded bg-[#F1F2F3] text-[#18191C] font-medium">{item.year}</span>
                      <span className="text-[#9499A0]">{formatBytes(item.size)}</span>
                      <span className="text-[#9499A0]">· {pMeta.label}</span>
                      {item.extractCode && (
                        <button
                          onClick={() => {
                            navigator.clipboard?.writeText(item.extractCode!).catch(() => {});
                            showToast(`已复制提取码：${item.extractCode}`);
                          }}
                          className="inline-flex items-center gap-0.5 text-[#61666D] hover:text-[#FB7299]"
                          title="复制提取码"
                        >
                          <span>码:{item.extractCode}</span>
                          <Copy className="w-2.5 h-2.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => handleTransfer(item)}
                  className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#FB7299] hover:opacity-90 text-white text-xs font-semibold transition-opacity"
                >
                  <CloudDownload className="w-3.5 h-3.5" />
                  <span>转存PDF</span>
                </button>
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
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-[#E3E5E7] disabled:opacity-40 hover:border-[#FB7299] text-[#18191C]"
          >
            <ChevronLeft className="w-3.5 h-3.5" /> 上一页
          </button>
          <span className="text-[#61666D]">
            第 <strong className="text-[#18191C]">{page}</strong> / {totalPages} 页（共 {data.total} 份真题）
          </span>
          <button
            disabled={page >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-[#E3E5E7] disabled:opacity-40 hover:border-[#FB7299] text-[#18191C]"
          >
            下一页 <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
};
