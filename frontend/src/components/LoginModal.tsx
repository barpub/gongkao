import React, { useState } from 'react';
import { X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { api } from '../services/api';

export const LoginModal: React.FC = () => {
  const { loginModalOpen, closeLoginModal, loginWithCode, showToast } = useApp();
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(false);

  if (!loginModalOpen) return null;

  const handleSendCode = async () => {
    if (!phone.trim()) {
      showToast('请先输入 11 位手机号');
      return;
    }
    setSending(true);
    try {
      const res = await api.sendLoginCode(phone.trim());
      if (res.demoCode) {
        setCode(res.demoCode);
        showToast(`验证码已发送（本地演示码：${res.demoCode}）`);
      } else {
        showToast('验证码已发送，请注意查收短信');
      }
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      await loginWithCode(phone.trim(), code.trim());
      setCode('');
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-2xl bg-white border border-[#E3E5E7] shadow-2xl overflow-hidden">
        <div className="h-1 w-full bg-gradient-to-r from-[#FB7299] to-[#00AEEC]" />
        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="font-bold text-base flex items-center gap-2">
              <span className="text-[#FB7299]">公考智学站</span>
              <span className="text-xs font-normal text-[#61666D]">登录同步记录与笔记</span>
            </div>
            <button type="button" onClick={closeLoginModal} className="text-[#9499A0] hover:text-[#18191C] p-1">
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="space-y-2.5 text-xs">
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="请输入 11 位手机号"
              className="w-full rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] focus:border-[#00AEEC] focus:bg-white px-3 py-2.5 outline-none"
            />
            <div className="flex gap-2">
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="请输入 6 位验证码"
                className="flex-1 rounded-lg bg-[#F6F7F8] border border-[#E3E5E7] focus:border-[#00AEEC] focus:bg-white px-3 py-2.5 outline-none"
              />
              <button
                type="button"
                disabled={sending}
                onClick={handleSendCode}
                className="px-3 rounded-lg border border-[#E3E5E7] bg-[#F6F7F8] hover:border-[#00AEEC] disabled:opacity-50 text-[#00AEEC] font-medium shrink-0"
              >
                {sending ? '发送中...' : '获取验证码'}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 rounded-xl bg-[#FB7299] hover:opacity-90 disabled:opacity-60 text-white text-sm font-bold shadow-xs transition-opacity"
          >
            {loading ? '登录中...' : '登录并同步我的记录'}
          </button>

          <div className="text-center text-xs text-[#9499A0]">
            仅保存个人登录信息、观看进度与考公笔记，无需授权个人网盘
          </div>
        </form>
      </div>
    </div>
  );
};
