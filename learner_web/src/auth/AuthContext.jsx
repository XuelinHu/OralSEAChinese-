import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  authApi,
  clearSession,
  getStoredUser,
  getToken,
  setSession,
  setUnauthorizedHandler,
} from '../api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [token, setToken] = useState(() => getToken());
  const [user, setUser] = useState(() => getStoredUser());
  // 首屏要先用本地 token 换一次 /me：token 可能已过期或被管理员禁用。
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
    // 只在 token 变化时校验，避免每次渲染都打一次 /me。
  }, [token, logout]);

  const login = useCallback(async (username, password) => {
    const data = await authApi.login({ username, password });
    setSession(data.token, data.user);
    setToken(data.token);
    setUser(data.user);
    return data.user;
  }, []);

  const register = useCallback(async (payload) => {
    const data = await authApi.register(payload);
    setSession(data.token, data.user);
    setToken(data.token);
    setUser(data.user);
    return data.user;
  }, []);

  const value = useMemo(
    () => ({ token, user, ready, login, register, logout, isAuthenticated: Boolean(token && user) }),
    [token, user, ready, login, register, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth 必须在 AuthProvider 内使用');
  return context;
}
