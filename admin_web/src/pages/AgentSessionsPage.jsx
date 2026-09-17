import { useCallback, useEffect, useState } from 'react';
import { Bot, RefreshCw } from 'lucide-react';
import { agentApi } from '../api.js';

function modeLabel(mode) {
  return mode === 'guided' ? '课程跟读' : '自由对话';
}

function senderLabel(sender) {
  return { learner: '学习者', teacher: '小海', system: '系统' }[sender] || sender;
}

export default function AgentSessionsPage() {
  const [sessions, setSessions] = useState([]);
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await agentApi.sessions(50);
      setSessions(data?.items || []);
      setStatus(`共 ${data?.items?.length || 0} 场陪练会话`);
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function open(sessionId) {
    setLoading(true);
    try {
      const data = await agentApi.session(sessionId);
      setDetail(data.item);
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <header className="topbar">
        <div>
          <h1>智能陪练会话</h1>
          <p>查看学习者和「小海」的完整对话与每轮跟读评分</p>
        </div>
        <button className="icon-button" onClick={load} disabled={loading} title="刷新">
          <RefreshCw size={18} />
        </button>
      </header>

      {status && <p className="status-line">{status}</p>}

      <section className="table-panel">
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>学习者</th>
                <th>模式</th>
                <th>跟读内容</th>
                <th>消息数</th>
                <th>状态</th>
                <th>开始时间</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sessions.map((item) => (
                <tr key={item.id} className={detail?.session?.id === item.id ? 'row-active' : ''}>
                  <td>{item.displayName || item.username}</td>
                  <td>
                    <span className={`type-pill type-${item.mode === 'guided' ? 'sentence' : 'word'}`}>
                      {modeLabel(item.mode)}
                    </span>
                  </td>
                  <td>{item.hanzi || '—'}</td>
                  <td>{item.messageCount}</td>
                  <td>
                    <span className={item.status === 'ended' ? 'pill-inactive' : 'pill-active'}>
                      {item.status === 'ended' ? '已结束' : item.status}
                    </span>
                  </td>
                  <td>{new Date(item.startedAt).toLocaleString()}</td>
                  <td className="row-actions">
                    <button type="button" onClick={() => open(item.id)}>
                      查看
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {sessions.length === 0 && <p className="muted-cell">还没有陪练会话。</p>}
      </section>

      {detail && (
        <section className="detail-panel">
          <div className="panel-title">
            <Bot size={18} />
            <h2>
              {detail.session.displayName || detail.session.username} · {modeLabel(detail.session.mode)}
              {detail.session.hanzi ? ` · ${detail.session.hanzi}` : ''}
            </h2>
          </div>
          <div className="chat-log">
            {detail.messages.map((message) => (
              <div key={message.id} className={`chat-line chat-${message.sender}`}>
                <span className="chat-who">{senderLabel(message.sender)}</span>
                {message.kind === 'score' ? (
                  <span className="chat-score">
                    跟读评分 总分 {Math.round(Number(message.payload?.overallScore) || 0)} · 准确度{' '}
                    {Math.round(Number(message.payload?.accuracyScore) || 0)} · 流利度{' '}
                    {Math.round(Number(message.payload?.fluencyScore) || 0)} · 声调{' '}
                    {Math.round(Number(message.payload?.toneScore) || 0)}
                    {message.payload?.practiceRecordId ? ' · 已入练习记录' : ''}
                  </span>
                ) : (
                  <span className="chat-text">{message.content || `（${message.kind}）`}</span>
                )}
                <span className="chat-time">{new Date(message.createdAt).toLocaleTimeString()}</span>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
