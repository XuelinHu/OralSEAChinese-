# 本地运行说明

## 端口

| 服务 | 端口 | 说明 |
| --- | --- | --- |
| Node 业务后端 | 8021 | 认证 / 练习 / 管理 / 内部接口 |
| FastAPI AI + Agent | 8022 | 评分 / TTS / ASR / 语音陪练 WS |
| 管理后台 | 4020 | Vite dev，admin 角色 |
| 学习者 Web | 4022 | Vite dev，手机优先 |
| PostgreSQL | 5432（Compose 默认；本机 `.env` 实际值以自己配置为准） | |
| ollama | 11434 | qwen3:14b |

## 模型准备

语音识别与合成的权重不随代码提交（`models/` 已在 `.gitignore`），首次拉取后执行：

```bash
bash scripts/setup-models.sh
```

脚本会从本机已有的模型目录**解引用复制**（源目录里 faster-whisper 与 piper 是软链接，必须 `cp -rL`）三个模型到仓库根的 `models/`，复制完逐个校验载荷文件非空。源路径写在脚本顶部，换机器时改那里即可：

| 目录 | 用途 | 大小 |
| --- | --- | --- |
| `whisper-large-v3-turbo/` | ASR（transformers，fp16 CUDA） | 1.6G |
| `faster-whisper-base/` | ASR 低显存降级（CTranslate2） | 142M |
| `piper-zh_CN-huayan-medium/` | TTS 中文音色（22050Hz） | 61M |

`models/tts_cache/` 是合成结果的内容哈希缓存，可随时删。

## FastAPI AI 服务

用 `rc-llm-eval` 环境（torch/transformers/av/piper-tts/faster-whisper 都在那里）：

```bash
bash scripts/run-ai-service.sh
```

等价于：

```bash
cd ai_fastapi_postgresql/fastapi_service
/home/xuelin/miniconda3/envs/rc-llm-eval/bin/python -m uvicorn app.main:app \
  --host 0.0.0.0 --port 8022 --workers 1
```

**必须单 worker**：陪练会话状态、whisper/piper 模型单例都在进程内存里，多 worker 会让 `/ws/agent` 与打分请求落到不同进程而互相看不见。

首次在新环境安装依赖：

```bash
/home/xuelin/miniconda3/envs/rc-llm-eval/bin/python -m pip install -r ai_fastapi_postgresql/fastapi_service/requirements.txt
```

`piper-tts` 自带 `espeak-ng-data`，中文音素化不需要额外装系统包。本机没有系统 ffmpeg，音频解码走 PyAV（`av` 包自带解码器）。

### 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `MODELS_DIR` | `<repo>/models` | 模型根目录 |
| `ASR_ENGINE` | `whisper` | `whisper` \| `faster-whisper`（低显存降级）。无论选哪个，最后都会兜底到 `faster-whisper-base` CPU int8 |
| `ASR_UPGRADE_RETRY_SECONDS` | `600` | 降级到 CPU 后每隔这么久重试一次升回 GPU；`<=0` 表示不再重试 |
| `TTS_ENGINE` | `piper` | `piper`（本地）\| `edge`（在线，失败自动回退 piper） |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | |
| `OLLAMA_MODEL` | `qwen3:14b` | |
| `OLLAMA_NUM_CTX` | `4096` | **不要调大**：默认 32768 时 qwen3:14b 占 ~14.9G 显存，会把 whisper 挤到 OOM；4096 下约 10.2G |
| `OLLAMA_TIMEOUT_SECONDS` | `240` | 冷加载实测 ~46s，再留出生成时间；120s 会在冷启动那轮直接超时 |
| `NODE_API_URL` | `http://127.0.0.1:8021` | 落库走 Node 内部接口 |
| `INTERNAL_API_TOKEN` | 空 | 与 Node 侧保持一致；本地开发可留空 |
| `MAX_UTTERANCE_SECONDS` | `30` | 单条语音上限 |
| `AGENT_SESSION_TTL_SECONDS` | `2700` | 会话在内存中的存活时间 |

### 显存

qwen3:14b（~10.2G）+ whisper-turbo fp16（~2-3G），RTX 3090 24G 可容。**注意机器上别的服务若加载其它 ollama 模型，会把 14b 挤掉**，下一轮对话要重新冷加载（因此超时给了 240s）。

**ASR 的降级链**：`whisper-large-v3-turbo (CUDA)` → `faster-whisper-base (CUDA)` → `faster-whisper-base (CPU, int8)`。CPU 兜底能跑通整条陪练链路（实测识别一句一秒级），只是准确率低于 large 模型、偶尔会听错词。降级后在 `/api/v1/models/status` 里能看到 `prefer_cpu_fallback: true` 与 `upgrade_note`（上次升回 GPU 失败的原因），后台"模型任务"页会显示。服务每 `ASR_UPGRADE_RETRY_SECONDS` 自动重试升回 GPU，不会一直卡在慢路径上。

这台机器的显卡是多个服务共用的（RAG、视频打标等），显存被占满时 `torch.cuda.is_available()` 仍然是 True——所以"能不能用 CUDA"和"显存够不够"必须分开判断，asr.py 里的加载器按设备显式指定而不是自动挑。

### 用人工标注校准声调评分

```bash
cd ai_fastapi_postgresql/fastapi_service
set -a; source ../../backend_node/.env; set +a
python scripts/calibrate_tone_model.py
```

脚本会生成 `models/tone_calibration.json` 与 `models/tone_calibration_samples.json`。

## Node.js 业务后端

```bash
cd backend_node
cp .env.example .env
npm install
npm run db:init        # 建表（幂等，可重复跑）
npm run db:seed-auth   # 种子账号：admin/admin1234、demo_learner/demo1234
npm run start          # 或 bash ../scripts/run-backend.sh
```

`backend_node/.env` 关键项：

| 变量 | 说明 |
| --- | --- |
| `PORT` | 默认 8021 |
| `DATABASE_URL` | 未配置时回退到内置 JSON 种子数据，便于先跑通主流程 |
| `JWT_SECRET` | 用 `openssl rand -hex 32` 生成；**不要提交真实密钥**。缺省时用 dev 密钥并在启动时告警 |
| `JWT_EXPIRES_IN` | 默认 `7d` |
| `INTERNAL_API_TOKEN` | 内部接口令牌，需与 FastAPI 侧一致 |
| `MAX_UPLOAD_BYTES` | 单次上传上限，默认 20MB |
| `TTS_ENGINE` | 标准音频默认合成引擎 |

## PostgreSQL 初始化

```bash
docker compose up -d postgres
cd backend_node
cp .env.example .env
# 修改 .env 中的 DATABASE_URL
npm run db:init
```

`db:init` 会读 `ai_fastapi_postgresql/database/*.sql` 按数字前缀排序**全量重放**，因此所有迁移脚本都必须写成幂等的（`IF NOT EXISTS` / 先删重再建唯一索引）。

没有配置 `DATABASE_URL` 时，Node 后端会自动使用内置 JSON 种子数据。

## 管理后台

```bash
cd admin_web
npm install
npm run dev
```

默认访问 `http://127.0.0.1:4020`，用 admin 账号登录。

`vite.config.js` 里 `plugins: [react()]` **不能省**：没有它 Vite 会用 esbuild 的经典 JSX 运行时，编译结果里出现 `React.createElement` 而组件文件并没有 `import React`，页面直接白屏报 `ReferenceError: React is not defined`。

## 学习者 Web

```bash
cd learner_web
npm install
npm run dev
```

默认访问 `http://127.0.0.1:4022`，手机优先布局。可覆盖：

```bash
VITE_API_BASE_URL=http://127.0.0.1:8021 VITE_WS_URL=ws://127.0.0.1:8022/ws/agent npm run dev
```

> 手机浏览器要求 **https 或 localhost** 才允许录音。用同网段另一台机器打开时，需要给前端配 https 反代，否则麦克风拿不到权限。

## 冒烟测试

```bash
cd backend_node && npm run smoke
```

覆盖认证/权限/练习/管理 CRUD/标准音频/陪练 WS 共 32 项，**幂等**，可反复跑。依赖 GPU 或模型的用例在环境不具备时打 SKIP 而不是 FAIL。

## Flutter APK

> 二期改为 HTML5 优先交付，APK 暂缓；以下为原有构建方式备忘。

当前机器的 Flutter 安装路径为 `/home/xuelin/development/flutter/bin/flutter`。如果 shell 中不能直接执行 `flutter`，先配置 PATH：

```bash
export PATH=/home/xuelin/development/flutter/bin:$PATH
```

执行 APK 依赖检查和构建：

```bash
cd apk_flutter
flutter pub get
flutter analyze
flutter test
JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 flutter build apk --debug
```

Android 模拟器访问本机 Node 后端时，APK 默认使用 `http://10.0.2.2:8021`。

如果本机全局 Gradle 初始化文件注入了仓库配置，导致 Android 构建出现 repository mode 冲突，可使用临时 Gradle 目录隔离：

```bash
JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 \
GRADLE_USER_HOME=/tmp/oralsea-gradle \
flutter build apk --debug
```
