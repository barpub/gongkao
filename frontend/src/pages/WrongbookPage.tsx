import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Download, Play, Trash2 } from 'lucide-react';
import { api, formatTime } from '../services/api';
import { useApp } from '../context/AppContext';
import { CLOUD_PROVIDER_META, type CloudProvider, type WrongQuestionItem } from '../types';

const CLOUD_UPLOAD_HOME: Record<CloudProvider, string> = {
  quark: 'https://pan.quark.cn/',
  baidu: 'https://pan.baidu.com/disk/main',
  uc: 'https://drive.uc.cn/',
  aliyun: 'https://www.alipan.com/drive',
  '123pan': 'https://www.123pan.com/',
};

export const WrongbookPage: React.FC = () => {
  const navigate = useNavigate();
  const { user, configuredProviders, showToast, refreshWrongCount } = useApp();

  const [items, setItems] = useState<WrongQuestionItem[]>([]);
  const [stats, setStats] = useState<{ total: number; mastered: number; byModule: Record<string, number> }>({
    total: 0,
    mastered: 0,
    byModule: {},
  });
  const [subjectFilter, setSubjectFilter] = useState<'all' | 'xingce' | 'shenlun'>('all');
  const [onlyUnmastered, setOnlyUnmastered] = useState(false);
  const [hideAnswer, setHideAnswer] = useState(true);
  const [keyword, setKeyword] = useState('');
  const [retryPicks, setRetryPicks] = useState<Record<string, string>>({});

  const loadWrongbook = useCallback(async () => {
    try {
      const res = await api.listWrongbook({
        subject: subjectFilter,
        onlyUnmastered,
        q: keyword.trim() || undefined,
      });
      setItems(res.items);
      setStats(res.stats);
    } catch (e) {
      showToast((e as Error).message);
    }
  }, [subjectFilter, onlyUnmastered, keyword, showToast]);

  useEffect(() => {
    void loadWrongbook();
  }, [loadWrongbook, user?.id]);

  const handleToggleMastered = async (item: WrongQuestionItem) => {
    try {
      await api.updateWrongbook(item.id, { mastered: !item.mastered });
      await loadWrongbook();
      await refreshWrongCount();
      showToast(item.mastered ? '已恢复为待复习' : '已标记为消灭 ✓');
    } catch (e) {
      showToast((e as Error).message);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteWrongbook(id);
      await loadWrongbook();
      await refreshWrongCount();
      showToast('已移出错题本');
    } catch (e) {
      showToast((e as Error).message);
    }
  };

  const handleExportMd = () => {
    const md = [
      '# 我的考公错题本（空白重刷版）',
      '',
      ...items.map((w, i) =>
        [
          `## ${i + 1}. [${w.subjectLabel} · ${w.module}] ${w.source}（视频 ${formatTime(w.videoTimeSec)}）`,
          w.stem,
          ...(w.options ? w.options.map((o) => `- ${o.key}. ${o.text}`) : []),
          '',
        ].join('\n')
      ),
    ].join('\n');
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'kaogong_wrongbook.md';
    a.click();
    URL.revokeObjectURL(url);
    showToast('已下载空白重刷错题本 kaogong_wrongbook.md');
  };

  const handleTransferWrongbook = (provider: CloudProvider) => {
    if (items.length === 0) {
      showToast('当前列表没有可导出的错题');
      return;
    }
    handleExportMd();
    window.open(CLOUD_UPLOAD_HOME[provider], '_blank', 'noopener,noreferrer');
    showToast(`已导出错题卷并打开 ${CLOUD_PROVIDER_META[provider].label}，可直接拖入保存（免站内授权）`);
  };

  const masteryPct = stats.total > 0 ? Math.round((stats.mastered / stats.total) * 100) : 0;

  return (
    <main className="max-w-[1360px] mx-auto px-3 sm:px-6 py-5">
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] gap-5 items-start">
        {/* 左栏：错题列表 */}
        <section className="space-y-4 min-w-0">
          <div className="rounded-2xl bg-white border border-[#E3E5E7] p-4 space-y-3 shadow-xs text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                {(['all', 'xingce', 'shenlun'] as const).map((f) => (
                  <button
                    key={f}
                    onClick={() => setSubjectFilter(f)}
                    className={`px-3 py-1 rounded-full font-semibold ${
                      subjectFilter === f ? 'bg-[#FB7299]/15 text-[#FB7299]' : 'bg-[#F1F2F3] text-[#61666D]'
                    }`}
                  >
                    {f === 'all' ? '全部错题' : f === 'xingce' ? '行测/职测单选' : '申论/综应复盘'}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={hideAnswer}
                    onChange={(e) => setHideAnswer(e.target.checked)}
                    className="accent-[#00AEEC]"
                  />
                  <span className="font-medium text-[#18191C]">隐藏答案（重刷模式）</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={onlyUnmastered}
                    onChange={(e) => setOnlyUnmastered(e.target.checked)}
                    className="accent-[#FB7299]"
                  />
                  <span className="text-[#61666D]">仅看未消灭</span>
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#E3E5E7]/70">
              <input
                type="text"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="搜索错题题干、模块或课程名..."
                className="flex-1 min-w-[200px] rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] focus:border-[#00AEEC] px-3 py-1.5 outline-none"
              />
              <span className="text-[#61666D]">显示 {items.length} 道错题</span>
            </div>
          </div>

          {items.length === 0 ? (
            <div className="rounded-2xl bg-white border border-[#E3E5E7] py-14 text-center text-xs text-[#9499A0]">
              当前筛选下没有错题，继续保持！
            </div>
          ) : (
            <div className="space-y-3.5">
              {items.map((w, idx) => {
                const retry = retryPicks[w.id];
                const showAns = !hideAnswer || Boolean(retry);
                return (
                  <article
                    key={w.id}
                    className={`rounded-2xl bg-white border p-4 sm:p-5 space-y-3.5 shadow-xs ${
                      w.mastered ? 'border-emerald-300' : 'border-[#E3E5E7]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`px-2 py-0.5 rounded font-semibold ${
                            w.subject === 'shenlun' ? 'bg-[#FB7299]/15 text-[#FB7299]' : 'bg-[#00AEEC]/15 text-[#00AEEC]'
                          }`}
                        >
                          {w.subjectLabel} · {w.module}
                        </span>
                        <span className="text-[#61666D]">{w.source}</span>
                        {w.mastered && (
                          <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-600 font-semibold">
                            ✓ 已消灭
                          </span>
                        )}
                      </div>

                      <button
                        onClick={() => navigate(`/watch/${w.courseId}?ep=${w.episodeId}&t=${w.videoTimeSec}`)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FB7299]/15 text-[#FB7299] hover:bg-[#FB7299] hover:text-white font-semibold transition-colors"
                      >
                        <Play className="w-3 h-3 fill-current" />
                        回看视频讲解 {formatTime(w.videoTimeSec)}
                      </button>
                    </div>

                    <div className="text-sm leading-relaxed font-medium text-[#18191C]">
                      {idx + 1}. {w.stem}
                    </div>

                    {w.options && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {w.options.map((opt) => {
                          let cls = 'border-[#E3E5E7] bg-[#F6F7F8]/60 hover:border-[#00AEEC]';
                          let badge = 'bg-white border border-[#E3E5E7]';
                          if (showAns) {
                            if (opt.key === w.correct) {
                              cls = 'border-emerald-500/70 bg-emerald-50';
                              badge = 'bg-emerald-500 text-white border-emerald-500';
                            } else if ((retry === opt.key || (!retry && w.wrongPick === opt.key)) && opt.key !== w.correct) {
                              cls = 'border-rose-500/70 bg-rose-50';
                              badge = 'bg-rose-500 text-white border-rose-500';
                            }
                          }
                          return (
                            <button
                              key={opt.key}
                              onClick={() => {
                                setRetryPicks((prev) => ({ ...prev, [w.id]: opt.key }));
                                showToast(
                                  opt.key === w.correct
                                    ? '二刷回答正确！可标记为消灭'
                                    : `二刷选了 ${opt.key}（正确答案 ${w.correct}），建议回看视频讲解`
                                );
                              }}
                              className={`p-2.5 rounded-lg border text-left flex items-start gap-2 text-xs transition-all ${cls}`}
                            >
                              <span className={`w-5 h-5 rounded-full flex items-center justify-center font-bold shrink-0 ${badge}`}>
                                {opt.key}
                              </span>
                              <span className="leading-snug text-[#18191C]">{opt.text}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {showAns ? (
                      <div className="rounded-xl bg-[#F6F7F8] border border-[#E3E5E7] p-3 space-y-1.5 text-xs leading-relaxed">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-emerald-600">
                            正确答案：{w.correct}
                            {w.wrongPick ? `（上次错选 ${w.wrongPick}）` : ''}
                          </span>
                          <span className="text-[#61666D]">{w.courseTitle}</span>
                        </div>
                        <div className="text-[#18191C]/90 whitespace-pre-line">{w.analysis}</div>
                        {w.note && (
                          <div className="pt-1.5 border-t border-[#E3E5E7] text-[#00AEEC]">
                            <strong>我的错因笔记：</strong>
                            {w.note}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="text-xs text-[#9499A0]">
                        重刷模式已隐藏答案：点击上方选项自测，或取消勾选「隐藏答案」核对解析。
                      </div>
                    )}

                    <div className="pt-2 border-t border-[#E3E5E7]/70 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-[#61666D]">关联课程：{w.courseTitle}</span>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => handleToggleMastered(w)}
                          className={`px-3 py-1 rounded-lg border font-medium ${
                            w.mastered
                              ? 'border-emerald-400 bg-emerald-50 text-emerald-600'
                              : 'border-[#E3E5E7] bg-[#F6F7F8] hover:border-emerald-500 hover:text-emerald-600'
                          }`}
                        >
                          {w.mastered ? '✓ 已消灭' : '标记已消灭'}
                        </button>
                        <button onClick={() => handleDelete(w.id)} className="p-1 text-[#9499A0] hover:text-rose-500">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* 右栏：统计与导出 */}
        <aside className="space-y-4 lg:sticky lg:top-[72px] min-w-0">
          <div className="rounded-2xl bg-white border border-[#E3E5E7] p-4 space-y-3 shadow-xs text-xs">
            <div className="flex items-center justify-between">
              <span className="font-bold text-sm flex items-center gap-2">
                <span className="w-1 h-4 rounded-full bg-[#FB7299]" />
                错题消灭进度
              </span>
              <span className="font-mono font-bold text-[#FB7299]">{masteryPct}%</span>
            </div>
            <div className="h-2.5 w-full rounded-full bg-[#F1F2F3] overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-[#FB7299] to-[#00AEEC] rounded-full transition-all"
                style={{ width: `${masteryPct}%` }}
              />
            </div>
            <div className="flex justify-between text-[#61666D]">
              <span>
                已消灭 {stats.mastered} / {stats.total} 题
              </span>
              <span>点击选项立即二刷</span>
            </div>
          </div>

          <div className="rounded-2xl bg-white border border-[#E3E5E7] p-4 space-y-3 shadow-xs text-xs">
            <div className="font-bold text-sm flex items-center gap-2">
              <span className="w-1 h-4 rounded-full bg-[#00AEEC]" />
              薄弱模块统计
            </div>
            <div className="space-y-2.5">
              {Object.entries(stats.byModule)
                .sort((a, b) => b[1] - a[1])
                .map(([mod, cnt]) => (
                  <div key={mod} className="space-y-1">
                    <div className="flex justify-between">
                      <span className="font-medium text-[#18191C]">{mod}</span>
                      <span className="font-mono text-[#61666D]">{cnt} 题</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-[#F1F2F3] overflow-hidden">
                      <div
                        className="h-full bg-[#00AEEC] rounded-full"
                        style={{ width: `${stats.total ? Math.round((cnt / stats.total) * 100) : 0}%` }}
                      />
                    </div>
                  </div>
                ))}
            </div>
          </div>

          <div className="rounded-2xl bg-white border border-[#E3E5E7] p-4 space-y-3 shadow-xs text-xs">
            <div className="font-bold text-sm">导出错题本复习</div>
            <button
              onClick={handleExportMd}
              className="w-full py-2 rounded-xl bg-[#00AEEC] hover:opacity-90 text-white font-semibold inline-flex items-center justify-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              下载空白重刷卷 (.md)
            </button>
            <div className={`grid gap-1.5 ${configuredProviders.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
              {configuredProviders.map((p) => (
                <button
                  key={p}
                  onClick={() => handleTransferWrongbook(p)}
                  className="py-1.5 rounded-lg border border-[#E3E5E7] bg-[#F6F7F8] hover:border-[#00AEEC] font-medium"
                >
                  转存{CLOUD_PROVIDER_META[p].short}
                </button>
              ))}
            </div>
          </div>
        </aside>
      </div>
    </main>
  );
};
