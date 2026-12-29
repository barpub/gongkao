import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Activity, ChevronDown, ChevronUp, Cloud, Download, Megaphone, Pencil, Users } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { formatBytes } from '../services/api';

export const SiteAnnouncementBar: React.FC = () => {
  const { siteAnnouncement, siteStats, isAdmin, downloads } = useApp();
  const location = useLocation();
  const [expanded, setExpanded] = useState(false);

  // 管理后台有专属公告编辑区，不重复占顶部空间
  if (location.pathname === '/admin') return null;
  if (!siteAnnouncement || !siteAnnouncement.enabled) return null;

  const isWatchPage = location.pathname.startsWith('/watch');
  const content = (siteAnnouncement.content || '').trim();
  const isLong = content.length > 90 || content.includes('\n');
  const showMetrics = siteAnnouncement.showMetrics !== false && Boolean(siteStats);

  return (
    <div className="bg-gradient-to-r from-[#FFF5F8] via-white to-[#F2FBFF] border-b border-[#E3E5E7]">
      <div className="max-w-[1460px] mx-auto px-3 sm:px-6 py-2">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2 text-xs">
          {/* 左侧：公告徽章 + 可在后台修改的公告正文 */}
          <div className="flex items-start sm:items-center gap-2 min-w-0 flex-1">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FB7299] text-white font-semibold shrink-0 text-[11px] shadow-2xs">
              <Megaphone className="w-3 h-3" />
              <span>{siteAnnouncement.title || '站点公告'}</span>
            </span>

            {content && (
              <div className="min-w-0 flex-1 text-[#18191C] leading-relaxed">
                <p
                  className={
                    expanded
                      ? 'whitespace-pre-line break-words'
                      : isWatchPage
                        ? 'truncate text-[#61666D]'
                        : 'line-clamp-2 sm:line-clamp-1 whitespace-pre-line break-words'
                  }
                >
                  {content}
                </p>
              </div>
            )}

            {isLong && (
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className="inline-flex items-center gap-0.5 text-[11px] text-[#00AEEC] hover:underline shrink-0 font-medium"
              >
                <span>{expanded ? '收起' : '展开'}</span>
                {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
              </button>
            )}
          </div>

          {downloads.length > 0 && location.pathname !== '/downloads' && (
            <Link
              to="/downloads"
              className="inline-flex shrink-0 items-center self-start gap-1.5 rounded-full bg-[#0077A8] px-3 py-1.5 text-white font-semibold hover:bg-[#00608B] lg:self-center"
            >
              <Download className="w-3.5 h-3.5" />客户端下载
            </Link>
          )}

          {/* 右侧：4 项实时公开统计数据 */}
          {showMetrics && siteStats && (
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 shrink-0 text-[11px]">
              <span
                title="累计独立访问人数"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#00AEEC]/10 border border-[#00AEEC]/20 text-[#0077A8] font-medium"
              >
                <Users className="w-3 h-3 text-[#00AEEC]" />
                <span>历史访问</span>
                <strong className="font-mono font-bold text-[#18191C]">
                  {siteStats.totalVisitors.toLocaleString()}
                </strong>
                <span>人</span>
              </span>

              <span
                title="当前实时在线学习人数"
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 font-medium"
              >
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                </span>
                <span>实时在线</span>
                <strong className="font-mono font-bold text-emerald-800">
                  {siteStats.onlineUsers.toLocaleString()}
                </strong>
                <span>人</span>
              </span>

              <span
                title="累计讲义与考公笔记转存次数"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FB7299]/10 border border-[#FB7299]/25 text-[#D63C6B] font-medium"
              >
                <Cloud className="w-3 h-3 text-[#FB7299]" />
                <span>历史转存</span>
                <strong className="font-mono font-bold text-[#18191C]">
                  {siteStats.totalTransfers.toLocaleString()}
                </strong>
                <span>次</span>
              </span>

              <span
                title="站点历史累计流量消耗量"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 font-medium"
              >
                <Activity className="w-3 h-3 text-indigo-500" />
                <span>历史流量</span>
                <strong className="font-mono font-bold text-indigo-900">
                  {formatBytes(siteStats.totalTrafficBytes)}
                </strong>
              </span>

              {isAdmin && (
                <Link
                  to="/admin#announcement"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-white border border-[#E3E5E7] hover:border-[#FB7299] text-[#61666D] hover:text-[#FB7299] font-medium transition-colors"
                  title="前往后台修改公告内容"
                >
                  <Pencil className="w-3 h-3" />
                  <span className="hidden sm:inline">编辑公告</span>
                </Link>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
