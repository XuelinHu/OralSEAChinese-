import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { authApi, clearSession, getStoredUser, getToken, setSession, setUnauthorizedHandler } from '../api.js';

const AuthContext = createContext(null);

// 管理后台只认 admin：teacher 能看数据但不能改语料/用户，放进后台容易误操作。
const ADMIN_ROLE = 'admin';

export function AuthProvider({ children }) {
  const [token, setToken] = useState(() => getToken());
  const [user, setUser] = useState(() => getStoredUser());
  const [ready, setReady] = useState(false);

  const logout = useCallback(() => {
    clearSession();
    setToken('');
    setUser(null);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setToken('');
      setUser(null);
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!token) {
      setReady(true);
      return () => {
        cancelled = true;
      };
    }
    authApi
      .me()
      .then((data) => {
        if (cancelled) return;
        setUser(data.user);
        setSession(token, data.user);
      })
      .catch(() => {
        if (!cancelled) logout();
      })
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [token, logout]);

  const login = useCallback(async (username, password) => {
    const data = await authApi.login({ username, password });
    if (data.user?.role !== ADMIN_ROLE) {
      // 拿到 token 但不是管理员：不要留存，避免半登录状态。
      throw new Error('该账号不是管理员，无法进入管理后台');
    }
    setSession(data.token, data.user);
    setToken(data.token);
    setUser(data.user);
    return data.user;
  }, []);

  const value = useMemo(
    () => ({
      token,
      user,
      ready,
      login,
      logout,
      isAdmin: Boolean(token && user && user.role === ADMIN_ROLE),
    }),
    [token, user, ready, login, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth 必须在 AuthProvider 内使用');
  return context;
}
