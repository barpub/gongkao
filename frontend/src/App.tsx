import React, { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppProvider } from './context/AppContext';
import { Navbar } from './components/Navbar';
import { SiteAnnouncementBar } from './components/SiteAnnouncementBar';
import { LoginModal } from './components/LoginModal';
import { HomePage } from './pages/HomePage';
const DownloadsPage = lazy(() => import('./pages/DownloadsPage').then(module => ({ default: module.DownloadsPage })));
const PapersPage = lazy(() => import('./pages/PapersPage').then(module => ({ default: module.PapersPage })));
const PlayerPage = lazy(() => import('./pages/PlayerPage').then(module => ({ default: module.PlayerPage })));
const ProfilePage = lazy(() => import('./pages/ProfilePage').then(module => ({ default: module.ProfilePage })));
const WrongbookPage = lazy(() => import('./pages/WrongbookPage').then(module => ({ default: module.WrongbookPage })));
const AdminPage = lazy(() => import('./pages/AdminPage').then(module => ({ default: module.AdminPage })));

export const App: React.FC = () => {
  return (
    <BrowserRouter>
      <AppProvider>
        <div className="min-h-screen flex flex-col bg-[#F6F7F8] text-[#18191C]">
          <Navbar />
          <SiteAnnouncementBar />
          <div className="flex-1">
            <Suspense fallback={<div role="status" className="p-8 text-center text-sm text-[#61666D]">加载中…</div>}>
              <Routes>
                <Route path="/" element={<HomePage />} />
                <Route path="/watch/:courseId" element={<PlayerPage />} />
                <Route path="/downloads" element={<DownloadsPage />} />
                <Route path="/papers" element={<PapersPage />} />
                <Route path="/profile" element={<ProfilePage />} />
                <Route path="/wrongbook" element={<WrongbookPage />} />
                <Route path="/admin" element={<AdminPage />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </div>
          <LoginModal />
        </div>
      </AppProvider>
    </BrowserRouter>
  );
};

export default App;
