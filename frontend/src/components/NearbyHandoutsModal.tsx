import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CloudDownload, Copy, ExternalLink, FileText, FolderSearch, Search, Video, X } from 'lucide-react';
import { api } from '../services/api';
import { useApp } from '../context/AppContext';
import { CLOUD_PROVIDER_META, type NearbyHandoutsResponse } from '../types';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '云端原件';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

interface Props {
  open: boolean;
  courseId: string;
  episodeId: string;
  onClose: () => void;
}

export const NearbyHandoutsModal: React.FC<Props> = ({ open, courseId, episodeId, onClose }) => {
  const navigate = useNavigate();
  const { showToast } = useApp();
  const [data, setData] = useState<NearbyHandoutsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [keyword, setKeyword] = useState('');

  useEffect(() => {
    if (!open || !courseId || !episodeId) return;
    let cancelled = false;
    setLoading(true);
    const t = window.setTimeout(() => {
      api
        .getEpisodeNearbyHandouts(courseId, episodeId, keyword.trim() || undefined)
        .then((res) => {
          if (!cancelled) setData(res);
        })
        .catch((e) => {
          if (!cancelled) showToast((e as Error).message);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, keyword ? 200 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [open, courseId, episodeId, keyword, showToast]);

  if (!open) return null;

  const openCloudUrl = (url: string, label: string, extractCode?: string) => {
    if (extractCode && navigator.clipboard) {
      navigator.clipboard.writeText(extractCode).catch(() => {});
    }
    if (data) {
      void api.trackEvent({
        type: 'handout_transfer',
        courseId: data.courseId,
        episodeId: data.episodeId,
        provider: data.provider,
      });
    }
    if (url && (url.startsWith('http') || url.startsWith('/api/transfers/'))) {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
    showToast(extractCode ? `已打开${label}（提取码 ${extractCode} 已复制）` : `已打开${label}`);
  };

  const pMeta = data ? CLOUD_PROVIDER_META[data.provider] : null;

  return (
    <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5" onClick={onClose}>
      <div
        className="w-full max-w-3xl max-h-[86vh] bg-white rounded-2xl border border-[#E3E5E7] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#E3E5E7] flex items-center justify-between gap-3 bg-gradient-to-r from-[#F0FAFF] to-[#FFF0F5]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#00AEEC] text-white flex items-center justify-center shrink-0">
              <FolderSearch className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-bold text-[#18191C] truncate">按当前视频位置寻找讲义 & 转存视频</h3>
              <p className="text-[11px] text-[#61666D] truncate">
                根据本集视频在网盘中的实际目录路径，由近到远定位同目录 / 子目录 / 同级讲义
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#61666D] hover:bg-black/5 hover:text-[#18191C]"
            aria-label="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Video Path + Quick Video Transfer Bar */}
        {data && pMeta && (
          <div className="px-5 py-3 bg-[#F6F7F8] border-b border-[#E3E5E7] space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="text-[11px] text-[#9499A0]">当前视频网盘路径（{pMeta.label}）：</div>
                <div className="font-mono text-[11px] sm:text-xs text-[#18191C] font-semibold break-all mt-0.5">
                  {data.videoDir}/{data.videoFileName}
                </div>
              </div>
              {data.extractCode && (
                <button
                  onClick={() => {
                    navigator.clipboard?.writeText(data.extractCode!).catch(() => {});
                    showToast(`已复制提取码：${data.extractCode}`);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-[#E3E5E7] text-[#18191C] hover:border-[#FB7299] shrink-0"
                >
                  <span>提取码: <strong className="text-[#FB7299]">{data.extractCode}</strong></span>
                  <Copy className="w-3 h-3" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => openCloudUrl(data.videoTransferUrl, `${pMeta.label}本集视频所在目录`, data.extractCode)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#FB7299] hover:opacity-90 text-white font-semibold"
              >
                <Video className="w-3.5 h-3.5" />
                <span>转存本集视频 / 打开视频目录</span>
              </button>
              <button
                onClick={() => openCloudUrl(data.courseTransferUrl, `${pMeta.label}整套课程根目录`, data.extractCode)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-[#E3E5E7] hover:border-[#00AEEC] text-[#18191C] font-medium"
              >
                <ExternalLink className="w-3.5 h-3.5 text-[#00AEEC]" />
                <span>转存整套课程视频</span>
              </button>
              <button
                onClick={() => {
                  onClose();
                  navigate(`/?tab=讲义区&courseId=${encodeURIComponent(data.courseId)}`);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-[#E3E5E7] hover:border-[#FB7299] text-[#61666D] hover:text-[#FB7299] font-medium ml-auto"
              >
                <span>去讲义区看本课全部 ({data.totalHandouts}) →</span>
              </button>
            </div>
          </div>
        )}

        {/* Search Input */}
        <div className="px-5 py-2.5 border-b border-[#F1F2F3] bg-white">
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#F6F7F8] border border-transparent focus-within:border-[#00AEEC] focus-within:bg-white text-xs">
            <Search className="w-3.5 h-3.5 text-[#9499A0]" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="在本课程讲义中按文件名或目录名筛选..."
              className="w-full bg-transparent outline-none text-[#18191C] placeholder-[#9499A0]"
            />
          </div>
        </div>

        {/* Grouped Handouts */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {loading ? (
            <div className="py-10 text-center text-xs text-[#9499A0]">正在按视频目录位置检索附近讲义...</div>
          ) : !data || data.groups.length === 0 ? (
            <div className="py-10 text-center space-y-2 text-xs text-[#9499A0]">
              <div>当前视频目录附近未索引到 PDF/Word 讲义。</div>
              {data && pMeta && (
                <button
                  onClick={() => openCloudUrl(data.videoTransferUrl, `${pMeta.label}视频目录`, data.extractCode)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#00AEEC] text-white font-semibold"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>直接打开网盘视频目录人工查看</span>
                </button>
              )}
            </div>
          ) : (
            data.groups.map((group) => (
              <div key={group.relation} className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span
                    className={`font-bold px-2 py-0.5 rounded-md ${
                      group.relation === 'same_dir' || group.relation === 'child_dir'
                        ? 'bg-emerald-50 text-emerald-700'
                        : group.relation === 'sibling_dir'
                        ? 'bg-sky-50 text-sky-700'
                        : 'bg-[#F1F2F3] text-[#61666D]'
                    }`}
                  >
                    {group.label}（{group.items.length}）
                  </span>
                </div>
                <div className="space-y-1.5">
                  {group.items.map((item) => (
                    <div
                      key={item.id}
                      className="p-2.5 rounded-xl border border-[#E3E5E7] hover:border-[#00AEEC]/60 flex items-center justify-between gap-3 text-xs bg-white"
                    >
                      <div className="flex items-start gap-2.5 min-w-0 flex-1">
                        <FileText className="w-4 h-4 text-[#FB7299] shrink-0 mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <div className="font-medium text-[#18191C] truncate" title={item.name}>
                            {item.name}
                          </div>
                          <div className="text-[11px] text-[#9499A0] truncate" title={item.fullPath || item.relativeFolder}>
                            {item.ext.toUpperCase()} · {formatBytes(item.size)}
                            {item.relativeFolder ? ` · 目录: ${item.relativeFolder}` : ''}
                          </div>
                        </div>
                      </div>
                      <button
                        onClick={() => openCloudUrl(item.transferUrl, `转存讲义《${item.name}》`, data.extractCode)}
                        className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#FB7299]/10 hover:bg-[#FB7299] text-[#FB7299] hover:text-white font-semibold transition-colors"
                      >
                        <CloudDownload className="w-3.5 h-3.5" />
                        <span>转存</span>
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
