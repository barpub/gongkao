import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BookOpenCheck, Cloud, ExternalLink, FileText, FolderOpen, Search, X } from 'lucide-react';
import { api } from '../services/api';
import { useApp } from '../context/AppContext';
import { CLOUD_PROVIDER_META, type CloudProvider, type ExamPaperCollection } from '../types';

const EXAM_TABS = [
  { id: 'all', label: '全部真题' },
  { id: '国考', label: '国考' },
  { id: '省考', label: '省考' },
  { id: '事业编', label: '事业编' },
  { id: '选调生', label: '选调生' },
  { id: '三支一扶', label: '三支一扶' },
  { id: '军队文职', label: '军队文职' },
];

const YEAR_TABS = [
  { id: 'all', label: '全部年份' },
  { id: '2027', label: '2027考季' },
  { id: '2026', label: '2026考季' },
];

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '云端原件';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export const PapersPage: React.FC = () => {
  const { showToast, subscribeShareUpdates, subscribeSseReconnect } = useApp();

  const [exam, setExam] = useState('all');
  const [year, setYear] = useState('all');
  const [provider, setProvider] = useState('all');
  const [q, setQ] = useState('');

  const [papers, setPapers] = useState<ExamPaperCollection[]>([]);
  const [totalFiles, setTotalFiles] = useState(0);
  const [loading, setLoading] = useState(true);

  const [activePaper, setActivePaper] = useState<ExamPaperCollection | null>(null);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [innerQ, setInnerQ] = useState('');

  const loadPapers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listPapers({
        exam: exam === 'all' ? undefined : exam,
        year: year === 'all' ? undefined : year,
        provider: provider === 'all' ? undefined : provider,
        q: q.trim() || undefined,
        compact: true,
      });
      setPapers(res.items);
      setTotalFiles(res.totalFiles);
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [exam, year, provider, q, showToast]);

  useEffect(() => {
    void loadPapers();
  }, [loadPapers]);

  useEffect(() => {
    const off1 = subscribeShareUpdates(() => void loadPapers());
    const off2 = subscribeSseReconnect(() => void loadPapers());
    return () => {
      off1();
      off2();
    };
  }, [subscribeShareUpdates, subscribeSseReconnect, loadPapers]);

  const openCollection = async (item: ExamPaperCollection) => {
    setActivePaper(item);
    setInnerQ('');
    setDrawerLoading(true);
    try {
      const res = await api.getPaper(item.id);
      setActivePaper(res.paper);
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setDrawerLoading(false);
    }
  };

  const handleTransfer = (paper: ExamPaperCollection, url: string, fileName?: string) => {
    void api.trackEvent({
      type: 'handout_transfer',
      courseId: paper.id,
      provider: paper.provider,
    });
    window.open(url, '_blank', 'noopener,noreferrer');
    showToast(`正在打开 ${CLOUD_PROVIDER_META[paper.provider].label} 转存${fileName ? `《${fileName}》` : `《${paper.title}》`}`);
  };

  const drawerFiles = useMemo(() => {
    if (!activePaper) return [];
    const kw = innerQ.trim().toLowerCase();
    if (!kw) return activePaper.files;
    return activePaper.files.filter(
      (f) => f.name.toLowerCase().includes(kw) || (f.folderPath || '').toLowerCase().includes(kw)
    );
  }, [activePaper, innerQ]);

  return (
    <main className="max-w-[1460px] mx-auto px-3 sm:px-6 py-5 space-y-5">
      {/* 顶部横幅 */}
      <section className="rounded-2xl bg-gradient-to-r from-[#181B22] via-[#1F2430] to-[#181B22] text-white p-5 sm:p-6 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-2 px-2.5 py-0.5 rounded-full bg-[#FB7299]/20 text-[#FF9BB8] text-xs font-semibold">
            <BookOpenCheck className="w-3.5 h-3.5" />
            独立真题与纯资料专区 · 免登录直跳转存
          </div>
          <h1 className="text-lg sm:text-xl font-bold tracking-tight">
            历年真题 · 模考套卷 · 背诵手册专区
          </h1>
          <p className="text-xs text-slate-300 max-w-2xl leading-relaxed">
            已自动从各网盘分享链接中归类全部无视频纯真题/PDF/Word 资料，与视频课程分区管理。转存可以转化为网盘返利用于网站服务器开销，请积极保存，配合真题与讲义练习效率更高。
          </p>
        </div>

        <div className="flex items-center gap-3 text-xs">
          <div className="rounded-xl bg-white/10 border border-white/15 px-4 py-2.5 text-center">
            <div className="text-lg font-bold font-mono text-[#00AEEC]">{papers.length}</div>
            <div className="text-slate-300">真题合集</div>
          </div>
          <div className="rounded-xl bg-white/10 border border-white/15 px-4 py-2.5 text-center">
            <div className="text-lg font-bold font-mono text-[#FB7299]">{totalFiles.toLocaleString()}</div>
            <div className="text-slate-300">PDF/Word 文档</div>
          </div>
        </div>
      </section>

      {/* 筛选栏 */}
      <section className="rounded-2xl bg-white border border-[#E3E5E7] p-4 space-y-3 shadow-xs text-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5 font-semibold">
            {EXAM_TABS.map((t) => (
              <button
                key={t.id}
                onClick={() => setExam(t.id)}
                className={`px-3 py-1.5 rounded-lg transition-colors ${
                  exam === t.id ? 'bg-[#FB7299] text-white' : 'bg-[#F1F2F3] text-[#61666D] hover:text-[#18191C]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 flex-1 max-w-sm bg-[#F6F7F8] border border-[#E3E5E7] focus-within:border-[#00AEEC] rounded-lg px-3 py-1.5">
            <Search className="w-3.5 h-3.5 text-[#9499A0] shrink-0" />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索真题名称、省份、机构或具体 PDF 文件名..."
              className="flex-1 bg-transparent outline-none text-[#18191C]"
            />
            {q && (
              <button onClick={() => setQ('')} className="text-[#9499A0] hover:text-[#18191C]">
                清空
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#E3E5E7]/70">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[#9499A0]">网盘来源：</span>
            {(['all', 'baidu', 'quark', 'uc', 'aliyun', '123pan'] as const).map((p) => (
              <button
                key={p}
                onClick={() => setProvider(p)}
                className={`px-2.5 py-1 rounded-md font-medium ${
                  provider === p ? 'bg-[#18191C] text-white' : 'bg-[#F6F7F8] text-[#61666D] hover:text-[#18191C]'
                }`}
              >
                {p === 'all' ? '全部网盘' : CLOUD_PROVIDER_META[p].label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            {YEAR_TABS.map((yr) => (
              <button
                key={yr.id}
                onClick={() => setYear(yr.id)}
                className={`px-2.5 py-1 rounded-full border ${
                  year === yr.id
                    ? 'bg-[#00AEEC]/15 border-[#00AEEC] text-[#00AEEC] font-semibold'
                    : 'bg-[#F6F7F8] border-[#E3E5E7] text-[#61666D]'
                }`}
              >
                {yr.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* 真题合集卡片网格 */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <div key={n} className="h-44 rounded-2xl bg-white border border-[#E3E5E7] animate-pulse" />
          ))}
        </div>
      ) : papers.length === 0 ? (
        <div className="rounded-2xl bg-white border border-[#E3E5E7] p-12 text-center space-y-2 text-xs text-[#61666D]">
          <FolderOpen className="w-10 h-10 text-[#9499A0] mx-auto" />
          <div className="text-sm font-semibold text-[#18191C]">当前筛选条件下暂无真题资料</div>
          <p>管理员在后台接入网盘分享链接或执行全站更新时，所有无视频的纯真题/资料分支会自动归类到这里。</p>
        </div>
      ) : (
        <section className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
          {papers.map((item) => {
            const meta = CLOUD_PROVIDER_META[item.provider as CloudProvider];
            return (
              <article
                key={item.id}
                className="rounded-2xl bg-white border border-[#E3E5E7] hover:border-[#00AEEC] p-4 flex flex-col justify-between gap-3 shadow-xs transition-colors"
              >
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className="px-2 py-0.5 rounded text-white font-semibold"
                        style={{ backgroundColor: meta.color }}
                      >
                        {meta.label}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-[#FB7299]/10 text-[#FB7299] font-semibold">
                        {item.examCategory} · {item.subjectLabel}
                      </span>
                      {item.pinned && (
                        <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-700 font-semibold">置顶</span>
                      )}
                    </div>
                    <span className="font-mono text-[#61666D] font-semibold">共 {item.fileCount} 份</span>
                  </div>

                  <h2
                    onClick={() => void openCollection(item)}
                    className="text-sm font-bold text-[#18191C] hover:text-[#00AEEC] cursor-pointer line-clamp-2 leading-snug"
                    title={item.title}
                  >
                    {item.title}
                  </h2>

                  <div className="space-y-1 bg-[#F6F7F8] rounded-xl p-2.5 border border-[#E3E5E7]/70">
                    {item.files.slice(0, 3).map((f) => (
                      <div key={f.id} className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="inline-flex items-center gap-1.5 min-w-0 flex-1 text-[#18191C]">
                          <FileText className="w-3.5 h-3.5 text-[#FB7299] shrink-0" />
                          <span className="truncate" title={f.name}>
                            {f.name}
                          </span>
                        </span>
                        <span className="text-[#9499A0] font-mono shrink-0">{f.ext}</span>
                      </div>
                    ))}
                    {item.fileCount > 3 && (
                      <div className="text-[11px] text-[#00AEEC] pt-0.5">
                        还有 {item.fileCount - 3} 份真题文档，点击查看全部 →
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-2 border-t border-[#E3E5E7]/70">
                  <button
                    type="button"
                    onClick={() => void openCollection(item)}
                    className="flex-1 py-1.5 rounded-lg border border-[#E3E5E7] bg-[#F6F7F8] hover:border-[#00AEEC] hover:text-[#00AEEC] font-semibold transition-colors"
                  >
                    查看全部 ({item.fileCount}份)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTransfer(item, item.files[0]?.transferUrl || item.shareUrl)}
                    className="flex-1 py-1.5 rounded-lg bg-[#FB7299] hover:opacity-90 text-white font-semibold inline-flex items-center justify-center gap-1 transition-opacity"
                  >
                    <Cloud className="w-3.5 h-3.5" />
                    一键转存整套
                  </button>
                </div>
              </article>
            );
          })}
        </section>
      )}

      {/* 真题文件详情弹窗 */}
      {activePaper && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
          onClick={() => setActivePaper(null)}
        >
          <div
            className="w-full max-w-3xl max-h-[86vh] rounded-2xl bg-white border border-[#E3E5E7] shadow-2xl flex flex-col overflow-hidden text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="h-1 bg-gradient-to-r from-[#FB7299] to-[#00AEEC]" />
            <div className="p-4 sm:p-5 border-b border-[#E3E5E7] flex items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className="px-2 py-0.5 rounded text-white font-semibold"
                    style={{ backgroundColor: CLOUD_PROVIDER_META[activePaper.provider].color }}
                  >
                    {CLOUD_PROVIDER_META[activePaper.provider].label}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-[#FB7299]/10 text-[#FB7299] font-semibold">
                    {activePaper.examCategory} · {activePaper.subjectLabel}
                  </span>
                  <span className="text-[#61666D] font-mono">共 {activePaper.fileCount} 份文档</span>
                </div>
                <h2 className="text-base font-bold text-[#18191C]">{activePaper.title}</h2>
                <p className="text-[11px] text-[#61666D]">
                  转存可以转化为网盘返利用于网站服务器开销，请积极保存。配合真题与讲义使用更方便，学习效率更高。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActivePaper(null)}
                className="p-1.5 rounded-lg text-[#9499A0] hover:bg-[#F1F2F3] hover:text-[#18191C]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-4 sm:px-5 py-3 bg-[#F6F7F8] border-b border-[#E3E5E7] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-1 min-w-[200px] bg-white border border-[#E3E5E7] rounded-lg px-2.5 py-1.5">
                <Search className="w-3.5 h-3.5 text-[#9499A0]" />
                <input
                  type="text"
                  value={innerQ}
                  onChange={(e) => setInnerQ(e.target.value)}
                  placeholder="在当前真题合集内筛选文件名..."
                  className="flex-1 bg-transparent outline-none text-[#18191C]"
                />
              </div>
              <button
                type="button"
                onClick={() => handleTransfer(activePaper, activePaper.files[0]?.transferUrl || activePaper.shareUrl)}
                className="px-4 py-1.5 rounded-lg bg-[#FB7299] text-white font-semibold hover:opacity-90 inline-flex items-center gap-1"
              >
                <Cloud className="w-3.5 h-3.5" />
                转存整套目录
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-2">
              {drawerLoading ? (
                <div className="py-10 text-center text-[#9499A0]">正在加载全部真题文件...</div>
              ) : drawerFiles.length === 0 ? (
                <div className="py-10 text-center text-[#9499A0]">没有匹配的真题文件</div>
              ) : (
                drawerFiles.map((f, idx) => (
                  <div
                    key={f.id}
                    className="px-3 py-2.5 rounded-xl bg-[#F6F7F8] hover:bg-[#00AEEC]/[0.04] border border-[#E3E5E7] flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="px-1.5 py-0.5 rounded bg-[#FB7299]/15 text-[#FB7299] font-mono font-bold shrink-0">
                          {f.ext}
                        </span>
                        <span className="font-medium text-[#18191C] truncate" title={f.name}>
                          {idx + 1}. {f.name}
                        </span>
                      </div>
                      <div className="text-[11px] text-[#9499A0] truncate">
                        {formatBytes(f.size)}
                        {f.folderPath ? ` · 目录：${f.folderPath}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleTransfer(activePaper, f.transferUrl, f.name)}
                      className="px-3 py-1.5 rounded-lg bg-white border border-[#00AEEC] text-[#00AEEC] hover:bg-[#00AEEC] hover:text-white font-semibold inline-flex items-center gap-1 shrink-0 transition-colors"
                    >
                      转存
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
