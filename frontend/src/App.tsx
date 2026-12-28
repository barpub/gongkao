import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppProvider } from './context/AppContext';
import { Navbar } from './components/Navbar';
import { SiteAnnouncementBar } from './components/SiteAnnouncementBar';
import { LoginModal } from './components/LoginModal';
import { HomePage } from './pages/HomePage';
import { PapersPage } from './pages/PapersPage';
import { PlayerPage } from './pages/PlayerPage';
import { ProfilePage } from './pages/ProfilePage';
import { WrongbookPage } from './pages/WrongbookPage';
import { AdminPage } from './pages/AdminPage';

export const App: React.FC = () => {
  return (
    <BrowserRouter>
      <AppProvider>
        <div className="min-h-screen flex flex-col bg-[#F6F7F8] text-[#18191C]">
          <Navbar />
          <SiteAnnouncementBar />
          <div className="flex-1">
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/watch/:courseId" element={<PlayerPage />} />
              <Route path="/papers" element={<PapersPage />} />
              <Route path="/profile" element={<ProfilePage />} />
              <Route path="/wrongbook" element={<WrongbookPage />} />
              <Route path="/admin" element={<AdminPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </div>
          <LoginModal />
        </div>
      </AppProvider>
    </BrowserRouter>
  );
};

export default App;
