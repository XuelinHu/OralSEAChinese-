// 管理后台的接口层：统一带 Bearer token，401 直接踢回登录页。

const TOKEN_KEY = 'oralsea.admin.token';
const USER_KEY = 'oralsea.admin.user';

export const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL || `${window.location.protocol}//${window.location.hostname}:8021`
).replace(/\/+$/, '');

let unauthorizedHandler = null;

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

export async function request(path, options = {}) {
  const { method = 'GET', body, form, auth = true } = options;
  const headers = {};
  if (auth) {
    const token = getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  let payload;
  if (form) {
    payload = form;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, { method, headers, body: payload });
  } catch {
    throw new ApiError('网络连接失败，请确认后端 8021 是否在运行', 0);
  }

  if (response.status === 401) {
    if (auth) {
      clearSession();
      unauthorizedHandler?.();
    }
    throw new ApiError(await readError(response, '登录状态已失效'), 401);
  }
  if (response.status === 403) {
    throw new ApiError(await readError(response, '当前账号没有管理员权限'), 403);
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

/** 补全 /uploads/... 为完整地址，供 <audio>/<img> 直接引用。 */
export function assetUrl(path) {
  if (!path) return '';
  if (/^(https?:|data:|blob:)/.test(path)) return path;
  return `${API_BASE_URL}${path.startsWith('/') ? '' : '/'}${path}`;
}

// ------------------------------------------------------------------ 接口

export const authApi = {
  login: (payload) => request('/api/v1/auth/login', { method: 'POST', body: payload, auth: false }),
  me: () => request('/api/v1/auth/me'),
};

export const corpusApi = {
  list: ({ type, lessonId } = {}) => {
    const params = new URLSearchParams();
    if (type && type !== 'all') params.set('type', type);
    if (lessonId) params.set('lessonId', lessonId);
    const query = params.toString();
    return request(`/api/v1/admin/corpus${query ? `?${query}` : ''}`);
  },
  create: (payload) => request('/api/v1/admin/corpus', { method: 'POST', body: payload }),
  update: (id, payload) => request(`/api/v1/admin/corpus/${id}`, { method: 'PUT', body: payload }),
  remove: (id) => request(`/api/v1/admin/corpus/${id}`, { method: 'DELETE' }),
};

export const courseApi = {
  list: () => request('/api/v1/admin/courses'),
  create: (payload) => request('/api/v1/admin/courses', { method: 'POST', body: payload }),
  update: (id, payload) => request(`/api/v1/admin/courses/${id}`, { method: 'PUT', body: payload }),
  remove: (id) => request(`/api/v1/admin/courses/${id}`, { method: 'DELETE' }),
  lessons: (courseId) => request(`/api/v1/admin/courses/${courseId}/lessons`),
  createLesson: (payload) => request('/api/v1/admin/lessons', { method: 'POST', body: payload }),
  updateLesson: (id, payload) => request(`/api/v1/admin/lessons/${id}`, { method: 'PUT', body: payload }),
  removeLesson: (id) => request(`/api/v1/admin/lessons/${id}`, { method: 'DELETE' }),
};

export const standardAudioApi = {
  list: (corpusId) => request(`/api/v1/admin/corpus/${corpusId}/standard-audio`),
  generate: (corpusId, { engine, text } = {}) =>
    request(`/api/v1/admin/corpus/${corpusId}/standard-audio`, { method: 'POST', body: { engine, text } }),
  upload: (corpusId, file, extra = {}) => {
    const form = new FormData();
    form.append('audio', file);
    if (extra.durationMs) form.append('durationMs', String(extra.durationMs));
    if (extra.sampleRate) form.append('sampleRate', String(extra.sampleRate));
    return request(`/api/v1/admin/corpus/${corpusId}/standard-audio/upload`, { method: 'POST', form });
  },
};

export const scoreApi = {
  list: (limit = 30) => request(`/api/v1/admin/practice-scores?limit=${limit}`),
  detail: (id) => request(`/api/v1/admin/practice-scores/${id}`),
  annotations: (practiceRecordId) =>
    request(`/api/v1/admin/annotations?practiceRecordId=${encodeURIComponent(practiceRecordId)}`),
  createAnnotation: (payload) => request('/api/v1/admin/annotations', { method: 'POST', body: payload }),
  updateAnnotation: (id, payload) => request(`/api/v1/admin/annotations/${id}`, { method: 'PUT', body: payload }),
  removeAnnotation: (id) => request(`/api/v1/admin/annotations/${id}`, { method: 'DELETE' }),
};

export const userApi = {
  list: () => request('/api/v1/admin/users'),
  create: (payload) => request('/api/v1/admin/users', { method: 'POST', body: payload }),
  update: (id, payload) => request(`/api/v1/admin/users/${id}`, { method: 'PUT', body: payload }),
  remove: (id) => request(`/api/v1/admin/users/${id}`, { method: 'DELETE' }),
};

export const agentApi = {
  sessions: (limit = 50) => request(`/api/v1/admin/agent-sessions?limit=${limit}`),
  session: (id) => request(`/api/v1/admin/agent-sessions/${id}`),
};

export const modelApi = {
  versions: () => request('/api/v1/admin/models'),
  runtime: () => request('/api/v1/admin/models/status'),
  train: (payload) => request('/api/v1/admin/models/train', { method: 'POST', body: payload }),
};
