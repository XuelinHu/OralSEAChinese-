# OralSEAChinese

<p align="center">
  <img height="20" src="https://img.shields.io/badge/react-19.2.3-61DAFB?logo=react&amp;logoColor=black" />
  <img height="20" src="https://img.shields.io/badge/vite-7.2.7-646CFF?logo=vite&amp;logoColor=white" />
  <img height="20" src="https://img.shields.io/badge/express-5.1.0-000000?logo=express&amp;logoColor=white" />
  <img height="20" src="https://img.shields.io/badge/fastapi-0.121.3-009688?logo=fastapi&amp;logoColor=white" />
  <img height="20" src="https://img.shields.io/badge/postgresql-used-4169E1?logo=postgresql&amp;logoColor=white" />
  <img height="20" src="https://img.shields.io/badge/whisper--large--v3--turbo-ASR-FF6F00" />
  <img height="20" src="https://img.shields.io/badge/piper-TTS-4B8BBE" />
  <img height="20" src="https://img.shields.io/badge/ollama-qwen3%3A14b-000000" />
  <img height="20" src="https://img.shields.io/badge/flutter-deferred-9E9E9E?logo=flutter&amp;logoColor=white" />
</p>

面向马来西亚学习者的中文发音学习系统。二期以 **HTML5 全端**交付（APK 暂缓）。

## 功能

- **语音陪练 Agent**：浏览器麦克风 → WebSocket → VAD → whisper ASR → ollama qwen3:14b（教师人设"小海"）→ Piper TTS → 播放。两种模式：**课程跟读**（逐句打分 + 音节级纠音）与**自由对话**。
- **完整认证**：注册 / 登录（bcrypt + JWT），角色 `learner` / `teacher` / `admin`，账号可停用。
- **发音评分**：录音上传 → AI 返回总分（准确度/流利度/声调）+ 音节级声调分析。
- **标准音频（范读）**：管理台按语料一键生成（Piper 本地 / edge 在线可选）或手动上传。
- **管理后台**：语料/课程/课时 CRUD、用户管理、评分记录与音节时间轴标注、陪练会话回看、模型运行时状态。
- **学习者 Web**：手机优先的课程浏览、跟读练习、练习历史与详情、语音陪练。

## 工程结构

```text
OralSEAChinese/
├── learner_web/           # 学习者端 HTML5（React + Vite，4022，手机优先）
├── admin_web/             # 语料管理后台（React + Vite，4020）
├── backend_node/          # 业务后端（Node.js + Express 5，8021）
├── ai_fastapi_postgresql/ # AI 服务与数据库脚本
│   ├── fastapi_service/   # FastAPI：评分 / TTS / ASR / 语音陪练 WS（8022）
│   └── database/          # PostgreSQL 迁移脚本（幂等，按数字前缀顺序执行）
├── models/                # 语音模型权重（不入库，由 scripts/setup-models.sh 准备）
├── scripts/               # setup-models.sh / run-backend.sh / run-ai-service.sh
├── apk_flutter/           # Android APK（二期暂缓）
└── docs/                  # 需求、接口、数据库、部署、陪练 Agent 设计
```

## 快速开始

```bash
# 1. 模型（约 1.8G，从本机已有目录解引用复制）
bash scripts/setup-models.sh

# 2. 数据库
docker compose up -d postgres
cd backend_node && cp .env.example .env   # 填 DATABASE_URL 与 JWT_SECRET
npm install && npm run db:init && npm run db:seed-auth
npm run start                              # 8021

# 3. AI + 陪练服务（必须单 worker，见 docs/deployment.md）
cd .. && bash scripts/run-ai-service.sh    # 8022

# 4. 两个前端
cd learner_web && npm install && npm run dev   # 4022
cd ../admin_web && npm install && npm run dev  # 4020
```

种子账号：`admin/admin1234`（管理员）、`demo_learner/demo1234`（学习者）。

冒烟测试：`cd backend_node && npm run smoke`（32 项，幂等）。

## 技术路线

- 业务后端：Node.js + Express 5，负责用户、课程、语料、练习记录、文件上传与鉴权。
- AI 服务：Python FastAPI，负责发音评测、语音识别、语音合成与陪练 WebSocket。
- 语音模型：whisper-large-v3-turbo（ASR，可降级 faster-whisper-base）、Piper 中文音色（TTS，全 CPU）。
- 对话模型：ollama qwen3:14b，`num_ctx=4096`（默认 32768 会占满显存把 ASR 挤 OOM）。
- 前端：React 19 + Vite，两个 SPA（学习者端、管理端）。
- 数据库：PostgreSQL，保存用户、课程、语料、练习记录、标注、陪练会话与模型结果。

## 文档

| 文档 | 内容 |
| --- | --- |
| [docs/requirements.md](docs/requirements.md) | 需求 |
| [docs/api-design.md](docs/api-design.md) | 全部 HTTP / WebSocket 接口 |
| [docs/agent-design.md](docs/agent-design.md) | 语音陪练协议、状态机、提示词、音频处理 |
| [docs/database-design.md](docs/database-design.md) | 表结构 |
| [docs/deployment.md](docs/deployment.md) | 本地运行、环境变量、显存与端口 |
| [docs/ai-design.md](docs/ai-design.md) | AI 评测方案 |

## 配置安全

数据库账号、密码、JWT 密钥、内部令牌等敏感信息一律走 `.env`，不要提交到仓库；文档里只写占位符与 Compose 默认值。标准音频与上传文件按内容哈希去重，学习者录音需要定期清理。

<!-- codex-runtime-notes:start -->

## Runtime Ports And Database Configuration

### Database
- Primary database: PostgreSQL.
- Default database name: `oralsea_chinese`.
- Default Compose host and port: `127.0.0.1:5432` mapped from the `postgres` service.
- Default Compose credentials for local development: `POSTGRES_USER=oralsea`, `POSTGRES_PASSWORD=oralsea_dev`.
- Node backend example URL: `postgres://oralsea:oralsea_dev@127.0.0.1:5432/oralsea_chinese`.
- If `DATABASE_URL` is not configured, the Node backend can fall back to JSON seed data for smoke testing.

### Default Ports
- Node business backend: `8021` from `backend_node/.env.example`.
- FastAPI AI service: `8022` (`AI_SERVICE_URL=http://127.0.0.1:8022`).
- Admin web Vite dev server: `4020`.
- Learner web Vite dev server: `4022`.
- PostgreSQL: `5432`.
- ollama: `11434`.

### Notes
- Do not copy local `.env` credentials into documentation; use `.env.example` and Compose defaults only.

### Source Files Checked
- `docker-compose.yml`
- `backend_node/.env.example`
- `docs/deployment.md`
- `docs/api-design.md`

<!-- codex-runtime-notes:end -->
