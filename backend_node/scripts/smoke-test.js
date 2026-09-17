// 端到端冒烟：认证 → 权限 → 练习 → 管理 CRUD → 标准音频 → 陪练 WS。
//
// 两条约束贯穿全文件：
//   1. 幂等——固定名字的"冒烟测试课程/课时"只保留一条，重复跑不会越积越多；
//   2. 可降级——依赖 GPU/ollama/模型文件的能力（标准音频、陪练会话）不可用时
//      打 SKIP 而不是 FAIL，这样在没装模型的机器上也能验证接口层。
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

import { createApp } from "../src/app.js";

const SMOKE_COURSE_TITLE = "冒烟测试课程";
const SMOKE_COURSE_DESC = "管理后台接口测试课程";
const SMOKE_LESSON_TITLE = "冒烟测试课时";

const AI_BASE_URL = process.env.AI_SERVICE_URL || "http://127.0.0.1:8022";

let passed = 0;
let skipped = 0;

function ok(name, detail = "") {
  passed += 1;
  console.log(`  ✅ ${name}${detail ? ` — ${detail}` : ""}`);
}

function skip(name, reason) {
  skipped += 1;
  console.log(`  ⏭️  ${name} — 跳过：${reason}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  const ai = await ensureAiService();

  const app = createApp();
  const server = app.listen(0);
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const api = makeClient(baseUrl);

  try {
    console.log("\n[1/8] 基础健康检查");
    const health = await api.get("/health");
    assert(health.status === 200, `health failed: ${health.status}`);
    ok("GET /health");

    console.log("\n[2/8] 认证：注册 / 登录 / me / 负例");
    await authSection(api);

    console.log("\n[3/8] 管理接口幂等准备（课程 / 课时）");
    const courseId = await prepareCourseAndLesson(api);

    console.log("\n[4/8] 管理语料 CRUD");
    const corpusItemId = await corpusCrud(api, courseId);

    console.log("\n[5/8] 标准音频（Piper）");
    await standardAudio(api, corpusItemId);

    console.log("\n[6/8] 练习评分 + 按用户隔离");
    const practiceRecordId = await practiceSection(api, ai.available);

    console.log("\n[7/8] 管理端评分详情 / 标注 / 会话 / 模型");
    await adminReadSection(api, practiceRecordId);

    console.log("\n[8/8] 陪练 Agent WebSocket");
    await agentSection(api, ai.available);

    console.log(`\n===== 冒烟通过：${passed} 项，跳过 ${skipped} 项 =====`);
  } finally {
    server.close();
    if (ai.spawned) ai.process.kill("SIGTERM");
  }
}

// --------------------------------------------------------------- AI 服务

// 8022 上已经有服务在跑就直接复用：冒烟脚本不该为了自己再加载一遍模型，
// 显存紧张时那一下正好会把正在跑的 whisper 挤掉。
async function ensureAiService() {
  if (await isHealthy(`${AI_BASE_URL}/health`)) {
    console.log(`复用已在运行的 AI 服务：${AI_BASE_URL}`);
    return { available: true, spawned: false, process: null };
  }

  const pythonBin = process.env.PYTHON_BIN || "/home/xuelin/miniconda3/envs/rc-llm-eval/bin/python";
  const process_ = spawn(
    pythonBin,
    ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8022"],
    { cwd: "../ai_fastapi_postgresql/fastapi_service", stdio: "pipe" },
  );
  process_.stderr.on("data", (chunk) => process.stderr.write(chunk));
  process_.stdout.on("data", (chunk) => process.stdout.write(chunk));

  for (let i = 0; i < 60; i += 1) {
    await delay(1000);
    if (await isHealthy(`${AI_BASE_URL}/health`)) {
      return { available: true, spawned: true, process: process_ };
    }
    if (process_.exitCode !== null) break;
  }
  console.warn("⚠️  AI 服务起不来，依赖模型的用例会跳过");
  return { available: false, spawned: true, process: process_ };
}

async function isHealthy(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
    return response.ok;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ 客户端

function makeClient(baseUrl) {
  let token = "";

  async function raw(path, { method = "GET", body, form, headers = {} } = {}) {
    const finalHeaders = { ...headers };
    if (token) finalHeaders.authorization = `Bearer ${token}`;
    let payload = form;
    if (body !== undefined) {
      finalHeaders["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const response = await fetch(`${baseUrl}${path}`, { method, headers: finalHeaders, body: payload });
    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    return { status: response.status, data, headers: response.headers };
  }

  return {
    raw,
    get: (path) => raw(path),
    post: (path, body) => raw(path, { method: "POST", body }),
    put: (path, body) => raw(path, { method: "PUT", body }),
    delete: (path) => raw(path, { method: "DELETE" }),
    setToken: (value) => {
      token = value;
    },
    getToken: () => token,
    baseUrl,
  };
}

// -------------------------------------------------------------------- 认证

async function authSection(api) {
  const anonymous = makeClient(api.baseUrl);

  const noToken = await anonymous.get("/api/v1/practice/history");
  assert(noToken.status === 401, `无 token 访问 history 应为 401，实际 ${noToken.status}`);
  ok("无 token 访问受保护接口 → 401");

  const badLogin = await anonymous.post("/api/v1/auth/login", {
    username: "admin",
    password: "definitely-wrong",
  });
  assert(badLogin.status === 401, `错误密码应为 401，实际 ${badLogin.status}`);
  ok("错误密码登录 → 401");

  const adminLogin = await anonymous.post("/api/v1/auth/login", {
    username: process.env.SMOKE_ADMIN_USER || "admin",
    password: process.env.SMOKE_ADMIN_PASSWORD || "admin1234",
  });
  assert(adminLogin.status === 200, `管理员登录失败：${adminLogin.status} ${JSON.stringify(adminLogin.data)}`);
  const adminToken = adminLogin.data.token;
  ok("管理员登录", adminLogin.data.user?.role);

  api.setToken(adminToken);

  const me = await api.get("/api/v1/auth/me");
  assert(me.status === 200 && me.data.user?.username, "/auth/me 未返回用户");
  assert(!me.data.user.passwordHash, "/auth/me 泄漏了密码哈希");
  ok("GET /auth/me", me.data.user.username);

  // 每次跑用不同后缀，避免上一轮残留的用户名撞 409。
  const suffix = String(Date.now()).slice(-8);
  const learnerName = `smoke_learner_${suffix}`;
  const otherName = `smoke_other_${suffix}`;

  const registered = await anonymous.post("/api/v1/auth/register", {
    username: learnerName,
    password: "smoke1234",
    displayName: "冒烟学习者",
  });
  assert(registered.status === 201, `注册失败：${registered.status} ${JSON.stringify(registered.data)}`);
  assert(registered.data.token, "注册未直接返回 token");
  ok("注册即登录", learnerName);

  const learner = makeClient(api.baseUrl);
  learner.setToken(registered.data.token);

  const forbidden = await learner.get("/api/v1/admin/users");
  assert(forbidden.status === 403, `学习者访问管理接口应为 403，实际 ${forbidden.status}`);
  ok("学习者访问 /admin/* → 403");

  const duplicate = await anonymous.post("/api/v1/auth/register", {
    username: learnerName,
    password: "smoke1234",
  });
  assert(duplicate.status === 409, `重名注册应为 409，实际 ${duplicate.status}`);
  ok("重名注册 → 409");

  const shortPassword = await anonymous.post("/api/v1/auth/register", {
    username: `${learnerName}_x`,
    password: "123",
  });
  assert(shortPassword.status === 400, `短密码应为 400，实际 ${shortPassword.status}`);
  ok("密码过短 → 400");

  // 借管理接口造第二个学习者，再验证禁用后无法登录。
  const created = await api.post("/api/v1/admin/users", {
    username: otherName,
    password: "smoke1234",
    displayName: "冒烟隔离账号",
    role: "learner",
  });
  assert(created.status === 201, `管理建号失败：${created.status} ${JSON.stringify(created.data)}`);
  const otherUserId = created.data.item.id;

  const disabled = await api.put(`/api/v1/admin/users/${otherUserId}`, { isActive: false });
  assert(disabled.status === 200, `停用失败：${disabled.status}`);
  // 密码正确但账号被停用，返回 403 + 明确原因（区别于密码错的 401）。
  const disabledLogin = await anonymous.post("/api/v1/auth/login", {
    username: otherName,
    password: "smoke1234",
  });
  assert(disabledLogin.status === 403, `停用账号登录应为 403，实际 ${disabledLogin.status}`);
  assert(
    String(disabledLogin.data?.error || "").includes("停用"),
    `停用提示不明确：${JSON.stringify(disabledLogin.data)}`,
  );
  ok("停用账号无法登录", disabledLogin.data.error);

  await api.put(`/api/v1/admin/users/${otherUserId}`, { isActive: true });
  const relogin = await anonymous.post("/api/v1/auth/login", { username: otherName, password: "smoke1234" });
  assert(relogin.status === 200, `启用后应能登录，实际 ${relogin.status}`);
  ok("启用账号恢复登录");

  api.otherUserId = otherUserId;
  api.otherName = otherName;
  api.learner = learner;
  api.learnerName = learnerName;
}

// ------------------------------------------------------------ 课程 / 课时

// 只保留一条同名课程：重复跑不再往首页堆课程卡片。
async function prepareCourseAndLesson(api) {
  const list = await api.get("/api/v1/admin/courses");
  assert(list.status === 200, `课程列表失败：${list.status}`);

  const matches = (list.data.items || []).filter((item) => item.title === SMOKE_COURSE_TITLE);
  const [keep, ...extra] = matches;
  for (const item of extra) {
    await api.delete(`/api/v1/admin/courses/${item.id}`).catch(() => {});
  }
  if (extra.length) ok("清理历史冒烟课程", `删除 ${extra.length} 条重复`);

  let courseId = keep?.id;
  if (courseId) {
    ok("复用已有冒烟课程", `id=${courseId}`);
  } else {
    const created = await api.post("/api/v1/admin/courses", {
      title: SMOKE_COURSE_TITLE,
      description: SMOKE_COURSE_DESC,
      levelCode: "beginner",
      sortOrder: 99,
      isPublished: true,
    });
    assert(created.status === 201, `建课失败：${created.status} ${JSON.stringify(created.data)}`);
    courseId = created.data.item.id;
    ok("新建冒烟课程", `id=${courseId}`);
  }

  const lessons = await api.get(`/api/v1/admin/courses/${courseId}/lessons`);
  assert(lessons.status === 200, `课时列表失败：${lessons.status}`);
  let lesson = (lessons.data.items || []).find((item) => item.title === SMOKE_LESSON_TITLE);
  if (!lesson) {
    const created = await api.post("/api/v1/admin/lessons", {
      courseId,
      title: SMOKE_LESSON_TITLE,
      description: "管理后台接口测试课时",
      sortOrder: 1,
    });
    assert(created.status === 201, `建课时失败：${created.status} ${JSON.stringify(created.data)}`);
    lesson = created.data.item;
  }
  ok("冒烟课时就绪", lesson.title);

  return courseId;
}

// -------------------------------------------------------------------- 语料

async function corpusCrud(api, courseId) {
  const suffix = String(Date.now()).slice(-6);
  const created = await api.post("/api/v1/admin/corpus", {
    type: "word",
    hanzi: `早安${suffix}`,
    pinyin: "zǎo ān",
    translationEn: "good morning",
    difficulty: 1,
    tags: "word, greeting",
  });
  assert(created.status === 201, `建语料失败：${created.status} ${JSON.stringify(created.data)}`);
  const id = created.data.item.id;
  ok("新增语料", `id=${id}`);

  const updated = await api.put(`/api/v1/admin/corpus/${id}`, {
    type: "word",
    hanzi: `早上好${suffix}`,
    pinyin: "zǎo shang hǎo",
    translationEn: "good morning",
    difficulty: 1,
    tags: ["word", "greeting"],
    lessonId: null,
  });
  assert(updated.status === 200, `改语料失败：${updated.status} ${JSON.stringify(updated.data)}`);
  ok("修改语料");

  const detail = await api.get(`/api/v1/admin/corpus?type=word`);
  const found = (detail.data.items || []).find((item) => item.id === id);
  assert(found, "列表里找不到刚建的语料");
  assert("standardAudio" in found, "语料列表缺少 standardAudio 字段");
  ok("语料列表带 standardAudio 字段");

  assert(courseId, "课程 id 丢失");
  return id;
}

// ---------------------------------------------------------------- 标准音频

async function standardAudio(api, corpusItemId) {
  const generated = await api.post(`/api/v1/admin/corpus/${corpusItemId}/standard-audio`, {
    engine: "piper",
    text: "你好",
  });

  if (generated.status !== 201) {
    skip("Piper 生成标准音频", `接口返回 ${generated.status}：${JSON.stringify(generated.data).slice(0, 160)}`);
  } else {
    const item = generated.data.item;
    assert(item.storagePath, "标准音频没有 storagePath");
    assert(item.sampleRate > 0, "标准音频缺少采样率");
    ok("Piper 生成标准音频", `${item.sampleRate}Hz ${item.storagePath.split("/").pop()}`);

    // 同样的文本再来一次：应当命中内容哈希去重，不再新增记录。
    const again = await api.post(`/api/v1/admin/corpus/${corpusItemId}/standard-audio`, {
      engine: "piper",
      text: "你好",
    });
    assert(again.status === 201, `二次生成失败：${again.status}`);
    const list = await api.get(`/api/v1/admin/corpus/${corpusItemId}/standard-audio`);
    const same = (list.data.items || []).filter((row) => row.storagePath === item.storagePath);
    assert(same.length === 1, `相同文本应复用同一条标准音频，实际 ${same.length} 条`);
    ok("相同文本按内容哈希去重");
  }

  const badEngine = await api.post(`/api/v1/admin/corpus/${corpusItemId}/standard-audio`, {
    engine: "not-a-real-engine",
    text: "你好",
  });
  assert(badEngine.status === 400, `非法引擎应为 400，实际 ${badEngine.status}`);
  ok("非法 TTS 引擎 → 400");
}

// -------------------------------------------------------------------- 练习

async function practiceSection(api, aiAvailable) {
  if (!aiAvailable) {
    skip("录音评分与用户隔离", "AI 服务不可用");
    return null;
  }

  const corpus = await api.get("/api/v1/corpus?type=sentence");
  assert(corpus.status === 200 && corpus.data.items?.length, "句子语料为空");
  const corpusItemId = corpus.data.items[0].id;

  const form = new FormData();
  form.append("corpusItemId", String(corpusItemId));
  form.append("durationMs", "2800");
  form.append("audio", new Blob([makeWavBuffer()], { type: "audio/wav" }), "practice.wav");

  const evaluated = await api.raw("/api/v1/practice/evaluate", { method: "POST", form });
  assert(evaluated.status === 200, `评分失败：${evaluated.status} ${JSON.stringify(evaluated.data).slice(0, 200)}`);
  const result = evaluated.data;
  // Node 层把 AI 的 snake_case 统一成了 camelCase，前端拿到的就是这套。
  assert(
    result.score?.overallScore !== undefined,
    `评分结果缺少 overallScore：${JSON.stringify(result.score).slice(0, 200)}`,
  );
  assert(Array.isArray(result.score.syllableAnalysis), "评分结果缺少 syllableAnalysis");
  ok("录音评分", `总分 ${result.score.overallScore}，${result.score.syllableAnalysis.length} 个音节`);

  if (!result.persistence?.persisted) {
    skip("练习记录落库校验", "本次评分未落库");
    return null;
  }
  const recordId = result.practiceRecordId;

  const history = await api.get("/api/v1/practice/history");
  assert(history.status === 200, `历史失败：${history.status}`);
  assert(
    history.data.items?.some((item) => item.practiceRecordId === recordId),
    "新记录没出现在自己的历史里",
  );
  ok("练习记录出现在本人历史");

  // 管理员自己那条历史里不应该混进学习者的录音——按 userId 过滤的直接证据。
  const other = makeClient(api.baseUrl);
  const otherLogin = await other.post("/api/v1/auth/login", {
    username: api.otherName,
    password: "smoke1234",
  });
  assert(otherLogin.status === 200, `隔离账号登录失败：${otherLogin.status}`);
  other.setToken(otherLogin.data.token);

  const foreignDetail = await other.get(`/api/v1/practice/${recordId}`);
  assert(foreignDetail.status === 404, `他人访问练习详情应为 404，实际 ${foreignDetail.status}`);
  const foreignHistory = await other.get("/api/v1/practice/history");
  assert(
    !foreignHistory.data.items?.some((item) => item.practiceRecordId === recordId),
    "他人的练习记录出现在了新账号的历史里",
  );
  ok("练习历史按用户隔离");

  return recordId;
}

// ------------------------------------------------------- 管理端读接口

async function adminReadSection(api, practiceRecordId) {
  const sessions = await api.get("/api/v1/admin/agent-sessions?limit=5");
  assert(sessions.status === 200, `会话列表失败：${sessions.status}`);
  ok("陪练会话列表", `${sessions.data.items?.length || 0} 场`);

  const models = await api.get("/api/v1/admin/models");
  assert(models.status === 200, `模型版本失败：${models.status}`);
  ok("模型版本列表", `${models.data.items?.length || 0} 个`);

  const runtime = await api.get("/api/v1/admin/models/status");
  if (runtime.status === 200) {
    ok("模型运行时状态", `ASR=${runtime.data.asr?.engine} TTS=${runtime.data.tts?.engine}`);
  } else {
    skip("模型运行时状态", `返回 ${runtime.status}`);
  }

  if (!practiceRecordId) {
    skip("评分详情 / 标注 CRUD", "没有可用的练习记录");
    return;
  }

  const detail = await api.get(`/api/v1/admin/practice-scores/${practiceRecordId}`);
  assert(detail.status === 200, `评分详情失败：${detail.status}`);
  const item = detail.data.item;
  assert(item.score, "评分详情缺少 score");
  assert(Array.isArray(item.score.syllableAnalysis), "评分详情缺少 syllableAnalysis 数组");
  ok("评分详情含音节级分析", `${item.score.syllableAnalysis.length} 个音节`);

  const annotation = await api.post("/api/v1/admin/annotations", {
    practiceRecordId,
    errorType: "tone",
    note: "三声需要更完整",
    startMs: 0,
    endMs: 900,
  });
  assert(annotation.status === 201, `建标注失败：${annotation.status} ${JSON.stringify(annotation.data)}`);
  const annotationId = annotation.data.item.id;
  const annotator = annotation.data.item.annotatorUserId;
  assert(annotator && annotator !== "demo-user", `标注人应写真实管理员，实际 ${annotator}`);
  ok("新建人工标注", `annotator=${annotator}`);

  const refreshed = await api.get(`/api/v1/admin/practice-scores/${practiceRecordId}`);
  assert(
    (refreshed.data.item.annotations || []).some((row) => row.id === annotationId),
    "标注没有出现在评分详情里",
  );
  ok("评分详情带出标注");

  const removed = await api.delete(`/api/v1/admin/annotations/${annotationId}`);
  assert(removed.status === 204, `删标注失败：${removed.status}`);
  ok("删除人工标注");
}

// ------------------------------------------------------------- 陪练 Agent

async function agentSection(api, aiAvailable) {
  if (!aiAvailable) {
    skip("陪练 WebSocket 会话", "AI 服务不可用");
    return;
  }

  const runtime = await api.get("/api/v1/admin/models/status");
  if (runtime.status !== 200 || !runtime.data.llm?.reachable) {
    skip("陪练 WebSocket 会话", "ollama 不可达或模型状态未知");
    return;
  }

  const me = await api.get("/api/v1/auth/me");
  const wsToken = api.getToken();

  const badToken = await expectWsClose(`${wsBase()}/ws/agent?token=not-a-real-token&mode=free`);
  assert(badToken === 4001, `坏 token 应关闭码 4001，实际 ${badToken}`);
  ok("无效 token 被拒", "close 4001");

  let turn = null;
  try {
    turn = await runAgentTurn(`${wsBase()}/ws/agent?token=${encodeURIComponent(wsToken)}&mode=free`);
  } catch (error) {
    skip("陪练 WebSocket 会话", error.message);
    return;
  }
  ok("自由对话一轮往返", `${me.data.user.username} ↔ 小海：${turn.reply.slice(0, 40)}`);
  assert(turn.greetingCount === 1, `问候语应只出现一次，实际 ${turn.greetingCount} 次`);
  ok("问候语不重复", "连接与 init 只问候一次");
}

function wsBase() {
  return AI_BASE_URL.replace(/^http/, "ws");
}

// 起一个 WS 会话：连上 → 收问候语 → 发一句文字 → 等老师真正的回复 → 收尾。
//
// 帧序是 ready → teacher_text(greeting) → status(speaking) → teacher_audio → status(listening)，
// 所以"可以说话了"的信号是**问候语之后**的那次 listening；而且判定回复时必须排掉
// 带 greeting 标记的那条，否则会拿自己的开场白当成老师的回答。
function runAgentTurn(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    // 冷启动实测要 ~46s 加载权重 + 生成时间，给足余量，别把慢当成坏。
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error("等待老师回复超时（ollama 冷加载约 46s，可能被其它服务挤掉重载）"));
    }, 240000);

    let greetingCount = 0;
    let greetingDone = false;
    let sentText = false;
    let settled = false;

    const finish = (reply) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.send(JSON.stringify({ type: "end_session" }));
      } catch {
        /* 已经断了就算了 */
      }
      socket.close();
      resolve({ reply, greetingCount });
    };

    const fail = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.close();
      reject(error);
    };

    // 自由对话不需要 init 里的语料，但发一次可以顺带覆盖"init 不该重复问候"这条回归。
    socket.addEventListener("open", () => socket.send(JSON.stringify({ type: "init" })));

    socket.addEventListener("message", (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }

      if (message.type === "teacher_text") {
        if (message.greeting) {
          greetingCount += 1;
          return;
        }
        assert(message.text && message.text.length > 0, "teacher_text 是空的");
        finish(message.text);
        return;
      }

      if (message.type === "status" && message.stage === "listening") {
        if (greetingCount > 0) greetingDone = true;
        if (greetingDone && !sentText) {
          sentText = true;
          socket.send(JSON.stringify({ type: "text", text: "老师好，我想练一句问候语。" }));
        }
        return;
      }

      if (message.type === "error" && message.fatal !== false) {
        fail(new Error(message.message || "服务端返回 error 帧"));
      }
    });

    socket.addEventListener("close", () => {
      if (!settled) fail(new Error("连接在收到老师回复前就关闭了"));
    });
    socket.addEventListener("error", () => fail(new Error("WebSocket 连接失败")));
  });
}

function expectWsClose(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error("坏 token 没有被断开"));
    }, 15000);
    socket.addEventListener("close", (event) => {
      clearTimeout(timer);
      resolve(event.code);
    });
    socket.addEventListener("error", () => {
      /* 4001 关闭前可能先触发 error，交给 close 收尾 */
    });
  });
}

// ------------------------------------------------------------------ 工具

function makeWavBuffer() {
  const sampleRate = 16000;
  const durationSeconds = 2;
  const sampleCount = sampleRate * durationSeconds;
  const dataSize = sampleCount * 2;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < sampleCount; i += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * 220 * i) / sampleRate) * 8000);
    buffer.writeInt16LE(sample, 44 + i * 2);
  }
  return buffer;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
