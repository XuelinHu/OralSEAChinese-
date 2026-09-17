# 接口设计

鉴权统一用 `Authorization: Bearer <JWT>`。角色分 `learner` / `teacher` / `admin`。

- `authRequired`：无 token 或 token 失效 → **401**
- `adminRequired`：非管理员 → **403**
- `internalRequired`：服务间调用，校验 `X-Internal-Token`（本地开发可留空）

## 认证

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/v1/auth/register` | 注册即登录。username 3-64、密码 ≥6；重名 409、密码过短 400，201 返回 `{token, user}` |
| POST | `/api/v1/auth/login` | 密码错 401；**账号被停用 403**，body 为 `{"error":"账号已被停用，请联系管理员"}` |
| GET | `/api/v1/auth/me` | `authRequired`，返回当前用户（不含 `passwordHash`） |

## 学习者

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/courses` | 课程列表（公开） |
| GET | `/api/v1/courses/:courseId/lessons` | 课时列表（公开） |
| GET | `/api/v1/corpus?type=sentence` | 语料列表（公开），支持 `pinyin`/`word`/`sentence` |
| POST | `/api/v1/practice/evaluate` | `authRequired`，上传录音并调用 AI 评分 |
| GET | `/api/v1/practice/history` | `authRequired`，**按 token 里的用户过滤** |
| GET | `/api/v1/practice/:id` | `authRequired`，非本人记录返回 404（不泄漏存在性） |

## 管理端

全部挂 `adminRequired`。

### 语料 / 课程 / 课时

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/admin/corpus` | 语料列表，每条带 `standardAudio`（最新一条标准音频） |
| POST / PUT / DELETE | `/api/v1/admin/corpus[/:id]` | 语料增改删 |
| GET / POST | `/api/v1/admin/courses` | 课程列表 / 新增 |
| PUT / DELETE | `/api/v1/admin/courses/:id` | 编辑 / 删除 |
| GET / POST | `/api/v1/admin/courses/:courseId/lessons`、`/api/v1/admin/lessons` | 课时列表 / 新增 |
| PUT / DELETE | `/api/v1/admin/lessons/:id` | 编辑 / 删除 |

删除课程会级联删掉它的课时（`lesson.course_id` 是 `ON DELETE CASCADE`）；课时下的语料只**解除归属**（`corpus_item.lesson_id` 是 `ON DELETE SET NULL`），不会被删。

### 标准音频（范读）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/admin/corpus/:id/standard-audio` | 该语料的标准音频列表 |
| POST | `/api/v1/admin/corpus/:id/standard-audio` | 调 FastAPI `/api/v1/tts` 合成。body `{engine?}`，取值 `piper` \| `edge`，缺省用 `TTS_ENGINE`；**传了不认识的值返回 400**。按内容哈希落盘去重，重复生成同一段文本返回同一行 |
| POST | `/api/v1/admin/corpus/:id/standard-audio/upload` | 手动上传（multipart，字段名 `audio`，可带 `durationMs`/`sampleRate`） |

### 用户

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/admin/users` | 用户列表 |
| POST | `/api/v1/admin/users` | 新建（可指定 `role`） |
| PUT | `/api/v1/admin/users/:id` | 改显示名 / 角色 / `isActive`；重置密码传 `password` |
| DELETE | `/api/v1/admin/users/:id` | 删除 |

### 评分与标注

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/admin/practice-scores` | 评分记录列表 |
| GET | `/api/v1/admin/practice-scores/:id` | 详情，含 **`syllableAnalysis`**（音节起止 ms / 期望声调 / 预测声调 / 置信度）与已有标注 |
| GET / POST | `/api/v1/admin/annotations` | 标注列表（可按 `practiceRecordId` 筛选）/ 新增 |
| PUT / DELETE | `/api/v1/admin/annotations/:id` | 编辑 / 删除 |

### 陪练会话与模型

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/admin/agent-sessions?limit=50` | 陪练会话列表 |
| GET | `/api/v1/admin/agent-sessions/:id` | 单个会话的消息时间线 |
| GET | `/api/v1/admin/models` | 模型版本列表（代理 FastAPI，后台不直连 8022） |
| GET | `/api/v1/admin/models/status` | 运行时状态：ASR 引擎与设备、TTS 引擎与采样率、ollama 是否连通/已加载/占用显存、活跃会话数 |
| POST | `/api/v1/admin/models/train` | 创建训练任务（占位） |

## 内部接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/v1/internal/agent-sessions` | FastAPI 建会话（按 id 幂等 upsert，可补 `corpusItemId`） |
| POST | `/api/v1/internal/agent-sessions/:id/messages` | 追加消息（`learner`/`teacher`/`system`） |
| PUT | `/api/v1/internal/agent-sessions/:id` | 结束会话 |
| POST | `/api/v1/internal/practice-records` | 陪练里的跟读落成正式练习记录（multipart：`audio` + `corpusItemId`/`userId`/`score`），让陪练数据同样进入练习历史与标注队列 |

## FastAPI AI 服务

默认地址：`http://127.0.0.1:8022`

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 健康检查 |
| GET | `/api/v1/models/status` | 模型运行时状态。ASR 段里 `loaded_backend` 形如 `whisper:cuda` / `faster-whisper:cpu`，`prefer_cpu_fallback` 标记是否已降级，`upgrade_note` 是上次升回 GPU 失败的原因 |
| POST | `/api/v1/pronunciation/evaluate` | 发音评测（不上传音频，按文本打分） |
| POST | `/api/v1/pronunciation/evaluate-audio` | 上传音频的 `tone-align-calibrated-v1` 评测，返回整段分数、音频特征和音节级声调分析。接受任意容器（webm/opus、mp4/aac、wav），内部归一化成 16kHz 单声道 |
| POST | `/api/v1/audio/analyze` | 分析上传音频的时长、采样率和声道数 |
| POST | `/api/v1/tts` | `{text, engine?}` → wav，响应头 `X-TTS-Engine` / `X-TTS-Cache` |
| POST | `/api/v1/tts/meta` | 同上但只返回元信息 |
| GET | `/api/v1/model/versions` | 模型版本列表 |
| POST | `/api/v1/model/train` | 创建训练任务 |
| WS | `/ws/agent?token=<JWT>&mode=guided\|free` | 语音陪练，协议见 [agent-design.md](agent-design.md) |

`/api/v1/practice/evaluate` 在配置 PostgreSQL 后会保存练习记录和评分结果；无数据库时只返回评分结果和 `persistence.persisted=false`。
