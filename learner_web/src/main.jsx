import React from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter, Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { BookOpen, History, LogOut, Mic } from 'lucide-react';
import { AuthProvider, useAuth } from './auth/AuthContext.jsx';
import LoginPage from './pages/LoginPage.jsx';
import HomePage from './pages/HomePage.jsx';
import CoursePage from './pages/CoursePage.jsx';
import LessonPage from './pages/LessonPage.jsx';
import PracticePage from './pages/PracticePage.jsx';
import HistoryPage from './pages/HistoryPage.jsx';
import HistoryDetailPage from './pages/HistoryDetailPage.jsx';
import AgentPage from './pages/AgentPage.jsx';
import './styles.css';

const TABS = [
  { to: '/', label: '课程', icon: BookOpen, end: true },
  { to: '/agent', label: '陪练', icon: Mic, end: false },
  { to: '/history', label: '记录', icon: History, end: false },
];

function RequireAuth({ children }) {
  const { ready, isAuthenticated } = useAuth();
  const location = useLocation();
  if (!ready) return <div className="boot">加载中…</div>;
  if (!isAuthenticated) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return children;
}

function TabBar() {
  const { user, logout } = useAuth();
  const location = useLocation();
  // 陪练页全屏聊天，底部留白不如把空间给对话。
  if (location.pathname.startsWith('/agent') || location.pathname === '/login') return null;

  return (
    <nav className="tab-bar">
      {TABS.map(({ to, label, icon: Icon, end }) => (
        <NavLink key={to} to={to} end={end} className={({ isActive }) => (isActive ? 'tab active' : 'tab')}>
          <Icon size={20} />
          <span>{label}</span>
        </NavLink>
      ))}
      <button type="button" className="tab" onClick={logout} title={user?.username}>
        <LogOut size={20} />
        <span>退出</span>
      </button>
    </nav>
  );
}

function App() {
  return (
    <HashRouter>
      <AuthProvider>
        <div className="app">
          <main className="app-main">
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route
                path="/"
                element={
                  <RequireAuth>
                    <HomePage />
                  </RequireAuth>
                }
              />
              <Route
                path="/course/:courseId"
                element={
                  <RequireAuth>
                    <CoursePage />
                  </RequireAuth>
                }
              />
              <Route
                path="/lesson/:lessonId"
                element={
                  <RequireAuth>
                    <LessonPage />
                  </RequireAuth>
                }
              />
              <Route
                path="/practice/:corpusId"
                element={
                  <RequireAuth>
                    <PracticePage />
                  </RequireAuth>
                }
              />
              <Route
                path="/history"
                element={
                  <RequireAuth>
                    <HistoryPage />
                  </RequireAuth>
                }
              />
              <Route
                path="/history/:recordId"
                element={
                  <RequireAuth>
                    <HistoryDetailPage />
                  </RequireAuth>
                }
              />
              <Route
                path="/agent"
                element={
                  <RequireAuth>
                    <AgentPage />
                  </RequireAuth>
                }
              />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </main>
          <TabBar />
        </div>
      </AuthProvider>
    </HashRouter>
  );
}

// 刻意不套 StrictMode：它在开发模式下会把 effect 跑两遍，而这里的 effect 会
// 建立 WebSocket 会话、申请麦克风——重复执行会出现"连上又断开再连上"，
// 服务端会多出一条空会话并重复播报问候语。
createRoot(document.getElementById('root')).render(<App />);
