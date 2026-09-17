import { useEffect, useState } from 'react';
import { Ban, CheckCircle2, KeyRound, RefreshCw, Trash2, UserPlus } from 'lucide-react';
import { userApi } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';

const emptyForm = { username: '', password: '', displayName: '', role: 'learner', country: '' };
const ROLES = [
  { value: 'learner', label: '学习者' },
  { value: 'teacher', label: '老师' },
  { value: 'admin', label: '管理员' },
];

function roleLabel(value) {
  return ROLES.find((role) => role.value === value)?.label || value;
}

export default function UsersPage() {
  const { user: currentUser } = useAuth();
  const [users, setUsers] = useState([]);
  const [form, setForm] = useState(emptyForm);
  const [resetTarget, setResetTarget] = useState(null);
  const [newPassword, setNewPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('');

  async function load() {
    setLoading(true);
    try {
      const data = await userApi.list();
      setUsers(data?.items || []);
      setStatus(`共 ${data?.items?.length || 0} 个账号`);
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function createUser(event) {
    event.preventDefault();
    setLoading(true);
    try {
      await userApi.create(form);
      setForm(emptyForm);
      await load();
      setStatus('账号已创建');
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
  }

  async function patchUser(id, payload, message) {
    setLoading(true);
    try {
      await userApi.update(id, payload);
      await load();
      setStatus(message);
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
  }

  async function removeUser(target) {
    if (!window.confirm(`确认删除账号「${target.username}」？此操作不可撤销。`)) return;
    setLoading(true);
    try {
      await userApi.remove(target.id);
      await load();
      setStatus('账号已删除');
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
  }

  async function submitReset(event) {
    event.preventDefault();
    if (!resetTarget) return;
    await patchUser(resetTarget.id, { password: newPassword }, `已重置 ${resetTarget.username} 的密码`);
    setResetTarget(null);
    setNewPassword('');
  }

  return (
    <>
      <header className="topbar">
        <div>
          <h1>用户管理</h1>
          <p>创建账号、调整角色、停用或删除；停用后无法登录</p>
        </div>
        <button className="icon-button" onClick={load} disabled={loading} title="刷新">
          <RefreshCw size={18} />
        </button>
      </header>

      {status && <p className="status-line">{status}</p>}

      <section className="content-grid">
        <form className="editor-panel" onSubmit={createUser}>
          <div className="panel-title">
            <UserPlus size={18} />
            <h2>新建账号</h2>
          </div>
          <label>
            用户名
            <input
              value={form.username}
              onChange={(event) => setForm({ ...form, username: event.target.value })}
              placeholder="3-64 个字符"
              required
            />
          </label>
          <label>
            初始密码
            <input
              type="text"
              value={form.password}
              onChange={(event) => setForm({ ...form, password: event.target.value })}
              placeholder="至少 6 位"
              required
            />
          </label>
          <label>
            昵称
            <input
              value={form.displayName}
              onChange={(event) => setForm({ ...form, displayName: event.target.value })}
              placeholder="留空则同用户名"
            />
          </label>
          <label>
            角色
            <select value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value })}>
              {ROLES.map((role) => (
                <option key={role.value} value={role.value}>
                  {role.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            国家/地区
            <input
              value={form.country}
              onChange={(event) => setForm({ ...form, country: event.target.value })}
              placeholder="可选"
            />
          </label>
          <div className="form-actions">
            <button className="primary" type="submit" disabled={loading}>
              创建账号
            </button>
          </div>
        </form>

        <section className="table-panel">
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>用户名</th>
                  <th>昵称</th>
                  <th>角色</th>
                  <th>国家</th>
                  <th>状态</th>
                  <th>创建时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {users.map((item) => {
                  const isSelf = item.id === currentUser?.id;
                  return (
                    <tr key={item.id} className={isSelf ? 'row-active' : ''}>
                      <td>
                        {item.username}
                        {isSelf && <span className="self-tag">当前登录</span>}
                      </td>
                      <td>{item.displayName}</td>
                      <td>
                        <select
                          value={item.role}
                          disabled={loading}
                          onChange={(event) =>
                            patchUser(item.id, { role: event.target.value }, `${item.username} 角色已改为 ${roleLabel(event.target.value)}`)
                          }
                        >
                          {ROLES.map((role) => (
                            <option key={role.value} value={role.value}>
                              {role.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>{item.country || '—'}</td>
                      <td>
                        <span className={item.isActive ? 'pill-active' : 'pill-inactive'}>
                          {item.isActive ? '正常' : '已停用'}
                        </span>
                      </td>
                      <td>{item.createdAt ? new Date(item.createdAt).toLocaleDateString() : '—'}</td>
                      <td className="row-actions">
                        <button
                          type="button"
                          disabled={loading || (isSelf && item.isActive)}
                          title={item.isActive ? '停用' : '启用'}
                          onClick={() =>
                            patchUser(
                              item.id,
                              { isActive: !item.isActive },
                              item.isActive ? '账号已停用' : '账号已启用',
                            )
                          }
                        >
                          {item.isActive ? <Ban size={15} /> : <CheckCircle2 size={15} />}
                        </button>
                        <button
                          type="button"
                          disabled={loading}
                          title="重置密码"
                          onClick={() => {
                            setResetTarget(item);
                            setNewPassword('');
                          }}
                        >
                          <KeyRound size={15} />
                        </button>
                        <button
                          className="danger"
                          type="button"
                          disabled={loading || isSelf}
                          title={isSelf ? '不能删除当前登录的账号' : '删除'}
                          onClick={() => removeUser(item)}
                        >
                          <Trash2 size={15} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </section>

      {resetTarget && (
        <form className="detail-panel" onSubmit={submitReset}>
          <div className="panel-title">
            <KeyRound size={18} />
            <h2>重置 {resetTarget.username} 的密码</h2>
          </div>
          <div className="inline-form">
            <label>
              新密码
              <input
                type="text"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                placeholder="至少 6 位"
                required
                minLength={6}
              />
            </label>
            <button className="primary" type="submit" disabled={loading}>
              确认重置
            </button>
            <button type="button" onClick={() => setResetTarget(null)}>
              取消
            </button>
          </div>
        </form>
      )}
    </>
  );
}
