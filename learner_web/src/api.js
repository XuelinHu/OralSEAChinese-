// 后端访问层：所有请求都在这里带上 Bearer token，401 统一踢回登录页。
//
// 默认地址取「当前页面的主机名 + 约定端口」，这样同一份代码在本机
// （127.0.0.1:4022）、手机走局域网（192.168.x.x:4022）都能直接用；
// 走 FRP 公网时用 VITE_API_BASE_URL / VITE_WS_URL 覆盖。

const TOKEN_KEY = 'oralsea.learner.token';
const USER_KEY = 'oralsea.learner.user';

function trimSlash(value) {
  return String(value || '').replace(/\/+$/, '');
}

function defaultApiBase() {
  const { protocol, hostname } = window.location;
  return `${protocol}//${hostname}:8021`;
}

function defaultWsUrl() {
  const { protocol, hostname } = window.location;
  const wsProtocol = protocol === 'https:' ? 'wss:' : 'ws:';
  return `${wsProtocol}//${hostname}:8022/ws/agent`;
}

export const API_BASE_URL = trimSlash(import.meta.env.VITE_API_BASE_URL) || defaultApiBase();
export const WS_URL = trimSlash(import.meta.env.VITE_WS_URL) || defaultWsUrl();

let unauthorizedHandler = null;

/** 注册 401 回调（AuthContext 用它在 token 失效时清状态并跳登录）。 */
export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = handler;
}

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function getStoredUser() {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function setSession(token, user) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  if (user) localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearSession() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

/**
 * 统一请求封装。
 * @param {string} path 以 / 开头的后端路径
 * @param {{method?: string, body?: any, form?: FormData, auth?: boolean, signal?: AbortSignal}} options
 */
export async function request(path, options = {}) {
  const { method = 'GET', body, form, auth = true, signal } = options;
  const headers = {};
  if (auth) {
    const token = getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  let payload;
  if (form) {
    // FormData 必须让浏览器自己补 multipart boundary，不能手动设 Content-Type。
    payload = form;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, { method, headers, body: payload, signal });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new ApiError('网络连接失败，请检查服务是否可用', 0);
  }

  if (response.status === 401) {
    if (auth) {
      clearSession();
      unauthorizedHandler?.();
    }
    throw new ApiError(await readError(response, '登录状态已失效，请重新登录'), 401);
  }

  if (!response.ok) {
    throw new ApiError(await readError(response, `请求失败（${response.status}）`), response.status);
  }

  if (response.status === 204) return null;
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

async function readError(response, fallback) {
  try {
    const data = await response.json();
    return data?.error || data?.detail || fallback;
  } catch {
    return fallback;
  }
}

/** 把后端返回的 /uploads/xxx 补成完整可播放地址。 */
export function assetUrl(path) {
  if (!path) return '';
  if (/^(https?:|data:|blob:)/.test(path)) return path;
  return `${API_BASE_URL}${path.startsWith('/') ? '' : '/'}${path}`;
}

// ------------------------------------------------------------------ 业务接口

export const authApi = {
  register: (payload) => request('/api/v1/auth/register', { method: 'POST', body: payload, auth: false }),
  login: (payload) => request('/api/v1/auth/login', { method: 'POST', body: payload, auth: false }),
  me: (signal) => request('/api/v1/auth/me', { signal }),
};

export const courseApi = {
  list: (signal) => request('/api/v1/courses', { auth: false, signal }),
  lessons: (courseId, signal) => request(`/api/v1/courses/${courseId}/lessons`, { auth: false, signal }),
};

export const corpusApi = {
  list: ({ type, lessonId } = {}, signal) => {
    const params = new URLSearchParams();
    if (type) params.set('type', type);
    if (lessonId) params.set('lessonId', lessonId);
    const query = params.toString();
    return request(`/api/v1/corpus${query ? `?${query}` : ''}`, { auth: false, signal });
  },
};

export const practiceApi = {
  history: (limit = 50, signal) => request(`/api/v1/practice/history?limit=${limit}`, { signal }),
  detail: (id, signal) => request(`/api/v1/practice/${id}`, { signal }),
  evaluate: ({ corpusItemId, blob, durationMs }) => {
    const form = new FormData();
    form.append('corpusItemId', corpusItemId);
    form.append('durationMs', String(Math.round(durationMs || 0)));
    const extension = blob.type.includes('mp4') ? 'mp4' : blob.type.includes('ogg') ? 'ogg' : 'webm';
    form.append('audio', blob, `recording.${extension}`);
    return request('/api/v1/practice/evaluate', { method: 'POST', form });
  },
};
