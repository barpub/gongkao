import React, { useEffect, useState } from 'react';
import { MessageSquareWarning, Send, X } from 'lucide-react';
import { api, formatTime } from '../services/api';
import { useApp } from '../context/AppContext';
import type { FeedbackCategory } from '../types';

const CATEGORIES: Array<{ value: FeedbackCategory; label: string; hint: string }> = [
  { value: 'wrong_answer', label: '答案/解析有误', hint: '例如：正确选项应为 B，解析步骤有误' },
  { value: 'ocr_typo', label: '题干/选项识别错漏', hint: '例如：题干缺字、公式/数字识别错或选项串行' },
  { value: 'wrong_timestamp', label: '题目时间点不准', hint: '例如：本题实际在 12:30 左右开始讲解' },
  { value: 'missing_questions', label: '本集缺少题目/讲义错配', hint: '例如：本集未显示题目或匹配的讲义不对' },
  { value: 'playback_other', label: '视频播放或其他问题', hint: '请简要描述你遇到的问题' },
];

interface Props {
  open: boolean;
  courseId: string;
  courseTitle: string;
  episodeId: string;
  episodeTitle: string;
  questionId?: number;
  videoTimeSec: number;
  defaultCategory?: FeedbackCategory;
  onClose: () => void;
}

export const FeedbackModal: React.FC<Props> = ({
  open,
  courseId,
  courseTitle,
  episodeId,
  episodeTitle,
  questionId,
  videoTimeSec,
  defaultCategory = 'ocr_typo',
  onClose,
}) => {
  const { user, showToast } = useApp();
  const [category, setCategory] = useState<FeedbackCategory>(defaultCategory);
  const [detail, setDetail] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setCategory(defaultCategory);
      setDetail('');
    }
  }, [open, defaultCategory, questionId, episodeId]);

  if (!open) return null;

  const activeCat = CATEGORIES.find((c) => c.value === category) || CATEGORIES[0];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await api.submitFeedback({
        courseId,
        episodeId,
        ...(questionId ? { questionId } : {}),
        videoTimeSec: Math.floor(videoTimeSec),
        category,
        detail: detail.trim() || undefined,
        ...(user?.nickname ? { reporter: user.nickname } : {}),
      });
      showToast(res.message);
      onClose();
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5" onClick={onClose}>
      <div
        className="w-full max-w-lg bg-white rounded-2xl border border-[#E3E5E7] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#E3E5E7] flex items-center justify-between gap-3 bg-gradient-to-r from-[#FFF0F5] to-[#F0FAFF]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-[#FB7299] text-white flex items-center justify-center shrink-0">
              <MessageSquareWarning className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-[#18191C]">题目 / 课程纠错反馈</h3>
              <p className="text-[11px] text-[#61666D] truncate">免登录提交，管理员将核实并更新云端题库</p>
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg text-[#61666D] hover:bg-black/5" aria-label="关闭">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 text-xs">
          {/* Context summary */}
          <div className="p-3 rounded-xl bg-[#F6F7F8] border border-[#E3E5E7] space-y-1 text-[#61666D]">
            <div className="truncate">
              课程：<strong className="text-[#18191C]">{courseTitle}</strong>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
              <span className="truncate">选集：{episodeTitle}</span>
              {questionId && <span className="text-[#FB7299] font-semibold">第 {questionId} 题</span>}
              <span className="font-mono text-[#00AEEC]">当前进度 {formatTime(videoTimeSec)}</span>
            </div>
          </div>

          {/* Issue type pills */}
          <div className="space-y-1.5">
            <div className="font-semibold text-[#18191C]">选择需要纠正的问题类型</div>
            <div className="flex flex-wrap gap-1.5">
              {CATEGORIES.map((c) => (
                <button
                  type="button"
                  key={c.value}
                  onClick={() => setCategory(c.value)}
                  className={`px-3 py-1.5 rounded-lg border font-medium transition-colors ${
                    category === c.value
                      ? 'bg-[#FB7299] border-[#FB7299] text-white'
                      : 'bg-white border-[#E3E5E7] text-[#61666D] hover:border-[#FB7299]/50 hover:text-[#FB7299]'
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>

          {/* Optional detailed note */}
          <div className="space-y-1.5">
            <div className="font-semibold text-[#18191C]">补充说明（选填）</div>
            <textarea
              rows={3}
              maxLength={500}
              value={detail}
              onChange={(e) => setDetail(e.target.value)}
              placeholder={activeCat.hint}
              className="w-full rounded-xl bg-[#F6F7F8] border border-[#E3E5E7] focus:border-[#00AEEC] focus:bg-white p-3 outline-none resize-none text-[#18191C]"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-[#E3E5E7] text-[#61666D] hover:text-[#18191C] font-medium"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#FB7299] hover:opacity-90 disabled:opacity-50 text-white font-semibold"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{submitting ? '提交中...' : '提交纠错反馈'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
