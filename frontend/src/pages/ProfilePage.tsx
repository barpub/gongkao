import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Download, ExternalLink, Trash2, X } from 'lucide-react';
import { api, formatTime } from '../services/api';
import { useApp } from '../context/AppContext';
import { CLOUD_PROVIDER_META, type CloudProvider, type ExamNote, type WatchHistoryItem } from '../types';

export const ProfilePage: React.FC = () => {
  const navigate = useNavigate();
  const { user, isLoggedIn, openLoginModal, logout, updateUserProfile, showToast } = useApp();

  const [tab, setTab] = useState<'history' | 'notes' | 'account'>('history');
  const [history, setHistory] = useState<WatchHistoryItem[]>([]);
  const [notes, setNotes] = useState<ExamNote[]>([]);
  const [historyFilter, setHistoryFilter] = useState<'all' | 'xingce' | 'shenlun'>('all');
  const [historySearch, setHistorySearch] = useState('');

  const [noteFilter, setNoteFilter] = useState<string>('all');
  const [noteSearch, setNoteSearch] = useState('');
  const [jsonOpen, setJsonOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);

  const [editOpen, setEditOpen] = useState(false);
  const [editNickname, setEditNickname] = useState('');
  const [editGoal, setEditGoal] = useState('');

  const loadData = useCallback(async () => {
    try {
      const [hRes, nRes] = await Promise.all([api.listHistory(), api.listNotes()]);
      setHistory(hRes.items);
      setNotes(nRes.items);
    } catch (e) {
      showToast((e as Error).message);
    }
  }, [showToast]);

  useEffect(() => {
    void loadData();
  }, [loadData, user?.id]);

  const filteredHistory = useMemo(() => {
    const kw = historySearch.trim().toLowerCase();
    return history.filter((h) => {
      if (historyFilter !== 'all' && h.subject !== historyFilter) return false;
      if (kw && !h.episodeTitle.toLowerCase().includes(kw) && !h.courseTitle.toLowerCase().includes(kw)) return false;
      return true;
    });
  }, [history, historyFilter, historySearch]);

  const filteredNotes = useMemo(() => {
    const kw = noteSearch.trim().toLowerCase();
    return notes.filter((n) => {
      if (noteFilter !== 'all' && n.tag !== noteFilter) return false;
      if (kw && !n.content.toLowerCase().includes(kw) && !n.episodeTitle.toLowerCase().includes(kw)) return false;
      return true;
    });
  }, [notes, noteFilter, noteSearch]);

  const notesBundle = useMemo(
    () => ({
      schema: 'kaogong-notes/v1',
      owner: user?.nickname || '访客',
      exportedAt: new Date().toISOString(),
      total: notes.length,
      notes: notes.map((n) => ({
        id: n.id,
        courseId: n.courseId,
        episodeId: n.episodeId,
        episodeCode: n.episodeCode,
        episodeTitle: n.episodeTitle,
        subject: n.subject,
        shareUrl: n.shareUrl,
        timestampSec: n.timestampSec,
        timeLabel: formatTime(n.timestampSec),
        questionId: n.questionId,
        tag: n.tag,
        content: n.content,
        updatedAt: n.updatedAt,
      })),
    }),
    [user, notes]
  );

  const handleDeleteHistory = async (id: string) => {
    try {
      await api.deleteHistory(id);
      setHistory((prev) => prev.filter((h) => h.id !== id));
      showToast('已删除该条观看记录');
    } catch (e) {
      showToast((e as Error).message);
    }
  };

  const handleClearHistory = async () => {
    if (history.length === 0) return;
    if (!window.confirm(`确定清空全部 ${history.length} 条观看记录吗？此操作不可撤销。`)) return;
    try {
      await api.clearHistory();
      setHistory([]);
      showToast('已清空全部观看记录');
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

  const downloadNotes = (format: 'json' | 'md') => {
    setExportMenuOpen(false);
    if (format === 'json') {
      const blob = new Blob([JSON.stringify(notesBundle, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'my_kaogong_notes.kgnotes.json';
      a.click();
      URL.revokeObjectURL(url);
      showToast(`已下载全部 ${notes.length} 条考公笔记（网站可读 JSON）`);
    } else {
      const md = [
        `# ${user?.nickname || '我'} 的考公笔记汇总`,
        `> 格式版本：kaogong-notes/v1 · 共 ${notes.length} 条`,
        '',
        ...notes.map((n) => `- **[${formatTime(n.timestampSec)}]**（${n.episodeCode} · 第${n.questionId}题 · ${n.tag}）：${n.content}`),
      ].join('\n');
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'my_kaogong_notes.md';
      a.click();
      URL.revokeObjectURL(url);
      showToast(`已下载全部 ${notes.length} 条考公笔记（Markdown）`);
    }
  };

  const transferNotes = async (provider: CloudProvider) => {
    setExportMenuOpen(false);
    try {
      const res = await api.transferNotes({ provider });
      showToast(`已打包 ${res.noteCount} 条网站可读笔记，正在跳转 ${CLOUD_PROVIDER_META[provider].label} 转存`);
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
      const parsed = JSON.parse(await file.text()) as Record<string, unknown>;
      // 兼容标准 kaogong-notes/v1 以及个人数据完整备份 kaogong-user-backup/v1
      const payload =
        parsed.schema === 'kaogong-user-backup/v1' && Array.isArray(parsed.notes)
          ? { schema: 'kaogong-notes/v1', notes: parsed.notes }
          : parsed;
      const res = await api.importNotes(payload);
      await loadData();
      showToast(`成功导入 ${res.importedCount} 条考公笔记`);
    } catch (err) {
      showToast((err as Error).message || '导入失败：请确认是标准 kg-notes 或个人备份 JSON 文件');
    } finally {
      e.target.value = '';
    }
  };

  const handleExportFullBackup = async () => {
    try {
      const backup = await api.getUserBackup();
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'kaogong_user_backup.json';
      a.click();
      URL.revokeObjectURL(url);
      showToast('已导出个人完整数据备份（登录资料 + 观看记录 + 全部考公笔记）');
    } catch (e) {
      showToast((e as Error).message);
    }
  };

  const openEdit = () => {
    setEditNickname(user?.nickname || '上岸冲刺生');
    setEditGoal(user?.examGoal || '2026国考 · 行测+申论');
    setEditOpen(true);
  };

  const submitEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await updateUserProfile({ nickname: editNickname.trim(), examGoal: editGoal.trim() });
      setEditOpen(false);
    } catch (err) {
      showToast((err as Error).message);
    }
  };

  return (
    <main className="max-w-[1200px] mx-auto px-3 sm:px-6 py-5 space-y-5">
      {/* 1. 仿 B 站个人头部卡片（纯个人信息，无网盘授权） */}
      <section className="rounded-2xl bg-white border border-[#E3E5E7] shadow-xs overflow-hidden">
        <div className="h-24 sm:h-28 bg-gradient-to-r from-[#FB7299]/25 via-[#00AEEC]/20 to-[#FB7299]/15 relative">
          <div className="absolute right-4 bottom-3 hidden sm:flex items-center gap-2 text-xs">
            <span className="px-2.5 py-1 rounded-full bg-white/85 border border-[#E3E5E7] text-[#61666D]">
              个人学习进度与笔记自动同步
            </span>
          </div>
        </div>

        <div className="px-4 sm:px-6 pb-5">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 -mt-9 sm:-mt-10">
            <div className="flex items-end gap-4 min-w-0">
              <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-gradient-to-tr from-[#FB7299] to-[#00AEEC] text-white text-2xl font-bold flex items-center justify-center ring-4 ring-white shadow-md shrink-0">
                {(user?.nickname || '访').slice(0, 1)}
              </div>
              <div className="min-w-0 pb-0.5 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-lg sm:text-xl font-bold text-[#18191C] truncate">
                    {user?.nickname || '未登录访客'}
                  </h1>
                  <span className="px-2 py-0.5 rounded-full bg-[#FB7299]/15 text-[#FB7299] text-xs font-semibold">
                    {user?.examGoal || '2026国考 · 省考 · 事业编'}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                      isLoggedIn ? 'bg-emerald-50 text-emerald-600' : 'bg-amber-50 text-amber-600'
                    }`}
                  >
                    {isLoggedIn ? '已登录' : '未登录'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#61666D]">
                  <span>账号：{user?.phone || '点击右侧登录同步记录'}</span>
                  <span>
                    备考第 <strong className="text-[#18191C]">{user?.studyDays || 1}</strong> 天
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0 text-xs">
              {isLoggedIn ? (
                <>
                  <button
                    onClick={openEdit}
                    className="px-3 py-1.5 rounded-lg border border-[#E3E5E7] bg-[#F6F7F8] hover:border-[#00AEEC] font-medium"
                  >
                    编辑资料
                  </button>
                  <button
                    onClick={() => setTab('account')}
                    className="px-3 py-1.5 rounded-lg border border-[#E3E5E7] bg-[#F6F7F8] hover:border-[#FB7299] font-medium"
                  >
                    登录信息
                  </button>
                  <button
                    onClick={logout}
                    className="px-3 py-1.5 rounded-lg border border-[#E3E5E7] bg-white hover:border-rose-500 hover:text-rose-500 font-medium"
                  >
                    退出登录
                  </button>
                </>
              ) : (
                <button
                  onClick={openLoginModal}
                  className="px-4 py-1.5 rounded-lg bg-[#FB7299] text-white font-semibold hover:opacity-90"
                >
                  登录 / 注册
                </button>
              )}
            </div>
          </div>

          <div className="mt-4 pt-4 border-t border-[#E3E5E7] grid grid-cols-3 gap-3 text-center sm:text-left">
            <button
              onClick={() => setTab('history')}
              className="p-2.5 rounded-xl bg-[#F6F7F8] hover:bg-[#F1F2F3] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1"
            >
              <span className="text-xs text-[#61666D]">观看记录</span>
              <span className="text-base sm:text-lg font-bold font-mono text-[#18191C]">{history.length}</span>
            </button>
            <button
              onClick={() => setTab('notes')}
              className="p-2.5 rounded-xl bg-[#F6F7F8] hover:bg-[#F1F2F3] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1"
            >
              <span className="text-xs text-[#61666D]">考公笔记</span>
              <span className="text-base sm:text-lg font-bold font-mono text-[#FB7299]">{notes.length}</span>
            </button>
            <button
              onClick={() => setTab('history')}
              className="p-2.5 rounded-xl bg-[#F6F7F8] hover:bg-[#F1F2F3] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1"
            >
              <span className="text-xs text-[#61666D]">累计听课时长</span>
              <span className="text-base sm:text-lg font-bold font-mono text-[#00AEEC]">{user?.studyHours ?? 0}h</span>
            </button>
          </div>
        </div>
      </section>

      {/* 2. 主标签区：观看记录 / 我的考公笔记 / 登录与账号信息 */}
      <section className="rounded-2xl bg-white border border-[#E3E5E7] shadow-xs overflow-hidden">
        <div className="px-4 sm:px-6 border-b border-[#E3E5E7] flex items-center gap-6 text-sm font-semibold overflow-x-auto whitespace-nowrap">
          <button
            onClick={() => setTab('history')}
            className={`py-3.5 border-b-2 flex items-center gap-1.5 ${
              tab === 'history' ? 'border-[#FB7299] text-[#FB7299]' : 'border-transparent text-[#61666D]'
            }`}
          >
            <span>观看记录</span>
            <span className="text-xs px-1.5 py-0.5 rounded-full bg-[#FB7299]/15 text-[#FB7299] font-mono">
              {history.length}
            </span>
          </button>
          <button
            onClick={() => setTab('notes')}
            className={`py-3.5 border-b-2 flex items-center gap-1.5 ${
              tab === 'notes' ? 'border-[#FB7299] text-[#FB7299]' : 'border-transparent text-[#61666D]'
            }`}
          >
            <span>我的考公笔记</span>
            <span className="text-xs px-1.5 py-0.5 rounded-full bg-[#F1F2F3] text-[#61666D] font-mono">
              {notes.length}
            </span>
          </button>
          <button
            onClick={() => setTab('account')}
            className={`py-3.5 border-b-2 ${
              tab === 'account' ? 'border-[#FB7299] text-[#FB7299]' : 'border-transparent text-[#61666D]'
            }`}
          >
            登录与账号信息
          </button>
        </div>

        {/* Tab 1: 观看记录 */}
        {tab === 'history' && (
          <div className="p-4 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2">
                {(['all', 'xingce', 'shenlun'] as const).map((f) => (
                  <button
                    key={f}
                    onClick={() => setHistoryFilter(f)}
                    className={`px-3 py-1 rounded-full font-semibold ${
                      historyFilter === f ? 'bg-[#FB7299]/15 text-[#FB7299]' : 'bg-[#F1F2F3] text-[#61666D]'
                    }`}
                  >
                    {f === 'all' ? '全部' : f === 'xingce' ? '行测/职测' : '申论/综应'}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2.5 flex-1 sm:flex-initial justify-end">
                <input
                  type="text"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="搜索观看过的课程..."
                  className="w-full sm:w-56 rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] focus:border-[#00AEEC] px-3 py-1.5 text-xs outline-none"
                />
                <button
                  onClick={handleClearHistory}
                  className="px-2.5 py-1.5 rounded-lg border border-[#E3E5E7] hover:border-rose-500 hover:text-rose-500 text-[#61666D] shrink-0"
                >
                  清空记录
                </button>
              </div>
            </div>

            {filteredHistory.length === 0 ? (
              <div className="py-10 text-center text-xs text-[#9499A0]">暂无符合条件的观看记录</div>
            ) : (
              <div className="space-y-3">
                {filteredHistory.map((h) => {
                  const pct = Math.min(100, Math.round((h.currentSec / Math.max(1, h.durationSec)) * 100));
                  return (
                    <div
                      key={h.id}
                      className="p-3 rounded-xl bg-[#F6F7F8]/70 border border-[#E3E5E7] hover:border-[#00AEEC]/60 flex flex-col sm:flex-row gap-3.5 items-stretch sm:items-center transition-colors"
                    >
                      <div
                        onClick={() => navigate(`/watch/${h.courseId}?ep=${h.episodeId}&t=${h.currentSec}`)}
                        className="relative w-full sm:w-44 aspect-video rounded-lg bg-[#151923] text-white overflow-hidden shrink-0 cursor-pointer flex flex-col justify-between p-2.5"
                      >
                        <div className="flex items-center justify-between text-xs">
                          <span className="px-1.5 py-0.5 rounded bg-black/55 font-mono font-semibold">{h.episodeCode}</span>
                          <span
                            className={`px-1.5 py-0.5 rounded font-semibold ${
                              h.subject === 'shenlun' ? 'bg-[#FB7299]/85' : 'bg-[#00AEEC]/85'
                            }`}
                          >
                            {h.subjectLabel}
                          </span>
                        </div>
                        <div className="text-xs">
                          <span className="px-1.5 py-0.5 rounded bg-black/65 font-mono">
                            {formatTime(h.currentSec)} / {formatTime(h.durationSec)}
                          </span>
                        </div>
                        <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20">
                          <div className="h-full bg-[#FB7299]" style={{ width: `${pct}%` }} />
                        </div>
                      </div>

                      <div className="flex-1 min-w-0 space-y-1.5">
                        <div className="font-bold text-sm text-[#18191C] line-clamp-1">{h.episodeTitle}</div>
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#61666D]">
                          <span>{h.courseTitle}</span>
                          <span>·</span>
                          <span className="text-[#00AEEC]">{h.providerLabel}</span>
                          <span>·</span>
                          <span>{h.watchedAt}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="px-2 py-0.5 rounded bg-white border border-[#E3E5E7]">
                            {pct >= 99 ? '✓ 已看完' : `上次看到：${h.lastQuestionLabel}（${pct}%）`}
                          </span>
                          <span className={h.handoutSaved ? 'text-emerald-600' : 'text-[#9499A0]'}>
                            {h.handoutSaved ? '✓ 讲义已转存' : '讲义未转存'}
                          </span>
                        </div>
                      </div>

                      <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0">
                        <button
                          onClick={() => navigate(`/watch/${h.courseId}?ep=${h.episodeId}&t=${h.currentSec}`)}
                          className="px-3.5 py-1.5 rounded-lg bg-[#FB7299] hover:opacity-90 text-white text-xs font-semibold"
                        >
                          {pct >= 99 ? '重新复习 ▶' : '继续观看 ▶'}
                        </button>
                        <button
                          onClick={() => handleDeleteHistory(h.id)}
                          className="text-xs text-[#61666D] hover:text-rose-500"
                        >
                          删除记录
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Tab 2: 我的考公笔记（支持下载 + 免授权转存网盘 + 导入） */}
        {tab === 'notes' && (
          <div className="p-4 sm:p-6 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {['all', '个人讲解', '答题思路', '高频坑点', '速记口诀'].map((tag) => (
                  <button
                    key={tag}
                    onClick={() => setNoteFilter(tag)}
                    className={`px-3 py-1 rounded-full font-semibold ${
                      noteFilter === tag ? 'bg-[#FB7299]/15 text-[#FB7299]' : 'bg-[#F1F2F3] text-[#61666D]'
                    }`}
                  >
                    {tag === 'all' ? '全部笔记' : tag}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={noteSearch}
                  onChange={(e) => setNoteSearch(e.target.value)}
                  placeholder="搜索笔记关键词..."
                  className="w-44 rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] focus:border-[#00AEEC] px-3 py-1.5 outline-none"
                />

                <div className="relative">
                  <button
                    onClick={() => setExportMenuOpen((v) => !v)}
                    className="px-3 py-1.5 rounded-lg bg-[#FB7299] text-white font-semibold hover:opacity-90"
                  >
                    导出考公笔记 ▾
                  </button>
                  {exportMenuOpen && (
                    <div className="absolute right-0 top-full mt-1.5 z-30 w-56 rounded-xl bg-white border border-[#E3E5E7] shadow-xl p-1.5 space-y-0.5">
                      <div className="px-2 py-1 text-[#61666D] font-medium">下载到本地</div>
                      <button
                        onClick={() => downloadNotes('json')}
                        className="w-full px-2.5 py-2 rounded-lg hover:bg-[#F6F7F8] flex items-center justify-between"
                      >
                        <span className="inline-flex items-center gap-1.5 font-medium">
                          <Download className="w-3.5 h-3.5 text-[#00AEEC]" /> 网站可读格式 (.json)
                        </span>
                        <span className="text-[#00AEEC]">下载</span>
                      </button>
                      <button
                        onClick={() => downloadNotes('md')}
                        className="w-full px-2.5 py-2 rounded-lg hover:bg-[#F6F7F8] flex items-center justify-between"
                      >
                        <span className="inline-flex items-center gap-1.5 font-medium">
                          <Download className="w-3.5 h-3.5 text-[#00AEEC]" /> Markdown 文档 (.md)
                        </span>
                        <span className="text-[#00AEEC]">下载</span>
                      </button>
                      <div className="my-1 border-t border-[#E3E5E7]" />
                      <div className="px-2 py-1 text-[#61666D] font-medium">转存到网盘（免授权直转）</div>
                      {(['quark', 'baidu', 'uc', 'aliyun', '123pan'] as CloudProvider[]).map((p) => (
                        <button
                          key={p}
                          onClick={() => transferNotes(p)}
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

                <label className="px-3 py-1.5 rounded-lg border border-[#E3E5E7] bg-white hover:border-emerald-500 hover:text-emerald-600 font-medium cursor-pointer">
                  <span>导入 .json</span>
                  <input type="file" accept=".json" onChange={handleImportNotes} className="hidden" />
                </label>
              </div>
            </div>

            <div className="rounded-xl bg-[#F6F7F8] border border-[#E3E5E7] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[#61666D]">
                <span className="px-2 py-0.5 rounded bg-[#00AEEC]/15 text-[#00AEEC] font-mono font-semibold">
                  kg-notes v1.0
                </span>
                <span>每条笔记均保存标准时间点与题号，点击时间点即可跳回播放页对应秒数。</span>
              </div>
              <button onClick={() => setJsonOpen((v) => !v)} className="text-[#00AEEC] hover:underline font-medium">
                {jsonOpen ? '收起 JSON 预览' : '查看标准 JSON'}
              </button>
            </div>

            {jsonOpen && (
              <pre className="p-3.5 rounded-xl bg-[#F6F7F8] border border-[#E3E5E7] font-mono text-xs overflow-x-auto max-h-56">
                {JSON.stringify(notesBundle, null, 2)}
              </pre>
            )}

            <div className="space-y-2.5">
              {filteredNotes.length === 0 ? (
                <div className="py-10 text-center text-[#9499A0]">暂无符合条件的考公笔记</div>
              ) : (
                filteredNotes.map((n) => (
                  <div
                    key={n.id}
                    className="p-3.5 rounded-xl bg-[#F6F7F8]/60 border border-[#E3E5E7] flex items-start justify-between gap-3"
                  >
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          onClick={() => navigate(`/watch/${n.courseId}?ep=${n.episodeId}&t=${n.timestampSec}`)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#00AEEC]/15 text-[#00AEEC] hover:bg-[#00AEEC] hover:text-white font-mono font-semibold"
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
                        <span className="font-medium text-[#18191C] truncate">
                          {n.episodeCode} · {n.episodeTitle}（第{n.questionId}题）
                        </span>
                      </div>
                      <div className="text-xs sm:text-[13px] leading-relaxed text-[#18191C]">{n.content}</div>
                    </div>
                    <button
                      onClick={() => handleDeleteNote(n.id)}
                      className="text-[#9499A0] hover:text-rose-500 p-1 shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* Tab 3: 登录与账号信息（纯个人数据，无任何网盘授权） */}
        {tab === 'account' && (
          <div className="p-4 sm:p-6 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="rounded-xl bg-[#F6F7F8]/60 border border-[#E3E5E7] p-4 space-y-3.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-sm flex items-center gap-2">
                    <span className="w-1 h-4 rounded-full bg-[#FB7299]" />
                    登录信息与账号安全
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full font-semibold ${
                      isLoggedIn ? 'bg-emerald-50 text-emerald-600' : 'bg-amber-50 text-amber-600'
                    }`}
                  >
                    {isLoggedIn ? '已登录' : '未登录'}
                  </span>
                </div>

                <div className="space-y-2.5 divide-y divide-[#E3E5E7]/70">
                  <div className="flex items-center justify-between pt-1">
                    <span className="text-[#61666D]">登录账号</span>
                    <span className="font-mono text-[#18191C]">{user?.phone || '未登录'}</span>
                  </div>
                  <div className="flex items-center justify-between pt-2.5">
                    <span className="text-[#61666D]">备考目标</span>
                    <span className="text-[#18191C]">{user?.examGoal || '-'}</span>
                  </div>
                  <div className="flex items-center justify-between pt-2.5">
                    <span className="text-[#61666D]">自动同步进度与笔记</span>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={user?.autoSync ?? true}
                        onChange={(e) => {
                          void updateUserProfile({ autoSync: e.target.checked }).catch((err) =>
                            showToast((err as Error).message)
                          );
                        }}
                        className="accent-[#00AEEC]"
                      />
                      <span>{user?.autoSync ?? true ? '已开启' : '已关闭'}</span>
                    </label>
                  </div>
                </div>

                <div className="pt-2">
                  <button
                    onClick={openLoginModal}
                    className="px-3.5 py-1.5 rounded-lg bg-white border border-[#E3E5E7] hover:border-[#00AEEC] font-medium"
                  >
                    切换账号 / 重新登录
                  </button>
                </div>
              </div>

              <div className="rounded-xl bg-[#F6F7F8]/60 border border-[#E3E5E7] p-4 space-y-3.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-sm flex items-center gap-2">
                    <span className="w-1 h-4 rounded-full bg-[#00AEEC]" />
                    个人学习数据备份
                  </span>
                  <span className="text-[#61666D]">免网盘授权</span>
                </div>

                <div className="space-y-2.5 divide-y divide-[#E3E5E7]/70">
                  <div className="flex items-center justify-between pt-1">
                    <span className="text-[#61666D]">已保存观看记录</span>
                    <span className="font-mono text-[#18191C]">{history.length} 条</span>
                  </div>
                  <div className="flex items-center justify-between pt-2.5">
                    <span className="text-[#61666D]">已保存考公笔记</span>
                    <span className="font-mono text-[#18191C]">{notes.length} 条</span>
                  </div>
                </div>

                <div className="pt-2 flex flex-wrap gap-2">
                  <button
                    onClick={handleExportFullBackup}
                    className="px-3.5 py-1.5 rounded-lg bg-[#FB7299] text-white font-semibold hover:opacity-90"
                  >
                    导出个人全部数据备份 (.json)
                  </button>
                  <label className="px-3.5 py-1.5 rounded-lg bg-white border border-[#E3E5E7] hover:border-[#00AEEC] font-medium cursor-pointer">
                    <span>导入笔记恢复</span>
                    <input type="file" accept=".json" onChange={handleImportNotes} className="hidden" />
                  </label>
                </div>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* 编辑个人资料弹窗 */}
      {editOpen && (
        <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={submitEdit}
            className="w-full max-w-sm rounded-2xl bg-white border border-[#E3E5E7] shadow-2xl p-5 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between">
              <span className="font-bold text-sm">编辑个人资料</span>
              <button type="button" onClick={() => setEditOpen(false)} className="text-[#9499A0] hover:text-[#18191C]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-[#61666D]">昵称</label>
                <input
                  type="text"
                  value={editNickname}
                  onChange={(e) => setEditNickname(e.target.value)}
                  className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 outline-none focus:border-[#00AEEC]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[#61666D]">备考目标</label>
                <input
                  type="text"
                  value={editGoal}
                  onChange={(e) => setEditGoal(e.target.value)}
                  className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2 outline-none focus:border-[#00AEEC]"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditOpen(false)} className="px-3 py-1.5 rounded-lg border border-[#E3E5E7]">
                取消
              </button>
              <button type="submit" className="px-4 py-1.5 rounded-lg bg-[#00AEEC] text-white font-semibold">
                保存
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
};
