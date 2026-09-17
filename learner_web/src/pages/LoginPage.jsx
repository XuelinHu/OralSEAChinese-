import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loader2, LogIn, UserPlus } from 'lucide-react';
import { useAuth } from '../auth/AuthContext.jsx';

export default function LoginPage() {
  const navigate = useNavigate();
  const { login, register } = useAuth();
  const [tab, setTab] = useState('login');
  const [form, setForm] = useState({
    username: '',
    password: '',
    displayName: '',
    country: 'Malaysia',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function update(key, value) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (tab === 'login') {
        await login(form.username.trim(), form.password);
      } else {
        await register({
          username: form.username.trim(),
          password: form.password,
          displayName: form.displayName.trim() || form.username.trim(),
          country: form.country.trim() || 'Malaysia',
        });
      }
      navigate('/', { replace: true });
    } catch (err) {
      setError(err.message || '操作失败，请重试');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-hero">
        <div className="auth-logo">海</div>
        <h1>中文口语陪练</h1>
        <p>跟着范读练发音，和 AI 老师小海自由对话</p>
      </div>

      <form className="auth-card" onSubmit={submit}>
        <div className="tabs">
          <button
            type="button"
            className={tab === 'login' ? 'tab-active' : ''}
            onClick={() => {
              setTab('login');
              setError('');
            }}
          >
            登录
          </button>
          <button
            type="button"
            className={tab === 'register' ? 'tab-active' : ''}
            onClick={() => {
              setTab('register');
              setError('');
            }}
          >
            注册
          </button>
        </div>

        <label className="field">
          <span>用户名</span>
          <input
            value={form.username}
            onChange={(event) => update('username', event.target.value)}
            placeholder="3-64 个字符"
            autoComplete="username"
            autoCapitalize="none"
            required
          />
        </label>

        <label className="field">
          <span>密码</span>
          <input
            type="password"
            value={form.password}
            onChange={(event) => update('password', event.target.value)}
            placeholder={tab === 'register' ? '至少 6 位' : '请输入密码'}
            autoComplete={tab === 'register' ? 'new-password' : 'current-password'}
            required
          />
        </label>

        {tab === 'register' && (
          <>
            <label className="field">
              <span>昵称（可选）</span>
              <input
                value={form.displayName}
                onChange={(event) => update('displayName', event.target.value)}
                placeholder="想让我怎么称呼你"
              />
            </label>
            <label className="field">
              <span>国家/地区（可选）</span>
              <input value={form.country} onChange={(event) => update('country', event.target.value)} />
            </label>
          </>
        )}

        {error && <p className="form-error">{error}</p>}

        <button className="primary block" type="submit" disabled={busy}>
          {busy ? <Loader2 className="spin" size={18} /> : tab === 'login' ? <LogIn size={18} /> : <UserPlus size={18} />}
          {tab === 'login' ? '登录' : '注册并开始练习'}
        </button>

        <p className="auth-hint">
          体验账号：<code>demo_learner</code> / <code>demo1234</code>
        </p>
      </form>
    </div>
  );
}
