import { useEffect, useState } from 'react';
import { Cpu, RefreshCw, Server, Sparkles } from 'lucide-react';
import { modelApi } from '../api.js';

function gb(bytes) {
  if (!bytes) return '—';
  return `${(Number(bytes) / 1024 ** 3).toFixed(2)} GB`;
}

export default function ModelsPage() {
  const [versions, setVersions] = useState([]);
  const [runtime, setRuntime] = useState(null);
  const [runtimeError, setRuntimeError] = useState('');
  const [form, setForm] = useState({ taskName: '', corpusType: '', minAnnotationCount: 1 });
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('');
  const [taskResult, setTaskResult] = useState(null);

  async function load() {
    setLoading(true);
    try {
      const data = await modelApi.versions();
      setVersions(data?.items || []);
      setStatus(`已加载 ${data?.items?.length || 0} 个模型版本`);
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
    try {
      setRuntime(await modelApi.runtime());
      setRuntimeError('');
    } catch (error) {
      setRuntime(null);
      setRuntimeError(error.message);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function submitTask(event) {
    event.preventDefault();
    setLoading(true);
    try {
      const data = await modelApi.train(form);
      setTaskResult(data);
      setStatus('训练任务已创建');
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
          <h1>模型与训练任务</h1>
          <p>查看评分模型版本、语音链路运行状态，并用人工标注发起校准训练</p>
        </div>
        <button className="icon-button" onClick={load} disabled={loading} title="刷新">
          <RefreshCw size={18} />
        </button>
      </header>

      {status && <p className="status-line">{status}</p>}

      <section className="runtime-grid">
        <div className="runtime-card">
          <div className="panel-title">
            <Cpu size={18} />
            <h2>语音识别 / 合成</h2>
          </div>
          {runtimeError ? (
            <p className="muted-cell">AI 服务不可用：{runtimeError}</p>
          ) : !runtime ? (
            <p className="muted-cell">加载中…</p>
          ) : (
            <dl className="kv">
              <div>
                <dt>ASR 引擎</dt>
                <dd>
                  {runtime.asr?.engine}
                  {runtime.asr?.loaded_backend ? `（已加载 ${runtime.asr.loaded_backend}）` : '（未加载）'}
                </dd>
              </div>
              <div>
                <dt>推理设备</dt>
                <dd>{runtime.asr?.device || '—'}</dd>
              </div>
              <div>
                <dt>Whisper 模型</dt>
                <dd>{runtime.asr?.whisper_dir_ready ? '就绪' : '缺失'}</dd>
              </div>
              <div>
                <dt>TTS 引擎</dt>
                <dd>
                  {runtime.tts?.engine} @ {runtime.tts?.sample_rate}Hz
                </dd>
              </div>
              <div>
                <dt>模型目录</dt>
                <dd className={runtime.models_dir_ready ? 'ok-text' : 'bad-text'}>
                  {runtime.models_dir_ready ? '就绪' : '缺失（先跑 scripts/setup-models.sh）'}
                </dd>
              </div>
              {runtime.asr?.last_error && (
                <div>
                  <dt>最近错误</dt>
                  <dd className="bad-text">{runtime.asr.last_error}</dd>
                </div>
              )}
            </dl>
          )}
        </div>

        <div className="runtime-card">
          <div className="panel-title">
            <Server size={18} />
            <h2>对话模型（ollama）</h2>
          </div>
          {!runtime ? (
            <p className="muted-cell">加载中…</p>
          ) : (
            <dl className="kv">
              <div>
                <dt>模型</dt>
                <dd>{runtime.llm?.model}</dd>
              </div>
              <div>
                <dt>服务地址</dt>
                <dd>{runtime.llm?.url}</dd>
              </div>
              <div>
                <dt>连通</dt>
                <dd className={runtime.llm?.reachable ? 'ok-text' : 'bad-text'}>
                  {runtime.llm?.reachable ? '正常' : '不可达'}
                </dd>
              </div>
              <div>
                <dt>已加载到显存</dt>
                <dd className={runtime.llm?.loaded ? 'ok-text' : 'muted-cell'}>
                  {runtime.llm?.loaded ? `是 · ${gb(runtime.llm?.size_vram)}` : '否（首次对话会自动加载）'}
                </dd>
              </div>
              <div>
                <dt>请求上下文</dt>
                <dd>
                  {runtime.llm?.num_ctx}（显存受限时必须限制，默认 32768 会和 whisper 抢显存）
                </dd>
              </div>
              <div>
                <dt>进行中的会话</dt>
                <dd>
                  {runtime.sessions?.active ?? 0} / {runtime.sessions?.total ?? 0}
                </dd>
              </div>
            </dl>
          )}
        </div>
      </section>

      <section className="content-grid">
        <form className="editor-panel" onSubmit={submitTask}>
          <div className="panel-title">
            <Sparkles size={18} />
            <h2>发起校准训练</h2>
          </div>
          <label>
            任务名称
            <input
              value={form.taskName}
              onChange={(event) => setForm({ ...form, taskName: event.target.value })}
              placeholder="留空自动按时间生成"
            />
          </label>
          <label>
            语料类型
            <select
              value={form.corpusType}
              onChange={(event) => setForm({ ...form, corpusType: event.target.value })}
            >
              <option value="">全部</option>
              <option value="pinyin">拼音</option>
              <option value="word">词语</option>
              <option value="sentence">句子</option>
            </select>
          </label>
          <label>
            最少标注条数
            <input
              type="number"
              min="0"
              value={form.minAnnotationCount}
              onChange={(event) => setForm({ ...form, minAnnotationCount: event.target.value })}
            />
          </label>
          <div className="form-actions">
            <button className="primary" type="submit" disabled={loading}>
              创建训练任务
            </button>
          </div>
          {taskResult && (
            <pre className="task-result">{JSON.stringify(taskResult, null, 2)}</pre>
          )}
        </form>

        <section className="table-panel">
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>版本</th>
                  <th>类型</th>
                  <th>说明</th>
                  <th>启用</th>
                </tr>
              </thead>
              <tbody>
                {versions.map((item) => (
                  <tr key={item.version_code}>
                    <td>{item.version_code}</td>
                    <td>{item.model_type}</td>
                    <td className="wrap-cell">{item.description}</td>
                    <td>
                      <span className={item.is_active ? 'pill-active' : 'pill-inactive'}>
                        {item.is_active ? '启用中' : '未启用'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </section>
    </>
  );
}
