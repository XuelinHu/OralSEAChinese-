# 语音陪练 Agent 设计

一条链路：**浏览器麦克风 → WebSocket → VAD → whisper ASR → ollama（小海人设）→ Piper TTS → 浏览器播放**。

服务落在 FastAPI（8022）的 `/ws/agent`，会话状态存在进程内存里，因此 **uvicorn 必须单 worker**。

## 两种模式

| 模式 | 进入方式 | 行为 |
| --- | --- | --- |
| `guided` 课程跟读 | 客户端选一句语料后 `init` | 每次跟读都打分，评分摘要注入提示词，纠音点名到具体音节 |
| `free` 自由对话 | 连上即开始 | 不限定话题，只约束语言难度，每轮结尾留问句 |

两种模式共用同一个"小海"人设（`app/agent/prompts.py`），区别只在系统提示里注入什么上下文。

## WebSocket 协议

`ws://<host>:8022/ws/agent?token=<JWT>&mode=guided|free`

统一用**文本帧 JSON + base64 音频**，不混用二进制帧，避免客户端两套分支。

### 客户端 → 服务端

| 消息 | 说明 |
| --- | --- |
| `{"type":"init","corpus":{...}}` | guided 模式必带，用于取跟读内容；服务端据此把 `corpus_item_id` 补进会话记录 |
| `{"type":"audio_utterance","data":"<base64>","mimeType":"audio/webm"}` | 一整句录音 |
| `{"type":"text","text":"..."}` | 打字兜底，不走 ASR，也不打分 |
| `{"type":"end_session"}` | 主动结束 |

### 服务端 → 客户端

| 消息 | 说明 |
| --- | --- |
| `{"type":"ready","sessionId","mode","userId"}` | 连接建立（此时还没有问候语） |
| `{"type":"status","stage":"listening\|thinking\|scoring\|speaking"}` | 状态机 |
| `{"type":"transcript","text","backend"}` | ASR 结果，`backend` 标明用的哪个引擎；打字输入为 `typed` |
| `{"type":"score","score":{...}}` | guided 模式每次跟读后，附 `practice_record_id` |
| `{"type":"teacher_text","text","greeting"?}` | 整段回复 |
| `{"type":"teacher_chunk","text"}` | 流式增量，前端可边收边显示 |
| `{"type":"teacher_audio","text","audio","sampleRate","error"}` | base64 wav；合成失败时 `audio=null` 且带 `error` |
| `{"type":"error","message","fatal"}` | `fatal=true` 时客户端应停止收音 |
| `{"type":"end","sessionId"}` | 会话结束 |

关闭码：`4001` token 无效（客户端提示重新登录）、`4002` 消息不合法。

### 状态机

```text
连接 → ready ─┬─ free   → greeting → listening
              └─ guided → init → greeting → listening
listening ──收到音频──→ thinking → [guided: scoring] → speaking → listening
```

- **问候语只发一次**：`AgentSession.greeted` 兜底。free 模式在连接时就问候，客户端随后补发的 `init` 不会再触发一遍（否则学习者会听到两遍开场白，会话记录里也会多一条重复消息）。
- guided 的问候语要等 `init` 之后才发，这样能带上具体要跟读的那句话。

## 音频处理

- 客户端按"一句"切好再发（`AnalyserNode` RMS 起停 + 800ms 静音断句 + 30s 上限），服务端**不做分片重组**——浏览器 webm 分片不能独立解码。
- 服务端用 PyAV 把任意容器（webm/opus、mp4/aac、wav）解成 **16kHz 单声道 16-bit PCM**。本机没有系统 ffmpeg，PyAV 自带解码器。
- VAD 二次裁剪首尾静音；裁完没声音直接回"没有听到声音，请靠近麦克风再说一次"，不进 ASR。
- 打分与 ASR 共用这段 16k PCM；TTS 输出是 Piper 的 22050Hz，两者互不干扰。

**所有阻塞调用（whisper / 打分 / piper / PyAV）都走 `asyncio.to_thread`**：单 worker 下事件循环一旦被占住，同一个进程里的 `/health` 和别的会话会一起卡死。

## 提示词

`build_system_prompt(mode, corpus, score)` 拼三段：人设 + 模式约束 + 上下文。

评分摘要放在**系统提示**里，而不是追加一条尾随的 system 消息——Qwen 的对话模板只在开头渲染 system，中途插入的 system 消息会被模型忽略（实测会导致它复述上一轮的话而不点评）。

摘要只挑总分与**最差的 ≤3 个音节**（`tone_score < 75`，按严重程度排序），把"期望第几声 / 实际听成第几声"写清楚，让纠音有具体依据。整份 `syllable_analysis` 不塞进上下文——既费 token，也容易让模型抓错重点。

`sanitize_reply()` 做兜底清洗：去掉 `（good）` 这类英文括号注释、Markdown 符号、列表前缀，多行压成一段。提示词已经要求了这些，但 qwen3 仍会偶尔违反，不清洗就会念出来很奇怪。

## 落库

会话与消息通过 Node 的内部接口持久化（Python 侧不直连数据库，也不碰 JWT 密钥）：

- 连接时 `POST /api/v1/internal/agent-sessions`
- 每轮 `POST /api/v1/internal/agent-sessions/:id/messages`（`learner`/`teacher`/`system`）
- 断开时 `PUT /api/v1/internal/agent-sessions/:id` 结束会话

guided 模式的每次跟读还会通过 `POST /api/v1/internal/practice-records` 落成正式练习记录，因此**陪练跟读同样进入练习历史与后台标注队列**。

token 校验走 Node 的 `GET /api/v1/auth/me`，无效直接 close 4001。

## 已知限制

- **冷启动慢**：qwen3:14b 从磁盘加载到能出字实测约 46s。机器上还有别的服务会加载别的模型把 14b 挤掉，`keep_alive` 保不住。因此 `OLLAMA_TIMEOUT_SECONDS` 默认 **240s**，学习者界面在等待超过 4s 后显示已等时长、超过 20s 提示"首次对话需要加载模型"。
- **孤立单字识别较弱**：whisper 的固有特性，整句识别准确。语料设计上优先用句子。
- **ASR 会在显存不足时降级**：`whisper-large-v3-turbo (CUDA)` → `faster-whisper-base (CUDA)` → `faster-whisper-base (CPU int8)`。CPU 兜底能跑完整链路，但准确率更低（实测会把"椰浆饭"听成"叶姜饭"）。降级状态在 `/api/v1/models/status` 可见，服务会定期自动重试升回 GPU。ASR 输出统一过一遍 opencc 繁转简——base 模型偶尔吐繁体。
- **会话在内存里**：进程重启即丢失，45 分钟 TTL。多实例部署需要先把会话挪到 Redis。
- **WS token 在 URL 上**：本地开发可接受，上生产要换成连接后的首帧认证或短期一次性 ticket。
