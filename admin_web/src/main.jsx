import { createRoot } from 'react-dom/client';
import { HashRouter, Navigate, NavLink, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { Bot, Database, LogOut, Mic2, Server, Star, Users } from 'lucide-react';
import { AuthProvider, useAuth } from './auth/AuthContext.jsx';
import LoginPage from './pages/LoginPage.jsx';
import CorpusPage from './pages/CorpusPage.jsx';
import ScoresPage from './pages/ScoresPage.jsx';
import UsersPage from './pages/UsersPage.jsx';
import AgentSessionsPage from './pages/AgentSessionsPage.jsx';
import ModelsPage from './pages/ModelsPage.jsx';
import './styles.css';

const NAV = [
  { to: '/corpus', label: '语料库', icon: Database },
  { to: '/scores', label: '评分记录', icon: Star },
  { to: '/sessions', label: '陪练会话', icon: Bot },
  { to: '/users', label: '用户管理', icon: Users },
  { to: '/models', label: '模型任务', icon: Server },
];

function RequireAdmin({ children }) {
  const { ready, isAdmin } = useAuth();
  const location = useLocation();
  if (!ready) return <div className="boot">加载中…</div>;
  if (!isAdmin) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return children;
}

function Shell() {
  const { user, logout } = useAuth();
  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <Mic2 size={24} />
          <div>
            <strong>OralSEA Chinese</strong>
            <span>教学管理后台</span>
          </div>
        </div>
        <nav>
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} className={({ isActive }) => (isActive ? 'nav-active' : '')}>
              <Icon size={16} />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-user">
          <strong>{user?.displayName || user?.username}</strong>
          <span>管理员</span>
          <button type="button" onClick={logout}>
            <LogOut size={14} />
            退出登录
          </button>
        </div>
      </aside>
      <section className="workspace">
        <Outlet />
      </section>
    </main>
  );
}

function App() {
  return (
    <HashRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            element={
              <RequireAdmin>
                <Shell />
              </RequireAdmin>
            }
          >
            <Route path="/corpus" element={<CorpusPage />} />
            <Route path="/scores" element={<ScoresPage />} />
            <Route path="/sessions" element={<AgentSessionsPage />} />
            <Route path="/users" element={<UsersPage />} />
            <Route path="/models" element={<ModelsPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/corpus" replace />} />
        </Routes>
      </AuthProvider>
    </HashRouter>
  );
}

createRoot(document.getElementById('root')).render(<App />);
