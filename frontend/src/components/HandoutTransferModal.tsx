import React from 'react';
import { X, ExternalLink, Download } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { CLOUD_PROVIDER_META, type CloudProvider } from '../types';

interface HandoutTransferModalProps {
  open: boolean;
  fileName: string;
  providers?: CloudProvider[];
  onClose: () => void;
  onSelectProvider: (provider: CloudProvider | 'local') => void;
}

export const HandoutTransferModal: React.FC<HandoutTransferModalProps> = ({
  open,
  fileName,
  providers,
  onClose,
  onSelectProvider,
}) => {
  const { configuredProviders } = useApp();
  if (!open) return null;

  const driveList = providers && providers.length > 0 ? providers : configuredProviders;

  return (
    <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-2xl bg-white border border-[#E3E5E7] shadow-2xl overflow-hidden text-xs">
        <div className="h-1 w-full bg-gradient-to-r from-[#FB7299] to-[#00AEEC]" />
        <div className="p-5 space-y-4">
          <div className="flex items-center justify-between">
            <span className="font-bold text-sm text-[#18191C]">选择讲义转存目标网盘</span>
            <button onClick={onClose} className="text-[#9499A0] hover:text-[#18191C] p-1">
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-3 rounded-xl bg-[#F6F7F8] border border-[#E3E5E7] space-y-1">
            <div className="font-semibold text-[#18191C] truncate">{fileName}</div>
            <div className="text-[#61666D] leading-relaxed">
              转存可以转化为网盘返利用于网站服务器开销，请积极保存。配合讲义使用更方便，学习效率更高。
            </div>
          </div>

          <div className="space-y-1.5">
            {driveList.map((p) => {
              const meta = CLOUD_PROVIDER_META[p];
              return (
                <button
                  key={p}
                  onClick={() => onSelectProvider(p)}
                  className="w-full px-3 py-2.5 rounded-xl bg-[#F6F7F8] hover:border-[#00AEEC] border border-[#E3E5E7] flex items-center justify-between transition-colors"
                >
                  <span className="inline-flex items-center gap-2 font-semibold text-[#18191C]">
                    <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: meta.color }} />
                    {meta.label}
                  </span>
                  <span className="text-[#FB7299] font-semibold inline-flex items-center gap-1">
                    一键转存 <ExternalLink className="w-3.5 h-3.5" />
                  </span>
                </button>
              );
            })}
            <button
              onClick={() => onSelectProvider('local')}
              className="w-full px-3 py-2.5 rounded-xl bg-[#F6F7F8] hover:border-[#FB7299] border border-[#E3E5E7] flex items-center justify-between transition-colors"
            >
              <span className="inline-flex items-center gap-2 font-semibold text-[#18191C]">
                <Download className="w-3.5 h-3.5 text-[#FB7299]" />
                直接下载本地讲义
              </span>
              <span className="text-[#00AEEC] font-semibold">立即下载</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
