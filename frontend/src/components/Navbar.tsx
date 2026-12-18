import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Search, Radio } from 'lucide-react';
import { useApp } from '../context/AppContext';

export const Navbar: React.FC = () => {
  const { user, isAdmin, sseConnected, wrongCount, openLoginModal } = useApp();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchText, setSearchText] = useState('');

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchText.trim();
    navigate(q ? `/?q=${encodeURIComponent(q)}` : '/');
  };

  const navItemClass = (active: boolean) =>
    active
      ? 'text-[#FB7299] font-semibold border-b-2 border-[#FB7299] py-4 transition-colors'
      : 'text-[#61666D] hover:text-[#FB7299] py-4 border-b-2 border-transparent transition-colors';

  return (
    <header className="sticky top-0 z-30 bg-white border-b border-[#E3E5E7] shadow-xs">
      <div className="max-w-[1460px] mx-auto px-3 sm:px-6 h-14 flex items-center justify-between gap-3">
        {/* Left: Bilibili-style Cute TV Brand + Nav */}
        <div className="flex items-center gap-5 min-w-0">
          <Link to="/" className="flex items-center gap-2 shrink-0">
            <svg className="w-8 h-8 shrink-0" viewBox="0 0 36 36" fill="none">
              <path d="M11 6L15 10M25 6L21 10" stroke="#FB7299" strokeWidth="2.4" strokeLinecap="round" />
              <rect x="4" y="10" width="28" height="20" rx="6" stroke="#FB7299" strokeWidth="2.4" fill="rgba(251,114,153,0.1)" />
              <path d="M14 17V23M22 17V23" stroke="#FB7299" strokeWidth="2.6" strokeLinecap="round" />
              <path d="M16 25.5C17 26.5 19 26.5 20 25.5" stroke="#FB7299" strokeWidth="2" strokeLinecap="round" />
            </svg>
            <div className="font-bold text-sm tracking-tight flex items-center gap-1.5 text-[#18191C]">
              <span>公考智学站</span>
            </div>
          </Link>

          <nav className="hidden md:flex items-center gap-5 text-xs font-medium">
            <Link
              to="/"
              className={navItemClass(location.pathname === '/' && !location.search.includes('tab='))}
            >
              首页
            </Link>
            <Link to="/watch/c1" className={navItemClass(location.pathname.startsWith('/watch'))}>
              播放页
            </Link>
            <Link
              to="/?tab=真题区"
              className={navItemClass(location.pathname === '/papers' || decodeURIComponent(location.search).includes('tab=真题区'))}
            >
              真题区
            </Link>
            <Link
              to="/?tab=讲义区"
              className={navItemClass(decodeURIComponent(location.search).includes('tab=讲义区'))}
            >
              讲义区
            </Link>
            <Link to="/wrongbook" className={`${navItemClass(location.pathname === '/wrongbook')} flex items-center gap-1`}>
              <span>错题本</span>
              {wrongCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-[#FB7299]/15 text-[#FB7299] text-[11px] font-semibold">
                  {wrongCount}
                </span>
              )}
            </Link>
            <Link to="/profile" className={navItemClass(location.pathname === '/profile')}>
              我的
            </Link>
            {isAdmin && (
              <Link to="/admin" className={navItemClass(location.pathname === '/admin')}>
                网盘管理后台
              </Link>
            )}
          </nav>
        </div>

        {/* Center: Search */}
        <form
          onSubmit={handleSearch}
          className="hidden sm:flex flex-1 max-w-md items-center bg-[#F1F2F3] border border-transparent focus-within:border-[#00AEEC] focus-within:bg-white rounded-lg px-3 py-1.5 transition-colors"
        >
          <input
            type="text"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="搜索国考 / 省考 / 事业编课程、讲师或模块..."
            className="w-full bg-transparent text-xs text-[#18191C] placeholder-[#9499A0] outline-none"
          />
          <button type="submit" className="text-[#61666D] hover:text-[#00AEEC] pl-2 shrink-0" title="搜索">
            <Search className="w-4 h-4" />
          </button>
        </form>

        {/* Right: Live Share-Sync Status + User */}
        <div className="flex items-center gap-2.5 shrink-0 text-xs">
          <div
            title={sseConnected ? '已连接实时推送：网盘分享内容变化时自动刷新课程与视频' : '正在重连实时同步服务'}
            className={`hidden xl:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-medium ${
              sseConnected ? 'bg-emerald-50 text-emerald-600' : 'bg-amber-50 text-amber-600'
            }`}
          >
            <Radio className="w-3.5 h-3.5" />
            <span>{sseConnected ? '分享源实时同步' : '同步重连中'}</span>
          </div>

          {user ? (
            <Link to="/profile" className="flex items-center gap-2 hover:opacity-90">
              <div className="w-8 h-8 rounded-full bg-gradient-to-br from-[#FB7299] to-[#00AEEC] text-white text-xs font-bold flex items-center justify-center shadow-xs">
                {user.nickname.slice(0, 1)}
              </div>
              <span className="hidden lg:inline font-semibold text-[#18191C]">{user.nickname}</span>
            </Link>
          ) : (
            <button
              onClick={openLoginModal}
              className="px-3.5 py-1.5 rounded-lg bg-[#FB7299] hover:opacity-90 text-white font-semibold transition-opacity"
            >
              登录
            </button>
          )}
        </div>
      </div>

      {/* Mobile bottom-strip nav */}
      <div className="flex md:hidden items-center justify-around border-t border-[#E3E5E7] bg-white text-xs py-2">
        <Link to="/" className={location.pathname === '/' ? 'text-[#FB7299] font-semibold' : 'text-[#61666D]'}>
          首页
        </Link>
        <Link to="/watch/c1" className={location.pathname.startsWith('/watch') ? 'text-[#FB7299] font-semibold' : 'text-[#61666D]'}>
          播放页
        </Link>
        <Link to="/?tab=真题区" className={location.pathname === '/papers' || decodeURIComponent(location.search).includes('tab=真题区') ? 'text-[#FB7299] font-semibold' : 'text-[#61666D]'}>
          真题区
        </Link>
        <Link to="/?tab=讲义区" className={decodeURIComponent(location.search).includes('tab=讲义区') ? 'text-[#00AEEC] font-semibold' : 'text-[#61666D]'}>
          讲义区
        </Link>
        <Link to="/wrongbook" className={location.pathname === '/wrongbook' ? 'text-[#FB7299] font-semibold' : 'text-[#61666D]'}>
          错题本
        </Link>
        <Link to="/profile" className={location.pathname === '/profile' ? 'text-[#FB7299] font-semibold' : 'text-[#61666D]'}>
          我的
        </Link>
        {isAdmin && (
          <Link to="/admin" className={location.pathname === '/admin' ? 'text-[#FB7299] font-semibold' : 'text-[#61666D]'}>
            后台
          </Link>
        )}
      </div>
    </header>
  );
};
