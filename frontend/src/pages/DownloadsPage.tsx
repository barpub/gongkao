import React, { useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Monitor,
  Smartphone,
  Terminal,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { formatBytes } from '../services/api';
import type { ClientDownload } from '../types';

interface PackageMeta {
  title: string;
  badge?: string;
  subtitle: string;
  description: string;
  icon: 'android' | 'linux';
  installCmd?: string;
}

function getPackageMeta(pkg: ClientDownload): PackageMeta {
  if (pkg.platform === 'android-arm64') {
    return {
      title: 'Android 手机与平板',
      badge: '推荐',
      subtitle: 'ARM 64 位 · APK',
      description: '适用于绝大多数主流安卓手机与平板设备，原生播放器与刷题同步更流畅。',
      icon: 'android',
    };
  }
  if (pkg.platform === 'android-arm') {
    return {
      title: 'Android 旧设备兼容版',
      subtitle: 'ARM 32 位 · APK',
      description: '适用于早期 32 位处理器安卓设备；如不确定机型，优先安装上方 64 位版本。',
      icon: 'android',
    };
  }
  return {
    title: 'Linux 桌面版',
    subtitle: 'Debian / Ubuntu · x64 · DEB',
    description: '适用于 Ubuntu、Debian 等 x86_64 桌面发行版，大屏分栏听课刷题。',
    icon: 'linux',
    installCmd: 'sudo apt install ./kaogong-linux-amd64.deb',
  };
}

export const DownloadsPage: React.FC = () => {
  const { downloads } = useApp();
  const addressRef = useRef<HTMLInputElement>(null);
  const [copiedOrigin, setCopiedOrigin] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const origin = window.location.origin;
  const isAndroid = /Android/i.test(navigator.userAgent);

  const copyText = async (value: string, onSuccess: () => void, fallbackSelect?: boolean) => {
    try {
      await navigator.clipboard.writeText(value);
      onSuccess();
    } catch {
      if (fallbackSelect) addressRef.current?.select();
    }
  };

  return (
    <main className="max-w-[1160px] mx-auto px-3 sm:px-6 py-6 sm:py-8 space-y-6">
      {/* Hero Banner */}
      <section className="rounded-2xl bg-gradient-to-r from-[#FFF3F7] via-white to-[#EEF9FF] border border-[#E3E5E7] p-6 sm:p-8 shadow-2xs">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-5">
          <div className="space-y-2.5 max-w-2xl">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#FB7299]/12 text-[#FB7299] text-xs font-semibold">
              <Download className="w-3.5 h-3.5" />
              <span>官方客户端 · 多端同步</span>
            </span>
            <h1 className="text-2xl sm:text-3xl font-bold text-[#18191C] tracking-tight">
              公考智学站客户端下载
            </h1>
            <p className="text-sm text-[#61666D] leading-relaxed">
              支持 Android 手机/平板与 Linux 桌面端。登录同一账号后，观看进度、真题作答、错题本与考公笔记自动与网页端实时同步。
            </p>
          </div>

          <div className="w-full md:w-80 shrink-0 rounded-xl bg-white/90 border border-[#E3E5E7] p-4 space-y-2.5">
            <div className="text-xs font-semibold text-[#18191C]">首次打开客户端需填写本站地址</div>
            <div className="flex items-center gap-2 rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-3 py-2">
              <input
                ref={addressRef}
                readOnly
                aria-label="本站地址"
                value={origin}
                onFocus={(e) => e.currentTarget.select()}
                className="flex-1 min-w-0 bg-transparent font-mono text-xs text-[#18191C] outline-none"
              />
              <button
                type="button"
                onClick={() =>
                  copyText(
                    origin,
                    () => {
                      setCopiedOrigin(true);
                      window.setTimeout(() => setCopiedOrigin(false), 2000);
                    },
                    true,
                  )
                }
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#0077A8] hover:text-[#005E86] shrink-0"
              >
                {copiedOrigin ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedOrigin ? '已复制' : '复制'}</span>
              </button>
            </div>
            {isAndroid && (
              <a
                href={`kaogong://connect?origin=${encodeURIComponent(origin)}`}
                className="flex items-center justify-center gap-1.5 w-full py-2 rounded-lg bg-[#00AEEC]/10 text-[#0077A8] hover:bg-[#00AEEC]/15 text-xs font-semibold transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>已安装，直接唤起客户端连接本站</span>
              </a>
            )}
          </div>
        </div>
      </section>

      {/* Download Package Cards */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-[#18191C]">选择对应平台安装包</h2>
          <span className="text-xs text-[#9499A0]">共 {downloads.length} 个可用安装包</span>
        </div>

        {downloads.length === 0 ? (
          <div className="rounded-2xl bg-white border border-[#E3E5E7] p-10 text-center text-sm text-[#61666D]">
            当前服务器暂未上传客户端安装包，请稍后再试或联系管理员。
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {downloads.map((pkg) => {
              const meta = getPackageMeta(pkg);
              const fileName = pkg.url.split('/').at(-1) || '';
              return (
                <div
                  key={pkg.platform}
                  className="flex flex-col justify-between rounded-2xl bg-white border border-[#E3E5E7] hover:border-[#00AEEC]/60 hover:shadow-sm transition-all p-5 space-y-4"
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="w-11 h-11 rounded-xl bg-[#00AEEC]/10 text-[#0077A8] flex items-center justify-center shrink-0">
                        {meta.icon === 'linux' ? (
                          <Monitor className="w-5 h-5" />
                        ) : (
                          <Smartphone className="w-5 h-5" />
                        )}
                      </div>
                      {meta.badge && (
                        <span className="px-2.5 py-0.5 rounded-full bg-[#FB7299]/12 text-[#FB7299] text-[11px] font-semibold">
                          {meta.badge}
                        </span>
                      )}
                    </div>

                    <div>
                      <h3 className="text-base font-bold text-[#18191C]">{meta.title}</h3>
                      <p className="text-xs text-[#0077A8] font-medium mt-0.5">
                        {meta.subtitle} · {formatBytes(pkg.size)}
                      </p>
                    </div>

                    <p className="text-xs text-[#61666D] leading-relaxed">{meta.description}</p>

                    {meta.installCmd && (
                      <div className="rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] px-2.5 py-2 flex items-center gap-2">
                        <Terminal className="w-3.5 h-3.5 text-[#61666D] shrink-0" />
                        <code className="text-[11px] text-[#18191C] truncate flex-1">{meta.installCmd}</code>
                        <button
                          type="button"
                          onClick={() =>
                            copyText(meta.installCmd!, () => {
                              setCopiedCmd(true);
                              window.setTimeout(() => setCopiedCmd(false), 2000);
                            })
                          }
                          className="text-[11px] font-semibold text-[#0077A8] hover:underline shrink-0"
                        >
                          {copiedCmd ? '已复制' : '复制'}
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="space-y-2 pt-2 border-t border-[#F1F2F3]">
                    <a
                      href={pkg.url}
                      download
                      className="flex items-center justify-center gap-2 w-full py-2.5 rounded-xl bg-[#FB7299] hover:opacity-90 text-white text-sm font-semibold transition-opacity shadow-2xs"
                    >
                      <Download className="w-4 h-4" />
                      <span>立即下载</span>
                    </a>
                    {fileName && (
                      <div className="text-[11px] text-[#9499A0] text-center font-mono truncate" title={fileName}>
                        {fileName}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Quick Start Steps */}
      <section className="rounded-2xl bg-white border border-[#E3E5E7] p-5 sm:p-6">
        <h2 className="text-sm font-bold text-[#18191C] mb-4">三步完成安装与同步</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs text-[#61666D]">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-[#FB7299] shrink-0 mt-0.5" />
            <div>
              <strong className="block text-[#18191C] mb-0.5">1. 下载并安装客户端</strong>
              安卓手机请直接安装 APK（若系统提示未知来源，请允许安装）；Linux 用户使用 `apt install` 安装 DEB 包。
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-[#00AEEC] shrink-0 mt-0.5" />
            <div>
              <strong className="block text-[#18191C] mb-0.5">2. 填入本站地址</strong>
              首次启动时粘贴上方本站地址 <code className="text-[#18191C]">{origin}</code> 完成连接。
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
            <div>
              <strong className="block text-[#18191C] mb-0.5">3. 登录账号自动同步</strong>
              使用与网页端相同的账号登录，听课记录、题目作答、错题本与考公笔记自动保持一致。
            </div>
          </div>
        </div>
      </section>
    </main>
  );
};

export default DownloadsPage;
