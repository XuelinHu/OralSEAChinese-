import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import cors from "cors";
import express from "express";
import multer from "multer";

import {
  evaluatePronunciationAudio,
  synthesizeTts,
  fetchModelVersions,
  fetchModelStatus,
  createTrainingTask,
} from "./aiClient.js";
import {
  healthCheckDatabase,
  createCourse,
  createAnnotation,
  createCorpusItem,
  createLesson,
  createUser,
  createStandardAudioAsset,
  createAgentSession,
  appendAgentMessage,
  deleteCorpusItem,
  deleteAnnotation,
  deleteCourse,
  deleteLesson,
  deleteUser,
  endAgentSession,
  findUserByUsername,
  getAgentSessionWithMessages,
  getPracticeScore,
  getPracticeDetail,
  getCorpusItem,
  getUserById,
  listAgentSessions,
  listCorpusItems,
  listCourses,
  listAnnotations,
  listLessons,
  listPracticeScores,
  listPracticeHistory,
  listStandardAudio,
  listUsers,
  presentScore,
  savePracticeEvaluation,
  updateCourse,
  updateAnnotation,
  updateCorpusItem,
  updateLesson,
  updateUser,
} from "./repository.js";
import { config, TTS_ENGINES } from "./config.js";
import {
  adminOnly,
  authRequired,
  hashPassword,
  internalRequired,
  presentUser,
  signToken,
  verifyPassword,
} from "./auth.js";

const uploadRoot = path.resolve(process.cwd(), config.uploadDir);
fs.mkdirSync(uploadRoot, { recursive: true });
// Chrome 报 audio/webm;codecs=opus，Safari 报 audio/mp4，个别环境给 octet-stream，
// 因此不做白名单硬拒，只挡明显不是音视频的类型。
const REJECTED_MIME = /^(text\/|image\/|application\/(json|pdf|zip|x-httpd-php))/i;

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => callback(null, uploadRoot),
    filename: (_req, file, callback) => {
      const safeName = file.originalname.replace(/[^\w.-]/g, "_");
      callback(null, `${Date.now()}-${crypto.randomUUID()}-${safeName}`);
    },
  }),
  limits: { fileSize: config.maxUploadBytes, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (REJECTED_MIME.test(file.mimetype || "")) {
      callback(Object.assign(new Error(`不支持的音频类型：${file.mimetype}`), { status: 400 }));
      return;
    }
    callback(null, true);
  },
});

const ALLOWED_ROLES = new Set(["learner", "teacher", "admin"]);

function normalizeRole(role) {
  return ALLOWED_ROLES.has(role) ? role : "learner";
}

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: "2mb" }));
  app.use("/uploads", express.static(uploadRoot));

  // 管理端接口统一要求管理员身份，避免逐个路由遗漏。
  app.use("/api/v1/admin", ...adminOnly);

  app.get("/health", async (_req, res, next) => {
    try {
      let database;
      try {
        database = await healthCheckDatabase();
      } catch (error) {
        database = { connected: false, mode: "postgresql", error: error.message };
      }
      res.json({ status: "ok", service: "backend-node", database });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/v1/auth/register", async (req, res, next) => {
    try {
      const username = String(req.body.username || "").trim();
      const password = String(req.body.password || "");

      if (username.length < 3 || username.length > 64) {
        res.status(400).json({ error: "用户名长度需在 3 到 64 个字符之间" });
        return;
      }
      if (password.length < 6) {
        res.status(400).json({ error: "密码至少需要 6 个字符" });
        return;
      }
      if (await findUserByUsername(username)) {
        res.status(409).json({ error: "该用户名已被注册" });
        return;
      }

      const user = await createUser({
        username,
        passwordHash: hashPassword(password),
        displayName: req.body.displayName || username,
        role: "learner",
        nativeLanguage: req.body.nativeLanguage || null,
        country: req.body.country || "Malaysia",
      });
      res.status(201).json({ token: signToken(user), user: presentUser(user) });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/v1/auth/login", async (req, res, next) => {
    try {
      const username = String(req.body.username || "").trim();
      const password = String(req.body.password || "");
      const user = await findUserByUsername(username);

      // 用户名不存在与密码错误返回同一提示，避免账号枚举。
      if (!user || !verifyPassword(password, user.passwordHash)) {
        res.status(401).json({ error: "用户名或密码错误" });
        return;
      }
      if (!user.isActive) {
        res.status(403).json({ error: "账号已被停用，请联系管理员" });
        return;
      }
      res.json({ token: signToken(user), user: presentUser(user) });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/v1/auth/me", authRequired, (req, res) => {
    res.json({ user: presentUser(req.user) });
  });

  app.get("/api/v1/courses", async (_req, res, next) => {
    try {
      res.json({ items: await listCourses() });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/v1/courses/:courseId/lessons", async (req, res, next) => {
    try {
      res.json({ items: await listLessons(req.params.courseId) });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/v1/corpus", async (req, res, next) => {
    try {
      res.json({
        items: await listCorpusItems({
          type: req.query.type,
          lessonId: req.query.lessonId,
        }),
      });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/v1/admin/corpus", async (req, res, next) => {
    try {
      res.json({
        items: await listCorpusItems({
          type: req.query.type,
          lessonId: req.query.lessonId,
        }),
      });
    } catch (error) {
      next(error);
    }
  });

  // ------------------------------------------------------------ 用户管理

  app.get("/api/v1/admin/users", async (_req, res, next) => {
    try {
      res.json({ items: (await listUsers()).map(presentUser) });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/v1/admin/users", async (req, res, next) => {
    try {
      const username = String(req.body.username || "").trim();
      const password = String(req.body.password || "");
      if (username.length < 3 || username.length > 64) {
        res.status(400).json({ error: "用户名长度需在 3 到 64 个字符之间" });
        return;
      }
      if (password.length < 6) {
        res.status(400).json({ error: "密码至少需要 6 个字符" });
        return;
      }
      if (await findUserByUsername(username)) {
        res.status(409).json({ error: "该用户名已存在" });
        return;
      }
      const user = await createUser({
        username,
        passwordHash: hashPassword(password),
        displayName: req.body.displayName || username,
        role: normalizeRole(req.body.role),
        nativeLanguage: req.body.nativeLanguage || null,
        country: req.body.country || null,
      });
      res.status(201).json({ item: presentUser(user) });
    } catch (error) {
      next(error);
    }
  });

  app.put("/api/v1/admin/users/:id", async (req, res, next) => {
    try {
      const payload = {};
      if (req.body.displayName !== undefined) payload.displayName = req.body.displayName;
      if (req.body.role !== undefined) payload.role = normalizeRole(req.body.role);
      if (req.body.nativeLanguage !== undefined) payload.nativeLanguage = req.body.nativeLanguage;
      if (req.body.country !== undefined) payload.country = req.body.country;
      if (req.body.isActive !== undefined) payload.isActive = Boolean(req.body.isActive);
      if (req.body.password) {
        if (String(req.body.password).length < 6) {
          res.status(400).json({ error: "密码至少需要 6 个字符" });
          return;
        }
        payload.passwordHash = hashPassword(String(req.body.password));
      }

      if (req.params.id === req.user.id && payload.isActive === false) {
        res.status(400).json({ error: "不能停用当前登录的管理员账号" });
        return;
      }

      const user = await updateUser(req.params.id, payload);
      if (!user) {
        res.status(404).json({ error: "用户不存在" });
        return;
      }
      res.json({ item: presentUser(user) });
    } catch (error) {
      next(error);
    }
  });

  app.delete("/api/v1/admin/users/:id", async (req, res, next) => {
    try {
      if (req.params.id === req.user.id) {
        res.status(400).json({ error: "不能删除当前登录的账号" });
        return;
      }
      const deleted = await deleteUser(req.params.id);
      if (!deleted) {
        res.status(404).json({ error: "用户不存在" });
        return;
      }
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  // -------------------------------------------------------- 标准发音音频

  app.get("/api/v1/admin/corpus/:id/standard-audio", async (req, res, next) => {
    try {
      res.json({ items: await listStandardAudio(req.params.id) });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/v1/admin/corpus/:id/standard-audio", async (req, res, next) => {
    try {
      const corpusItem = await getCorpusItem(req.params.id);
      if (!corpusItem) {
        res.status(404).json({ error: "语料不存在" });
        return;
      }
      // 没传 engine 就用配置里的默认值；但传了一个不认识的值要直接报错——
      // 静默回退会让"选错引擎"变成听不出来的 bug（以为是 edge，其实是 piper）。
      const requestedEngine = req.body.engine;
      if (requestedEngine !== undefined && !TTS_ENGINES.includes(requestedEngine)) {
        res.status(400).json({ error: `不支持的合成引擎：${requestedEngine}（可选 ${TTS_ENGINES.join(" / ")}）` });
        return;
      }
      const engine = requestedEngine || config.ttsEngine;
      const text = String(req.body.text || corpusItem.hanzi).trim();
      if (!text) {
        res.status(400).json({ error: "缺少待合成文本" });
        return;
      }

      const synthesis = await synthesizeTts(text, engine);
      const filename = `${synthesis.contentHash}.wav`;
      const targetDir = path.join(uploadRoot, "standard");
      fs.mkdirSync(targetDir, { recursive: true });
      const targetPath = path.join(targetDir, filename);
      if (!fs.existsSync(targetPath)) {
        fs.writeFileSync(targetPath, synthesis.buffer);
      }

      const item = await createStandardAudioAsset({
        corpusItemId: corpusItem.id,
        storagePath: `/uploads/standard/${filename}`,
        mimeType: "audio/wav",
        durationMs: synthesis.durationMs,
        sampleRate: synthesis.sampleRate,
      });
      res.status(201).json({ item, engine: synthesis.engine });
    } catch (error) {
      next(error);
    }
  });

  app.post(
    "/api/v1/admin/corpus/:id/standard-audio/upload",
    upload.single("audio"),
    async (req, res, next) => {
      try {
        if (!req.file) {
          res.status(400).json({ error: "缺少音频文件" });
          return;
        }
        const corpusItem = await getCorpusItem(req.params.id);
        if (!corpusItem) {
          res.status(404).json({ error: "语料不存在" });
          return;
        }
        const item = await createStandardAudioAsset({
          corpusItemId: corpusItem.id,
          storagePath: `/uploads/${req.file.filename}`,
          mimeType: req.file.mimetype || "audio/wav",
          durationMs: Number(req.body.durationMs || 0) || null,
          sampleRate: Number(req.body.sampleRate || 0) || null,
        });
        res.status(201).json({ item });
      } catch (error) {
        next(error);
      }
    },
  );

  // ---------------------------------------------------------- 陪练会话

  app.get("/api/v1/admin/agent-sessions", async (req, res, next) => {
    try {
      const limit = Math.min(Number(req.query.limit || 50), 200);
      res.json({ items: await listAgentSessions(limit) });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/v1/admin/agent-sessions/:id", async (req, res, next) => {
    try {
      const item = await getAgentSessionWithMessages(req.params.id);
      if (!item) {
        res.status(404).json({ error: "会话不存在" });
        return;
      }
      res.json({ item });
    } catch (error) {
      next(error);
    }
  });

  // ---------------------------------------------------------- 模型管理

  app.get("/api/v1/admin/models", async (_req, res, next) => {
    try {
      res.json(await fetchModelVersions());
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/v1/admin/models/status", async (_req, res, next) => {
    try {
      res.json(await fetchModelStatus());
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/v1/admin/models/train", async (req, res, next) => {
    try {
      res.status(201).json(await createTrainingTask(req.body));
    } catch (error) {
      next(error);
    }
  });

  // ------------------------------------------------ 内部接口（FastAPI 调用）

  app.post("/api/v1/internal/agent-sessions", internalRequired, async (req, res, next) => {
    try {
      const item = await createAgentSession({
        id: req.body.sessionId,
        userId: req.body.userId,
        mode: req.body.mode,
        corpusItemId: req.body.corpusItemId || null,
      });
      res.status(201).json({ item });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/v1/internal/agent-sessions/:id/messages", internalRequired, async (req, res, next) => {
    try {
      const item = await appendAgentMessage({
        sessionId: req.params.id,
        sender: req.body.sender,
        kind: req.body.kind,
        content: req.body.content,
        payload: req.body.payload,
      });
      res.status(201).json({ item });
    } catch (error) {
      next(error);
    }
  });

  app.put("/api/v1/internal/agent-sessions/:id", internalRequired, async (req, res, next) => {
    try {
      const item = await endAgentSession(req.params.id);
      if (!item) {
        res.status(404).json({ error: "会话不存在" });
        return;
      }
      res.json({ item });
    } catch (error) {
      next(error);
    }
  });

  // 陪练里的跟读也要进练习历史，否则这部分数据既不能被老师标注，
  // 也进不了模型校准的数据飞轮。音频与评分由 FastAPI 一起回传。
  app.post(
    "/api/v1/internal/practice-records",
    internalRequired,
    upload.single("audio"),
    async (req, res, next) => {
      try {
        const corpusItem = await getCorpusItem(req.body.corpusItemId);
        if (!corpusItem) {
          res.status(404).json({ error: "语料不存在" });
          return;
        }
        const user = await getUserById(req.body.userId);
        if (!user) {
          res.status(404).json({ error: "用户不存在" });
          return;
        }

        let score;
        try {
          score = JSON.parse(req.body.score || "{}");
        } catch {
          res.status(400).json({ error: "score 不是合法 JSON" });
          return;
        }
        if (!score || typeof score !== "object" || score.overall_score === undefined) {
          res.status(400).json({ error: "score 缺少 overall_score" });
          return;
        }

        const practiceRecordId = req.body.practiceRecordId || crypto.randomUUID();
        const audioSize = req.file?.size || 0;
        const persistence = await savePracticeEvaluation({
          practiceRecordId,
          corpusItemId: corpusItem.id,
          userId: user.id,
          audio: {
            received: audioSize > 0,
            size: audioSize,
            filename: req.file?.originalname || null,
            storagePath: audioSize > 0 ? `/uploads/${req.file.filename}` : null,
            mimeType: req.file?.mimetype || "audio/wav",
            durationMs: Number(req.body.durationMs || 0) || null,
          },
          score,
        });
        res.status(201).json({ practiceRecordId, persistence });
      } catch (error) {
        next(error);
      }
    },
  );

  app.get("/api/v1/admin/courses", async (_req, res, next) => {
    try {
      res.json({ items: await listCourses() });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/v1/admin/courses", async (req, res, next) => {
    try {
      const validationError = validateCoursePayload(req.body);
      if (validationError) {
        res.status(400).json({ error: validationError });
        return;
      }
      res.status(201).json({ item: await createCourse(req.body) });
    } catch (error) {
      next(error);
    }
  });

  app.put("/api/v1/admin/courses/:id", async (req, res, next) => {
    try {
      const validationError = validateCoursePayload(req.body);
      if (validationError) {
        res.status(400).json({ error: validationError });
        return;
      }
      const item = await updateCourse(req.params.id, req.body);
      if (!item) {
        res.status(404).json({ error: "Course not found" });
        return;
      }
      res.json({ item });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/v1/admin/courses/:courseId/lessons", async (req, res, next) => {
    try {
      res.json({ items: await listLessons(req.params.courseId) });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/v1/admin/lessons", async (req, res, next) => {
    try {
      const validationError = validateLessonPayload(req.body);
      if (validationError) {
        res.status(400).json({ error: validationError });
        return;
      }
      res.status(201).json({ item: await createLesson(req.body) });
    } catch (error) {
      next(error);
    }
  });

  app.put("/api/v1/admin/lessons/:id", async (req, res, next) => {
    try {
      const validationError = validateLessonPayload(req.body);
      if (validationError) {
        res.status(400).json({ error: validationError });
        return;
      }
      const item = await updateLesson(req.params.id, req.body);
      if (!item) {
        res.status(404).json({ error: "Lesson not found" });
        return;
      }
      res.json({ item });
    } catch (error) {
      next(error);
    }
  });

  app.delete("/api/v1/admin/courses/:id", async (req, res, next) => {
    try {
      const deleted = await deleteCourse(req.params.id);
      if (!deleted) {
        res.status(404).json({ error: "Course not found" });
        return;
      }
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  app.delete("/api/v1/admin/lessons/:id", async (req, res, next) => {
    try {
      const deleted = await deleteLesson(req.params.id);
      if (!deleted) {
        res.status(404).json({ error: "Lesson not found" });
        return;
      }
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/v1/admin/corpus", async (req, res, next) => {
    try {
      const validationError = validateCorpusPayload(req.body);
      if (validationError) {
        res.status(400).json({ error: validationError });
        return;
      }

      const item = await createCorpusItem(req.body);
      res.status(201).json({ item });
    } catch (error) {
      next(error);
    }
  });

  app.put("/api/v1/admin/corpus/:id", async (req, res, next) => {
    try {
      const validationError = validateCorpusPayload(req.body);
      if (validationError) {
        res.status(400).json({ error: validationError });
        return;
      }

      const item = await updateCorpusItem(req.params.id, req.body);
      if (!item) {
        res.status(404).json({ error: "Corpus item not found" });
        return;
      }
      res.json({ item });
    } catch (error) {
      next(error);
    }
  });

  app.delete("/api/v1/admin/corpus/:id", async (req, res, next) => {
    try {
      const deleted = await deleteCorpusItem(req.params.id);
      if (!deleted) {
        res.status(404).json({ error: "Corpus item not found" });
        return;
      }
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/v1/admin/practice-scores", async (req, res, next) => {
    try {
      const limit = Math.min(Number(req.query.limit || 50), 200);
      res.json({ items: await listPracticeScores(limit) });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/v1/admin/practice-scores/:id", async (req, res, next) => {
    try {
      const item = await getPracticeScore(req.params.id);
      if (!item) {
        res.status(404).json({ error: "Practice score not found" });
        return;
      }
      res.json({ item });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/v1/practice/history", authRequired, async (req, res, next) => {
    try {
      const limit = Math.min(Number(req.query.limit || 50), 200);
      res.json({ items: await listPracticeHistory(req.user.id, limit) });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/v1/practice/:id", authRequired, async (req, res, next) => {
    try {
      // 只能查看自己的练习记录，他人的记录一律按不存在处理。
      const item = await getPracticeDetail(req.params.id, req.user.id);
      if (!item) {
        res.status(404).json({ error: "Practice record not found" });
        return;
      }
      res.json({ item });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/v1/admin/annotations", async (req, res, next) => {
    try {
      res.json({
        items: await listAnnotations({
          practiceRecordId: req.query.practiceRecordId,
        }),
      });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/v1/admin/annotations", async (req, res, next) => {
    try {
      const validationError = validateAnnotationPayload(req.body);
      if (validationError) {
        res.status(400).json({ error: validationError });
        return;
      }
      res.status(201).json({ item: await createAnnotation(req.body, req.user.id) });
    } catch (error) {
      next(error);
    }
  });

  app.put("/api/v1/admin/annotations/:id", async (req, res, next) => {
    try {
      const validationError = validateAnnotationPayload(req.body, { requirePracticeRecordId: false });
      if (validationError) {
        res.status(400).json({ error: validationError });
        return;
      }
      const item = await updateAnnotation(req.params.id, req.body);
      if (!item) {
        res.status(404).json({ error: "Annotation not found" });
        return;
      }
      res.json({ item });
    } catch (error) {
      next(error);
    }
  });

  app.delete("/api/v1/admin/annotations/:id", async (req, res, next) => {
    try {
      const deleted = await deleteAnnotation(req.params.id);
      if (!deleted) {
        res.status(404).json({ error: "Annotation not found" });
        return;
      }
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/v1/practice/evaluate", authRequired, upload.single("audio"), async (req, res, next) => {
    try {
      const corpusItem = await getCorpusItem(req.body.corpusItemId);
      if (!corpusItem) {
        res.status(404).json({ error: "Corpus item not found" });
        return;
      }

      const practiceRecordId = crypto.randomUUID();
      const audioSize = req.file?.size || 0;
      const result = await evaluatePronunciationAudio({
        practice_record_id: practiceRecordId,
        corpus_item_id: corpusItem.id,
        corpus_type: corpusItem.type,
        hanzi: corpusItem.hanzi,
        pinyin: corpusItem.pinyin,
        audio_url: audioSize > 0 ? `/uploads/${req.file.filename}` : null,
        duration_ms: Number(req.body.durationMs || 0) || null,
      }, req.file?.path);
      const audio = {
        received: audioSize > 0,
        size: audioSize,
        filename: req.file?.originalname || null,
        storagePath: audioSize > 0 ? `/uploads/${req.file.filename}` : null,
        mimeType: req.file?.mimetype || "audio/wav",
        durationMs: Number(req.body.durationMs || 0) || null,
      };
      const persistence = await savePracticeEvaluation({
        practiceRecordId,
        corpusItemId: corpusItem.id,
        userId: req.user.id,
        audio,
        score: result,
      });

      res.json({
        practiceRecordId,
        corpusItem,
        audio,
        // result 是 AI 服务的原始 snake_case，入库用它，返回给前端要走 presentScore。
        score: presentScore(result),
        persistence,
      });
    } catch (error) {
      next(error);
    }
  });

  app.use((error, _req, res, _next) => {
    if (error?.code === "LIMIT_FILE_SIZE") {
      res.status(413).json({ error: `音频文件超过上限（${Math.round(config.maxUploadBytes / 1024 / 1024)}MB）` });
      return;
    }
    // 业务错误（400/404/409）与上游 AI 服务的 4xx 原样返回，其余按 500 处理且不泄漏堆栈。
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("[error]", error);
      // AI 服务不可用是运维可见的常见故障，保留可读原因便于前端提示与排查。
      const message = error?.name === "AiServiceError" ? error.message : "服务器内部错误";
      res.status(status === 502 ? 502 : 500).json({ error: message });
      return;
    }
    res.status(status).json({ error: error.message || "请求无法处理" });
  });

  return app;
}

function validateCoursePayload(payload) {
  if (!payload.title || typeof payload.title !== "string") {
    return "title is required";
  }
  return null;
}

function validateLessonPayload(payload) {
  if (!payload.courseId || typeof payload.courseId !== "string") {
    return "courseId is required";
  }
  if (!payload.title || typeof payload.title !== "string") {
    return "title is required";
  }
  return null;
}

function validateCorpusPayload(payload) {
  const allowedTypes = new Set(["pinyin", "word", "sentence"]);
  if (!allowedTypes.has(payload.type)) {
    return "type must be one of pinyin, word, sentence";
  }
  if (!payload.hanzi || typeof payload.hanzi !== "string") {
    return "hanzi is required";
  }
  if (!payload.pinyin || typeof payload.pinyin !== "string") {
    return "pinyin is required";
  }
  const difficulty = Number(payload.difficulty || 1);
  if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 5) {
    return "difficulty must be an integer between 1 and 5";
  }
  return null;
}

function validateAnnotationPayload(payload, options = { requirePracticeRecordId: true }) {
  if (options.requirePracticeRecordId && (!payload.practiceRecordId || typeof payload.practiceRecordId !== "string")) {
    return "practiceRecordId is required";
  }
  const allowedTypes = new Set(["initial", "final", "tone", "fluency", "pronunciation", "other"]);
  if (!allowedTypes.has(payload.errorType)) {
    return "errorType must be one of initial, final, tone, fluency, pronunciation, other";
  }
  return null;
}
