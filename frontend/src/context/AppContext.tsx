import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  api,
  getAuthToken,
  setAuthToken,
  setUnauthorizedHandler,
  subscribeShareEvents,
} from '../services/api';
import type {
  ClientDownload,
  CloudProvider,
  PublicSiteStats,
  ShareUpdatedEvent,
  SiteAnnouncement,
  UserProfile,
} from '../types';

type ShareListener = (ev: ShareUpdatedEvent) => void;
type ReconnectListener = () => void;

interface AppContextValue {
  user: UserProfile | null;
  isLoggedIn: boolean;
  isAdmin: boolean;
  sseConnected: boolean;
  wrongCount: number;
  configuredProviders: CloudProvider[];
  shareProviders: CloudProvider[];
  activeCloudProvider: CloudProvider;
  siteAnnouncement: SiteAnnouncement | null;
  siteStats: PublicSiteStats | null;
  downloads: ClientDownload[];
  refreshSiteOverview: () => Promise<void>;
  refreshCloudProviders: () => Promise<void>;
  subscribeShareUpdates: (listener: ShareListener) => () => void;
  subscribeSseReconnect: (listener: ReconnectListener) => () => void;
  refreshWrongCount: () => Promise<void>;
  refreshUser: () => Promise<void>;
  loginWithCode: (phone: string, code: string) => Promise<void>;
  loginWithPassword: (payload: { username: string; password: string; captchaId: string; captchaCode: string }) => Promise<void>;
  registerWithPassword: (payload: {
    username: string;
    password: string;
    nickname?: string;
    captchaId: string;
    captchaCode: string;
  }) => Promise<void>;
  logout: () => Promise<void>;
  updateUserProfile: (payload: Partial<Pick<UserProfile, 'nickname' | 'examGoal' | 'autoSync'>>) => Promise<void>;
  showToast: (msg: string) => void;
  openLoginModal: () => void;
  closeLoginModal: () => void;
  loginModalOpen: boolean;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [wrongCount, setWrongCount] = useState(0);
  const [configuredProviders, setConfiguredProviders] = useState<CloudProvider[]>(['baidu']);
  const [shareProviders, setShareProviders] = useState<CloudProvider[]>(['baidu']);
  const [activeCloudProvider, setActiveCloudProvider] = useState<CloudProvider>('baidu');
  const [siteAnnouncement, setSiteAnnouncement] = useState<SiteAnnouncement | null>(null);
  const [siteStats, setSiteStats] = useState<PublicSiteStats | null>(null);
  const [downloads, setDownloads] = useState<ClientDownload[]>([]);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [loginModalOpen, setLoginModalOpen] = useState(false);

  const shareListenersRef = useRef<Set<ShareListener>>(new Set());
  const reconnectListenersRef = useRef<Set<ReconnectListener>>(new Set());

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
  }, []);

  useEffect(() => {
    if (!toastMsg) return;
    const t = window.setTimeout(() => setToastMsg(null), 2800);
    return () => window.clearTimeout(t);
  }, [toastMsg]);

  const refreshSiteOverview = useCallback(async () => {
    try {
      const res = await api.getSiteOverview();
      setSiteAnnouncement(res.announcement);
      setSiteStats(res.stats);
      setDownloads(res.downloads ?? []);
    } catch {
      // keep previous state on transient network error
    }
  }, []);

  const refreshCloudProviders = useCallback(async () => {
    try {
      const res = await api.getCloudProviders();
      if (res.configuredProviders?.length) setConfiguredProviders(res.configuredProviders);
      if (res.shareProviders?.length) setShareProviders(res.shareProviders);
      if (res.activeProvider) setActiveCloudProvider(res.activeProvider);
    } catch {
      // keep safe default ['baidu']
    }
  }, []);

  const refreshWrongCount = useCallback(async () => {
    try {
      const { count } = await api.getWrongCount();
      setWrongCount(count);
    } catch {
      setWrongCount(0);
    }
  }, []);

  const refreshUser = useCallback(async () => {
    if (!getAuthToken()) {
      setUser(null);
      setIsAdmin(false);
      return;
    }
    try {
      const { user: u, isAdmin: adminFlag } = await api.getMe();
      setUser(u);
      setIsAdmin(Boolean(adminFlag));
    } catch {
      setUser(null);
      setIsAdmin(false);
    }
  }, []);

  // Global 401 handler: clear stale session state cleanly.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser(null);
      setIsAdmin(false);
      void refreshWrongCount();
      showToast('登录状态已过期，请重新登录');
    });
    return () => setUnauthorizedHandler(null);
  }, [refreshWrongCount, showToast]);

  useEffect(() => {
    void refreshUser();
    void refreshWrongCount();
    void refreshCloudProviders();
    void refreshSiteOverview();
    // Deduplicated unique visitor beacon per browser
    try {
      const key = 'kaogong_visitor_id';
      let vid = window.localStorage.getItem(key);
      if (!vid) {
        vid =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
        window.localStorage.setItem(key, vid);
      }
      void api
        .recordSiteVisit(vid)
        .then((res) => {
          if (res.stats) setSiteStats(res.stats);
        })
        .catch(() => {});
    } catch {
      void api.recordSiteVisit().catch(() => {});
    }
  }, [refreshUser, refreshWrongCount, refreshCloudProviders, refreshSiteOverview]);

  // Periodically refresh live online users, transfers, and traffic stats while tab is active
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) {
        void refreshSiteOverview();
      }
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [refreshSiteOverview]);

  // C1 + H5 + M3: Pub-sub delivery so every share_updated event fires once without re-trigger loops.
  useEffect(() => {
    return subscribeShareEvents(
      (ev) => {
        showToast(`网盘分享已实时更新：${ev.changeSummary}`);
        void refreshCloudProviders();
        for (const listener of shareListenersRef.current) {
          listener(ev);
        }
      },
      (connected) => {
        setSseConnected(connected);
        if (connected) void refreshSiteOverview();
      },
      () => {
        void refreshSiteOverview();
        for (const listener of reconnectListenersRef.current) {
          listener();
        }
      },
      (announcement) => {
        setSiteAnnouncement(announcement);
        void refreshSiteOverview();
      }
    );
  }, [showToast, refreshCloudProviders, refreshSiteOverview]);

  const subscribeShareUpdates = useCallback((listener: ShareListener) => {
    shareListenersRef.current.add(listener);
    return () => {
      shareListenersRef.current.delete(listener);
    };
  }, []);

  const subscribeSseReconnect = useCallback((listener: ReconnectListener) => {
    reconnectListenersRef.current.add(listener);
    return () => {
      reconnectListenersRef.current.delete(listener);
    };
  }, []);

  const loginWithCode = useCallback(
    async (phone: string, code: string) => {
      const { token, user: loggedUser, isAdmin: adminFlag } = await api.login(phone, code);
      setAuthToken(token);
      setUser(loggedUser);
      setIsAdmin(Boolean(adminFlag));
      setLoginModalOpen(false);
      await refreshWrongCount();
      showToast('登录成功，已同步你的观看记录与考公笔记');
    },
    [refreshWrongCount, showToast]
  );

  const loginWithPassword = useCallback(
    async (payload: { username: string; password: string; captchaId: string; captchaCode: string }) => {
      const { token, user: loggedUser, isAdmin: adminFlag } = await api.passwordLogin(payload);
      setAuthToken(token);
      setUser(loggedUser);
      setIsAdmin(Boolean(adminFlag));
      setLoginModalOpen(false);
      await refreshWrongCount();
      showToast(adminFlag ? '管理员登录成功' : '登录成功，已同步你的观看记录与考公笔记');
    },
    [refreshWrongCount, showToast]
  );

  const registerWithPassword = useCallback(
    async (payload: {
      username: string;
      password: string;
      nickname?: string;
      captchaId: string;
      captchaCode: string;
    }) => {
      const { token, user: loggedUser, isAdmin: adminFlag } = await api.registerAccount(payload);
      setAuthToken(token);
      setUser(loggedUser);
      setIsAdmin(Boolean(adminFlag));
      setLoginModalOpen(false);
      await refreshWrongCount();
      showToast('注册成功并已自动登录！');
    },
    [refreshWrongCount, showToast]
  );

  const logout = useCallback(async () => {
    try {
      if (getAuthToken()) await api.logout();
    } catch {
      // ignore network error on logout
    }
    setAuthToken(null);
    setUser(null);
    setIsAdmin(false);
    await refreshWrongCount();
    showToast('已退出登录');
  }, [refreshWrongCount, showToast]);

  const updateUserProfile = useCallback(
    async (payload: Partial<Pick<UserProfile, 'nickname' | 'examGoal' | 'autoSync'>>) => {
      const { user: updated } = await api.updateProfile(payload);
      setUser(updated);
      showToast('个人资料已保存');
    },
    [showToast]
  );

  return (
    <AppContext.Provider
      value={{
        user,
        isLoggedIn: Boolean(user),
        isAdmin,
        sseConnected,
        wrongCount,
        configuredProviders,
        shareProviders,
        activeCloudProvider,
        siteAnnouncement,
        siteStats,
        downloads,
        refreshSiteOverview,
        refreshCloudProviders,
        subscribeShareUpdates,
        subscribeSseReconnect,
        refreshWrongCount,
        refreshUser,
        loginWithCode,
        loginWithPassword,
        registerWithPassword,
        logout,
        updateUserProfile,
        showToast,
        openLoginModal: () => setLoginModalOpen(true),
        closeLoginModal: () => setLoginModalOpen(false),
        loginModalOpen,
      }}
    >
      {children}
      {toastMsg && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[#18191C] text-white text-xs font-medium shadow-xl border border-white/10">
          {toastMsg}
        </div>
      )}
    </AppContext.Provider>
  );
};

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
