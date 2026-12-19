import React, { useCallback, useEffect, useState } from 'react';
import { Eye, EyeOff, RefreshCw, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { api } from '../services/api';

export const LoginModal: React.FC = () => {
  const { loginModalOpen, closeLoginModal, loginWithPassword, registerWithPassword, showToast } = useApp();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [nickname, setNickname] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);

  const [captchaId, setCaptchaId] = useState('');
  const [captchaSvg, setCaptchaSvg] = useState('');
  const [captchaCode, setCaptchaCode] = useState('');
  const [loadingCaptcha, setLoadingCaptcha] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const loadCaptcha = useCallback(async () => {
    setLoadingCaptcha(true);
    try {
      const res = await api.getCaptcha();
      setCaptchaId(res.captchaId);
      setCaptchaSvg(res.svgDataUrl);
      setCaptchaCode('');
    } catch (e) {
      showToast((e as Error).message || '加载图形验证码失败');
    } finally {
      setLoadingCaptcha(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (loginModalOpen) {
      void loadCaptcha();
    }
  }, [loginModalOpen, mode, loadCaptcha]);

  if (!loginModalOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const u = username.trim();
    if (u.length < 3) {
      showToast('请输入至少 3 位账号（支持字母、数字、下划线或手机号）');
      return;
    }
    if (!password) {
      showToast('请输入密码');
      return;
    }
    if (mode === 'register') {
      if (password.length < 6) {
        showToast('密码长度至少为 6 位');
        return;
      }
      if (password !== confirmPassword) {
        showToast('两次输入的密码不一致');
        return;
      }
    }
    if (!captchaId || captchaCode.trim().length < 4) {
      showToast('请输入 4 位图形验证码');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'login') {
        await loginWithPassword({
          username: u,
          password,
          captchaId,
          captchaCode: captchaCode.trim(),
        });
      } else {
        await registerWithPassword({
          username: u,
          password,
          nickname: nickname.trim() || undefined,
          captchaId,
          captchaCode: captchaCode.trim(),
        });
      }
      setPassword('');
      setConfirmPassword('');
      setCaptchaCode('');
    } catch (err) {
      showToast((err as Error).message);
      // 图形验证码为一次性使用，失败后自动刷新
      void loadCaptcha();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={closeLoginModal}
    >
      <div
        className="w-full max-w-sm rounded-2xl bg-white border border-[#E3E5E7] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-1 w-full bg-gradient-to-r from-[#FB7299] to-[#00AEEC]" />
        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="font-bold text-base flex items-center gap-2">
              <span className="text-[#FB7299]">公考智学站</span>
              <span className="text-xs font-normal text-[#61666D]">账号密码登录</span>
            </div>
            <button type="button" onClick={closeLoginModal} className="text-[#9499A0] hover:text-[#18191C] p-1">
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* 登录 / 注册 切换 */}
          <div className="grid grid-cols-2 p-1 rounded-xl bg-[#F1F2F3] text-xs font-semibold">
            <button
              type="button"
              onClick={() => setMode('login')}
              className={`py-1.5 rounded-lg transition-colors ${
                mode === 'login' ? 'bg-white text-[#FB7299] shadow-2xs' : 'text-[#61666D] hover:text-[#18191C]'
              }`}
            >
              账号登录
            </button>
            <button
              type="button"
              onClick={() => setMode('register')}
              className={`py-1.5 rounded-lg transition-colors ${
                mode === 'register' ? 'bg-white text-[#00AEEC] shadow-2xs' : 'text-[#61666D] hover:text-[#18191C]'
              }`}
            >
              注册新账号
            </button>
          </div>

          <div className="space-y-2.5 text-xs">
            <input
              type="text"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={mode === 'login' ? '请输入账号（用户名或手机号）' : '设置账号（3~32位字母/数字/下划线或手机号）'}
              className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] focus:border-[#00AEEC] focus:bg-white px-3 py-2.5 outline-none"
            />

            {mode === 'register' && (
              <input
                type="text"
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                placeholder="设置昵称（选填，默认与账号相同）"
                className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] focus:border-[#00AEEC] focus:bg-white px-3 py-2.5 outline-none"
              />
            )}

            <div className="relative">
              <input
                type={showPwd ? 'text' : 'password'}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'login' ? '请输入密码' : '设置密码（至少 6 位）'}
                className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] focus:border-[#00AEEC] focus:bg-white pl-3 pr-9 py-2.5 outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPwd((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#9499A0] hover:text-[#18191C]"
                tabIndex={-1}
                aria-label="切换密码可见"
              >
                {showPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>

            {mode === 'register' && (
              <input
                type={showPwd ? 'text' : 'password'}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="请再次确认密码"
                className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] focus:border-[#00AEEC] focus:bg-white px-3 py-2.5 outline-none"
              />
            )}

            {/* 图形验证码 */}
            <div className="flex items-center gap-2">
              <input
                type="text"
                maxLength={4}
                value={captchaCode}
                onChange={(e) => setCaptchaCode(e.target.value.toUpperCase())}
                placeholder="输入右侧 4 位验证码"
                className="flex-1 min-w-0 rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] focus:border-[#00AEEC] focus:bg-white px-3 py-2.5 outline-none font-mono tracking-widest uppercase"
              />
              <button
                type="button"
                onClick={() => void loadCaptcha()}
                disabled={loadingCaptcha}
                title="点击刷新图形验证码"
                className="relative h-[42px] w-[120px] shrink-0 rounded-lg border border-[#E3E5E7] hover:border-[#00AEEC] bg-[#F6F7F8] overflow-hidden flex items-center justify-center"
              >
                {captchaSvg ? (
                  <img src={captchaSvg} alt="图形验证码" className="w-full h-full object-cover select-none" />
                ) : (
                  <RefreshCw className="w-4 h-4 text-[#9499A0] animate-spin" />
                )}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className={`w-full py-2.5 rounded-xl hover:opacity-90 disabled:opacity-60 text-white text-sm font-bold shadow-xs transition-opacity ${
              mode === 'login' ? 'bg-[#FB7299]' : 'bg-[#00AEEC]'
            }`}
          >
            {submitting
              ? mode === 'login'
                ? '登录中...'
                : '注册中...'
              : mode === 'login'
                ? '登录并同步我的记录'
                : '注册并自动登录'}
          </button>

          <div className="text-center text-[11px] text-[#9499A0]">
            无需手机短信验证 · 仅保存个人观看进度、错题与考公笔记，无需授权个人网盘
          </div>
        </form>
      </div>
    </div>
  );
};
