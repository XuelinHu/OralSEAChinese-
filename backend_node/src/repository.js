import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";

import { config } from "./config.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const corpusPath = path.join(__dirname, "data", "corpus.json");
const corpus = JSON.parse(fs.readFileSync(corpusPath, "utf8"));
const courses = [
  {
    id: "11111111-1111-1111-1111-111111111111",
    title: "中文发音入门",
    description: "面向马来西亚学习者的拼音、词语和句子发音练习。",
    levelCode: "beginner",
    sortOrder: 1,
    isPublished: true,
    lessonCount: 3,
  },
];
const lessons = [
  {
    id: "22222222-2222-2222-2222-222222222221",
    courseId: "11111111-1111-1111-1111-111111111111",
    title: "声调基础",
    description: "练习普通话四声与轻声。",
    sortOrder: 1,
  },
  {
    id: "22222222-2222-2222-2222-222222222222",
    courseId: "11111111-1111-1111-1111-111111111111",
    title: "常用词语",
    description: "练习日常交流高频词语。",
    sortOrder: 2,
  },
  {
    id: "22222222-2222-2222-2222-222222222223",
    courseId: "11111111-1111-1111-1111-111111111111",
    title: "日常句子",
    description: "练习完整句子的连读、停顿和语调。",
    sortOrder: 3,
  },
];
const annotations = [];

const pool = config.databaseUrl ? new Pool({ connectionString: config.databaseUrl }) : null;

function hasDatabase() {
  return Boolean(pool);
}

function mapUser(row) {
  return {
    id: row.id,
    username: row.username,
    passwordHash: row.password_hash,
    displayName: row.display_name,
    role: row.role,
    nativeLanguage: row.native_language,
    country: row.country,
    isActive: row.is_active !== false,
    createdAt: row.created_at,
  };
}

function mapCourse(row) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    levelCode: row.level_code,
    lessonCount: Number(row.lesson_count || 0),
  };
}

function mapLesson(row) {
  return {
    id: row.id,
    courseId: row.course_id,
    title: row.title,
    description: row.description,
    sortOrder: row.sort_order,
  };
}

function mapCorpusItem(row) {
  return {
    id: row.id,
    lessonId: row.lesson_id,
    type: row.item_type,
    hanzi: row.hanzi,
    pinyin: row.pinyin,
    translationEn: row.translation_en || "",
    difficulty: row.difficulty,
    tags: row.tags || [],
    standardAudio: row.standard_storage_path
      ? {
          storagePath: row.standard_storage_path,
          mimeType: row.standard_mime_type || "audio/wav",
          durationMs: row.standard_duration_ms,
        }
      : null,
  };
}

// 语料查询统一带出最近一条标准音频（audio_type='standard'），供学习者端试听。
const CORPUS_STANDARD_AUDIO_JOIN = `
  LEFT JOIN LATERAL (
    SELECT aa.storage_path, aa.mime_type, aa.duration_ms
    FROM audio_asset aa
    WHERE aa.corpus_item_id = ci.id AND aa.audio_type = 'standard'
    ORDER BY aa.created_at DESC
    LIMIT 1
  ) std ON TRUE
`;

const CORPUS_COLUMNS = `
  ci.id, ci.lesson_id, ci.item_type, ci.hanzi, ci.pinyin, ci.translation_en, ci.difficulty, ci.tags,
  std.storage_path AS standard_storage_path,
  std.mime_type AS standard_mime_type,
  std.duration_ms AS standard_duration_ms
`;

function normalizeTags(tags) {
  if (Array.isArray(tags)) {
    return tags.map((tag) => String(tag).trim()).filter(Boolean);
  }
  if (typeof tags === "string") {
    return tags
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean);
  }
  return [];
}

function mapAnnotation(row) {
  return {
    id: row.id,
    practiceRecordId: row.practice_record_id,
    annotatorUserId: row.annotator_user_id,
    errorType: row.error_type,
    note: row.note || "",
    startMs: row.start_ms,
    endMs: row.end_ms,
    createdAt: row.created_at,
  };
}

export async function healthCheckDatabase() {
  if (!pool) {
    return { connected: false, mode: "json-seed" };
  }
  const result = await pool.query("SELECT 1 AS ok");
  return { connected: result.rows[0].ok === 1, mode: "postgresql" };
}

export async function listCourses() {
  if (hasDatabase()) {
    const result = await pool.query(`
      SELECT
        c.id,
        c.title,
        c.description,
        c.level_code,
        COUNT(l.id) AS lesson_count
      FROM course c
      LEFT JOIN lesson l ON l.course_id = c.id
      WHERE c.is_published = TRUE
      GROUP BY c.id
      ORDER BY c.sort_order ASC, c.created_at ASC
    `);
    return result.rows.map(mapCourse);
  }

  return courses.map((course) => ({
    ...course,
    lessonCount: lessons.filter((lesson) => lesson.courseId === course.id).length,
  }));
}

export async function createCourse(payload) {
  const course = {
    id: crypto.randomUUID(),
    title: payload.title,
    description: payload.description || "",
    levelCode: payload.levelCode || "beginner",
    sortOrder: Number(payload.sortOrder || 0),
    isPublished: payload.isPublished ?? true,
  };

  if (hasDatabase()) {
    const result = await pool.query(
      `
        INSERT INTO course (id, title, description, level_code, sort_order, is_published)
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id, title, description, level_code, 0 AS lesson_count
      `,
      [course.id, course.title, course.description, course.levelCode, course.sortOrder, course.isPublished],
    );
    return mapCourse(result.rows[0]);
  }

  courses.push({ ...course, lessonCount: 0 });
  return { ...course, lessonCount: 0 };
}

export async function updateCourse(id, payload) {
  if (!hasDatabase()) {
    const index = courses.findIndex((course) => course.id === id);
    if (index < 0) return null;
    courses[index] = {
      ...courses[index],
      title: payload.title,
      description: payload.description || "",
      levelCode: payload.levelCode || "beginner",
      sortOrder: Number(payload.sortOrder || 0),
      isPublished: payload.isPublished ?? true,
    };
    return {
      ...courses[index],
      lessonCount: lessons.filter((lesson) => lesson.courseId === id).length,
    };
  }

  const result = await pool.query(
    `
      UPDATE course
      SET title = $2,
          description = $3,
          level_code = $4,
          sort_order = $5,
          is_published = $6
      WHERE id = $1
      RETURNING id, title, description, level_code, 0 AS lesson_count
    `,
    [
      id,
      payload.title,
      payload.description || "",
      payload.levelCode || "beginner",
      Number(payload.sortOrder || 0),
      payload.isPublished ?? true,
    ],
  );
  return result.rows[0] ? mapCourse(result.rows[0]) : null;
}

// 删课程会级联删掉它的课时（lesson.course_id 是 ON DELETE CASCADE），
// 课时下的语料只是解除归属（corpus_item.lesson_id 是 ON DELETE SET NULL），不会被删。
export async function deleteCourse(id) {
  if (hasDatabase()) {
    const result = await pool.query("DELETE FROM course WHERE id = $1 RETURNING id", [id]);
    return result.rowCount > 0;
  }

  const index = courses.findIndex((course) => course.id === id);
  if (index < 0) return false;
  courses.splice(index, 1);
  for (let i = lessons.length - 1; i >= 0; i -= 1) {
    if (lessons[i].courseId === id) lessons.splice(i, 1);
  }
  return true;
}

export async function deleteLesson(id) {
  if (hasDatabase()) {
    const result = await pool.query("DELETE FROM lesson WHERE id = $1 RETURNING id", [id]);
    return result.rowCount > 0;
  }

  const index = lessons.findIndex((lesson) => lesson.id === id);
  if (index < 0) return false;
  lessons.splice(index, 1);
  return true;
}

export async function listLessons(courseId) {
  if (hasDatabase()) {
    const result = await pool.query(
      `
        SELECT id, course_id, title, description, sort_order
        FROM lesson
        WHERE course_id = $1
        ORDER BY sort_order ASC, created_at ASC
      `,
      [courseId],
    );
    return result.rows.map(mapLesson);
  }

  return lessons
    .filter((lesson) => lesson.courseId === courseId)
    .sort((first, second) => first.sortOrder - second.sortOrder);
}

export async function createLesson(payload) {
  const lesson = {
    id: crypto.randomUUID(),
    courseId: payload.courseId,
    title: payload.title,
    description: payload.description || "",
    sortOrder: Number(payload.sortOrder || 0),
  };

  if (hasDatabase()) {
    const result = await pool.query(
      `
        INSERT INTO lesson (id, course_id, title, description, sort_order)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id, course_id, title, description, sort_order
      `,
      [lesson.id, lesson.courseId, lesson.title, lesson.description, lesson.sortOrder],
    );
    return mapLesson(result.rows[0]);
  }

  lessons.push(lesson);
  return lesson;
}

export async function updateLesson(id, payload) {
  if (!hasDatabase()) {
    const index = lessons.findIndex((lesson) => lesson.id === id);
    if (index < 0) return null;
    lessons[index] = {
      ...lessons[index],
      courseId: payload.courseId,
      title: payload.title,
      description: payload.description || "",
      sortOrder: Number(payload.sortOrder || 0),
    };
    return lessons[index];
  }

  const result = await pool.query(
    `
      UPDATE lesson
      SET course_id = $2,
          title = $3,
          description = $4,
          sort_order = $5
      WHERE id = $1
      RETURNING id, course_id, title, description, sort_order
    `,
    [id, payload.courseId, payload.title, payload.description || "", Number(payload.sortOrder || 0)],
  );
  return result.rows[0] ? mapLesson(result.rows[0]) : null;
}

export async function listCorpusItems(filters = {}) {
  if (hasDatabase()) {
    const conditions = [];
    const values = [];

    if (filters.type) {
      values.push(filters.type);
      conditions.push(`ci.item_type = $${values.length}`);
    }
    if (filters.lessonId) {
      values.push(filters.lessonId);
      conditions.push(`ci.lesson_id = $${values.length}`);
    }

    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const result = await pool.query(
      `
        SELECT ${CORPUS_COLUMNS}
        FROM corpus_item ci
        ${CORPUS_STANDARD_AUDIO_JOIN}
        ${where}
        ORDER BY ci.difficulty ASC, ci.created_at ASC
      `,
      values,
    );
    return result.rows.map(mapCorpusItem);
  }

  return corpus.filter((item) => {
    if (filters.type && item.type !== filters.type) {
      return false;
    }
    if (filters.lessonId && item.lessonId !== filters.lessonId) {
      return false;
    }
    return true;
  });
}

export async function getCorpusItem(id) {
  if (hasDatabase()) {
    const result = await pool.query(
      `
        SELECT ${CORPUS_COLUMNS}
        FROM corpus_item ci
        ${CORPUS_STANDARD_AUDIO_JOIN}
        WHERE ci.id = $1
      `,
      [id],
    );
    return result.rows[0] ? mapCorpusItem(result.rows[0]) : null;
  }

  return corpus.find((item) => item.id === id) || null;
}

export async function createCorpusItem(payload) {
  const item = {
    id: crypto.randomUUID(),
    lessonId: payload.lessonId || null,
    type: payload.type,
    hanzi: payload.hanzi,
    pinyin: payload.pinyin,
    translationEn: payload.translationEn || "",
    difficulty: Number(payload.difficulty || 1),
    tags: normalizeTags(payload.tags),
  };

  if (hasDatabase()) {
    const result = await pool.query(
      `
        INSERT INTO corpus_item (
          id,
          lesson_id,
          item_type,
          hanzi,
          pinyin,
          translation_en,
          difficulty,
          tags
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING id, lesson_id, item_type, hanzi, pinyin, translation_en, difficulty, tags
      `,
      [
        item.id,
        item.lessonId,
        item.type,
        item.hanzi,
        item.pinyin,
        item.translationEn,
        item.difficulty,
        item.tags,
      ],
    );
    return mapCorpusItem(result.rows[0]);
  }

  corpus.push(item);
  return item;
}

export async function updateCorpusItem(id, payload) {
  if (hasDatabase()) {
    const existing = await getCorpusItem(id);
    if (!existing) {
      return null;
    }

    const next = {
      lessonId: payload.lessonId ?? existing.lessonId,
      type: payload.type ?? existing.type,
      hanzi: payload.hanzi ?? existing.hanzi,
      pinyin: payload.pinyin ?? existing.pinyin,
      translationEn: payload.translationEn ?? existing.translationEn,
      difficulty: Number(payload.difficulty ?? existing.difficulty),
      tags: payload.tags === undefined ? existing.tags : normalizeTags(payload.tags),
    };

    const result = await pool.query(
      `
        UPDATE corpus_item
        SET lesson_id = $2,
            item_type = $3,
            hanzi = $4,
            pinyin = $5,
            translation_en = $6,
            difficulty = $7,
            tags = $8
        WHERE id = $1
        RETURNING id, lesson_id, item_type, hanzi, pinyin, translation_en, difficulty, tags
      `,
      [
        id,
        next.lessonId,
        next.type,
        next.hanzi,
        next.pinyin,
        next.translationEn,
        next.difficulty,
        next.tags,
      ],
    );
    return mapCorpusItem(result.rows[0]);
  }

  const index = corpus.findIndex((item) => item.id === id);
  if (index < 0) {
    return null;
  }
  corpus[index] = {
    ...corpus[index],
    ...payload,
    difficulty: Number(payload.difficulty ?? corpus[index].difficulty),
    tags: payload.tags === undefined ? corpus[index].tags : normalizeTags(payload.tags),
  };
  return corpus[index];
}

export async function deleteCorpusItem(id) {
  if (hasDatabase()) {
    const result = await pool.query("DELETE FROM corpus_item WHERE id = $1 RETURNING id", [id]);
    return result.rowCount > 0;
  }

  const index = corpus.findIndex((item) => item.id === id);
  if (index < 0) {
    return false;
  }
  corpus.splice(index, 1);
  return true;
}

export async function listPracticeScores(limit = 50) {
  if (!hasDatabase()) {
    return [];
  }

  const result = await pool.query(
    `
      SELECT
        pr.id AS practice_record_id,
        pr.created_at,
        ci.hanzi,
        ci.pinyin,
        ci.item_type,
        ps.model_version,
        ps.overall_score,
        ps.accuracy_score,
        ps.fluency_score,
        ps.tone_score
      FROM practice_record pr
      JOIN corpus_item ci ON ci.id = pr.corpus_item_id
      JOIN pronunciation_score ps ON ps.practice_record_id = pr.id
      ORDER BY pr.created_at DESC
      LIMIT $1
    `,
    [limit],
  );

  return result.rows.map((row) => ({
    practiceRecordId: row.practice_record_id,
    createdAt: row.created_at,
    hanzi: row.hanzi,
    pinyin: row.pinyin,
    type: row.item_type,
    modelVersion: row.model_version,
    overallScore: Number(row.overall_score),
    accuracyScore: Number(row.accuracy_score),
    fluencyScore: Number(row.fluency_score),
    toneScore: Number(row.tone_score),
  }));
}

export async function listPracticeHistory(userId, limit = 50) {
  if (!hasDatabase() || !userId) {
    return [];
  }

  const result = await pool.query(
    `
      SELECT
        pr.id AS practice_record_id,
        pr.created_at,
        aa.storage_path,
        aa.duration_ms,
        ci.id AS corpus_item_id,
        ci.hanzi,
        ci.pinyin,
        ci.item_type,
        ps.overall_score,
        ps.accuracy_score,
        ps.fluency_score,
        ps.tone_score
      FROM practice_record pr
      JOIN corpus_item ci ON ci.id = pr.corpus_item_id
      LEFT JOIN audio_asset aa ON aa.id = pr.learner_audio_id
      JOIN pronunciation_score ps ON ps.practice_record_id = pr.id
      WHERE pr.user_id = $1
      ORDER BY pr.created_at DESC
      LIMIT $2
    `,
    [userId, limit],
  );

  return result.rows.map((row) => ({
    practiceRecordId: row.practice_record_id,
    createdAt: row.created_at,
    audioUrl: row.storage_path,
    durationMs: row.duration_ms,
    corpusItem: {
      id: row.corpus_item_id,
      hanzi: row.hanzi,
      pinyin: row.pinyin,
      type: row.item_type,
    },
    score: {
      overallScore: Number(row.overall_score),
      accuracyScore: Number(row.accuracy_score),
      fluencyScore: Number(row.fluency_score),
      toneScore: Number(row.tone_score),
    },
  }));
}

// 学习者视角：只能看自己的练习记录。
export async function getPracticeDetail(id, userId) {
  return queryPracticeScore(id, userId);
}

// 管理端视角：可查看任意学习者的练习记录。
export async function getPracticeScore(id) {
  return queryPracticeScore(id, null);
}

async function queryPracticeScore(id, userId) {
  if (!hasDatabase()) {
    return null;
  }

  const values = [id];
  let ownerFilter = "";
  if (userId) {
    values.push(userId);
    ownerFilter = `AND pr.user_id = $${values.length}`;
  }

  const result = await pool.query(
    `
      SELECT
        pr.id AS practice_record_id,
        pr.created_at,
        aa.storage_path,
        aa.mime_type,
        aa.duration_ms,
        ci.id AS corpus_item_id,
        ci.hanzi,
        ci.pinyin,
        ci.item_type,
        ps.model_version,
        ps.overall_score,
        ps.accuracy_score,
        ps.fluency_score,
        ps.tone_score,
        ps.feedback,
        ps.syllable_analysis
      FROM practice_record pr
      JOIN corpus_item ci ON ci.id = pr.corpus_item_id
      LEFT JOIN audio_asset aa ON aa.id = pr.learner_audio_id
      JOIN pronunciation_score ps ON ps.practice_record_id = pr.id
      WHERE pr.id = $1
      ${ownerFilter}
    `,
    values,
  );
  const row = result.rows[0];
  if (!row) return null;
  const annotationResult = await pool.query(
    `
      SELECT id, practice_record_id, annotator_user_id, error_type, note, start_ms, end_ms, created_at
      FROM corpus_annotation
      WHERE practice_record_id = $1
      ORDER BY created_at DESC
    `,
    [id],
  );

  return {
    practiceRecordId: row.practice_record_id,
    createdAt: row.created_at,
    audio: {
      storagePath: row.storage_path,
      mimeType: row.mime_type,
      durationMs: row.duration_ms,
    },
    corpusItem: {
      id: row.corpus_item_id,
      hanzi: row.hanzi,
      pinyin: row.pinyin,
      type: row.item_type,
    },
    score: {
      modelVersion: row.model_version,
      overallScore: Number(row.overall_score),
      accuracyScore: Number(row.accuracy_score),
      fluencyScore: Number(row.fluency_score),
      toneScore: Number(row.tone_score),
      feedback: row.feedback,
      syllableAnalysis: mapSyllableAnalysis(row.syllable_analysis),
    },
    annotations: annotationResult.rows.map(mapAnnotation),
  };
}

// AI 服务返回的评分是 snake_case，且只在落库前是原始形态。
// 对外一律用这个函数转成 camelCase，避免 POST /practice/evaluate 与
// GET /practice/:id 返回两种命名风格。
export function presentScore(score = {}) {
  return {
    modelVersion: score.model_version ?? null,
    overallScore: Number(score.overall_score ?? 0),
    accuracyScore: Number(score.accuracy_score ?? 0),
    fluencyScore: Number(score.fluency_score ?? 0),
    toneScore: Number(score.tone_score ?? 0),
    feedback: Array.isArray(score.feedback) ? score.feedback : [],
    syllableAnalysis: mapSyllableAnalysis(score.syllable_analysis),
  };
}

// AI 服务返回的音节分析在库里按原样存成 JSONB（snake_case），
// 这里转成 camelCase，保证整个 API 的字段风格一致，前端不用记两套命名。
function mapSyllableAnalysis(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((item) => ({
    syllable: item.syllable ?? null,
    hanzi: item.hanzi ?? null,
    expectedTone: item.expected_tone ?? null,
    predictedTone: item.predicted_tone ?? null,
    startMs: Number(item.start_ms ?? 0),
    endMs: Number(item.end_ms ?? 0),
    toneScore: Number(item.tone_score ?? 0),
    confidence: Number(item.confidence ?? 0),
    alignmentConfidence: Number(item.alignment_confidence ?? 0),
    alignmentMethod: item.alignment_method ?? null,
    message: item.message ?? "",
  }));
}

export async function listAnnotations(filters = {}) {
  if (!hasDatabase()) {
    return annotations.filter((annotation) => {
      if (filters.practiceRecordId && annotation.practiceRecordId !== filters.practiceRecordId) {
        return false;
      }
      return true;
    });
  }

  const values = [];
  const conditions = [];
  if (filters.practiceRecordId) {
    values.push(filters.practiceRecordId);
    conditions.push(`practice_record_id = $${values.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await pool.query(
    `
      SELECT id, practice_record_id, annotator_user_id, error_type, note, start_ms, end_ms, created_at
      FROM corpus_annotation
      ${where}
      ORDER BY created_at DESC
    `,
    values,
  );
  return result.rows.map(mapAnnotation);
}

export async function createAnnotation(payload, annotatorUserId) {
  const annotation = {
    id: crypto.randomUUID(),
    practiceRecordId: payload.practiceRecordId,
    annotatorUserId: annotatorUserId || null,
    errorType: payload.errorType,
    note: payload.note || "",
    startMs: payload.startMs === undefined || payload.startMs === "" ? null : Number(payload.startMs),
    endMs: payload.endMs === undefined || payload.endMs === "" ? null : Number(payload.endMs),
    createdAt: new Date().toISOString(),
  };

  if (!hasDatabase()) {
    annotations.unshift(annotation);
    return annotation;
  }

  const result = await pool.query(
    `
      INSERT INTO corpus_annotation (
        id,
        practice_record_id,
        annotator_user_id,
        error_type,
        note,
        start_ms,
        end_ms
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING id, practice_record_id, annotator_user_id, error_type, note, start_ms, end_ms, created_at
    `,
    [
      annotation.id,
      annotation.practiceRecordId,
      annotation.annotatorUserId,
      annotation.errorType,
      annotation.note,
      annotation.startMs,
      annotation.endMs,
    ],
  );
  return mapAnnotation(result.rows[0]);
}

export async function updateAnnotation(id, payload) {
  if (!hasDatabase()) {
    const index = annotations.findIndex((annotation) => annotation.id === id);
    if (index < 0) return null;
    annotations[index] = {
      ...annotations[index],
      errorType: payload.errorType,
      note: payload.note || "",
      startMs: payload.startMs === undefined || payload.startMs === "" ? null : Number(payload.startMs),
      endMs: payload.endMs === undefined || payload.endMs === "" ? null : Number(payload.endMs),
    };
    return annotations[index];
  }

  const result = await pool.query(
    `
      UPDATE corpus_annotation
      SET error_type = $2,
          note = $3,
          start_ms = $4,
          end_ms = $5
      WHERE id = $1
      RETURNING id, practice_record_id, annotator_user_id, error_type, note, start_ms, end_ms, created_at
    `,
    [
      id,
      payload.errorType,
      payload.note || "",
      payload.startMs === undefined || payload.startMs === "" ? null : Number(payload.startMs),
      payload.endMs === undefined || payload.endMs === "" ? null : Number(payload.endMs),
    ],
  );
  return result.rows[0] ? mapAnnotation(result.rows[0]) : null;
}

export async function deleteAnnotation(id) {
  if (!hasDatabase()) {
    const index = annotations.findIndex((annotation) => annotation.id === id);
    if (index < 0) return false;
    annotations.splice(index, 1);
    return true;
  }

  const result = await pool.query("DELETE FROM corpus_annotation WHERE id = $1 RETURNING id", [id]);
  return result.rowCount > 0;
}

export async function savePracticeEvaluation({ practiceRecordId, corpusItemId, userId, audio, score }) {
  if (!hasDatabase()) {
    return { persisted: false, mode: "json-seed" };
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    let audioAssetId = null;
    if (audio?.received) {
      const audioResult = await client.query(
        `
          INSERT INTO audio_asset (
            corpus_item_id,
            owner_user_id,
            audio_type,
            storage_path,
            mime_type,
            duration_ms
          )
          VALUES ($1, $2, 'learner', $3, $4, $5)
          RETURNING id
        `,
        [
          corpusItemId,
          userId || null,
          audio.storagePath,
          audio.mimeType || "audio/wav",
          audio.durationMs || null,
        ],
      );
      audioAssetId = audioResult.rows[0].id;
    }

    await client.query(
      `
        INSERT INTO practice_record (id, user_id, corpus_item_id, learner_audio_id, status)
        VALUES ($1, $2, $3, $4, 'scored')
      `,
      [practiceRecordId, userId || null, corpusItemId, audioAssetId],
    );

    const scoreResult = await client.query(
      `
        INSERT INTO pronunciation_score (
          practice_record_id,
          model_version,
          overall_score,
          accuracy_score,
          fluency_score,
          tone_score,
          feedback,
          syllable_analysis
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)
        RETURNING id
      `,
      [
        practiceRecordId,
        score.model_version,
        score.overall_score,
        score.accuracy_score,
        score.fluency_score,
        score.tone_score,
        JSON.stringify(score.feedback || []),
        JSON.stringify(score.syllable_analysis || []),
      ],
    );

    await client.query("COMMIT");
    return {
      persisted: true,
      mode: "postgresql",
      audioAssetId,
      scoreId: scoreResult.rows[0].id,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------- 用户账号

export async function findUserByUsername(username) {
  if (!hasDatabase()) {
    return null;
  }
  const result = await pool.query(
    `
      SELECT id, username, password_hash, display_name, role, native_language, country, is_active, created_at
      FROM app_user
      WHERE username = $1
    `,
    [username],
  );
  return result.rows[0] ? mapUser(result.rows[0]) : null;
}

export async function getUserById(id) {
  if (!hasDatabase()) {
    return null;
  }
  const result = await pool.query(
    `
      SELECT id, username, password_hash, display_name, role, native_language, country, is_active, created_at
      FROM app_user
      WHERE id = $1
    `,
    [id],
  );
  return result.rows[0] ? mapUser(result.rows[0]) : null;
}

export async function createUser(payload) {
  const result = await pool.query(
    `
      INSERT INTO app_user (username, password_hash, display_name, role, native_language, country)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING id, username, password_hash, display_name, role, native_language, country, is_active, created_at
    `,
    [
      payload.username,
      payload.passwordHash,
      payload.displayName || payload.username,
      payload.role || "learner",
      payload.nativeLanguage || null,
      payload.country || null,
    ],
  );
  return mapUser(result.rows[0]);
}

export async function listUsers() {
  if (!hasDatabase()) {
    return [];
  }
  const result = await pool.query(
    `
      SELECT id, username, display_name, role, native_language, country, is_active, created_at
      FROM app_user
      ORDER BY created_at ASC
    `,
  );
  return result.rows.map(mapUser);
}

export async function updateUser(id, payload) {
  const values = [id];
  const assignments = [];

  const setIfPresent = (column, value) => {
    if (value === undefined) return;
    values.push(value);
    assignments.push(`${column} = $${values.length}`);
  };

  setIfPresent("display_name", payload.displayName);
  setIfPresent("role", payload.role);
  setIfPresent("native_language", payload.nativeLanguage);
  setIfPresent("country", payload.country);
  setIfPresent("is_active", payload.isActive);
  setIfPresent("password_hash", payload.passwordHash);

  if (!assignments.length) {
    return getUserById(id);
  }

  const result = await pool.query(
    `
      UPDATE app_user
      SET ${assignments.join(", ")}, updated_at = NOW()
      WHERE id = $1
      RETURNING id, username, display_name, role, native_language, country, is_active, created_at
    `,
    values,
  );
  return result.rows[0] ? mapUser(result.rows[0]) : null;
}

export async function deleteUser(id) {
  if (!hasDatabase()) {
    return false;
  }
  const result = await pool.query("DELETE FROM app_user WHERE id = $1 RETURNING id", [id]);
  return result.rowCount > 0;
}

// ------------------------------------------------------------ 标准发音音频

// 幂等写入：范读文件按内容哈希命名，重复生成同一段文本时命中
// uniq_audio_asset_standard_file（见 008 迁移），刷新元信息后返回同一行，
// 避免管理台重复点"生成范读"在库里堆出多行指向同一个 wav。
export async function createStandardAudioAsset(payload) {
  const result = await pool.query(
    `
      INSERT INTO audio_asset (
        corpus_item_id,
        owner_user_id,
        audio_type,
        storage_path,
        mime_type,
        duration_ms,
        sample_rate
      )
      VALUES ($1, NULL, 'standard', $2, $3, $4, $5)
      ON CONFLICT (corpus_item_id, storage_path) WHERE audio_type = 'standard'
      DO UPDATE SET
        mime_type = EXCLUDED.mime_type,
        duration_ms = COALESCE(EXCLUDED.duration_ms, audio_asset.duration_ms),
        sample_rate = COALESCE(EXCLUDED.sample_rate, audio_asset.sample_rate)
      RETURNING id, corpus_item_id, audio_type, storage_path, mime_type, duration_ms, sample_rate, created_at
    `,
    [
      payload.corpusItemId,
      payload.storagePath,
      payload.mimeType || "audio/wav",
      payload.durationMs || null,
      payload.sampleRate || null,
    ],
  );
  return mapAudioAsset(result.rows[0]);
}

export async function listStandardAudio(corpusItemId) {
  if (!hasDatabase()) {
    return [];
  }
  const result = await pool.query(
    `
      SELECT id, corpus_item_id, audio_type, storage_path, mime_type, duration_ms, sample_rate, created_at
      FROM audio_asset
      WHERE corpus_item_id = $1 AND audio_type = 'standard'
      ORDER BY created_at DESC
    `,
    [corpusItemId],
  );
  return result.rows.map(mapAudioAsset);
}

function mapAudioAsset(row) {
  return {
    id: row.id,
    corpusItemId: row.corpus_item_id,
    audioType: row.audio_type,
    storagePath: row.storage_path,
    mimeType: row.mime_type,
    durationMs: row.duration_ms,
    sampleRate: row.sample_rate,
    createdAt: row.created_at,
  };
}

// ---------------------------------------------------------------- 陪练会话

export async function createAgentSession(payload) {
  const result = await pool.query(
    `
      INSERT INTO agent_session (id, user_id, mode, corpus_item_id)
      VALUES ($1, $2, $3, $4)
      -- 连接建立时会先建一条占位会话，init 拿到跟读语料后再补 corpus_item_id，
      -- 因此这里按 id 幂等更新而不是报冲突。
      ON CONFLICT (id) DO UPDATE SET
        mode = EXCLUDED.mode,
        corpus_item_id = COALESCE(EXCLUDED.corpus_item_id, agent_session.corpus_item_id)
      RETURNING id, user_id, mode, corpus_item_id, status, started_at, ended_at
    `,
    [payload.id, payload.userId, payload.mode, payload.corpusItemId || null],
  );
  return mapAgentSession(result.rows[0]);
}

export async function appendAgentMessage(payload) {
  const result = await pool.query(
    `
      INSERT INTO agent_message (session_id, sender, kind, content, payload)
      VALUES ($1, $2, $3, $4, $5::jsonb)
      RETURNING id, session_id, sender, kind, content, payload, created_at
    `,
    [
      payload.sessionId,
      payload.sender,
      payload.kind || "text",
      payload.content || null,
      JSON.stringify(payload.payload || {}),
    ],
  );
  return result.rows[0];
}

export async function endAgentSession(id) {
  const result = await pool.query(
    `
      UPDATE agent_session
      SET status = 'ended', ended_at = NOW()
      WHERE id = $1
      RETURNING id, status, ended_at
    `,
    [id],
  );
  return result.rows[0] || null;
}

export async function listAgentSessions(limit = 50) {
  if (!hasDatabase()) {
    return [];
  }
  const result = await pool.query(
    `
      SELECT
        s.id,
        s.mode,
        s.status,
        s.started_at,
        s.ended_at,
        u.username,
        u.display_name,
        ci.hanzi,
        COUNT(m.id) AS message_count
      FROM agent_session s
      JOIN app_user u ON u.id = s.user_id
      LEFT JOIN corpus_item ci ON ci.id = s.corpus_item_id
      LEFT JOIN agent_message m ON m.session_id = s.id
      GROUP BY s.id, u.username, u.display_name, ci.hanzi
      ORDER BY s.started_at DESC
      LIMIT $1
    `,
    [limit],
  );
  return result.rows.map((row) => ({
    id: row.id,
    mode: row.mode,
    status: row.status,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    username: row.username,
    displayName: row.display_name,
    hanzi: row.hanzi,
    messageCount: Number(row.message_count || 0),
  }));
}

export async function getAgentSessionWithMessages(id) {
  if (!hasDatabase()) {
    return null;
  }
  const sessionResult = await pool.query(
    `
      SELECT
        s.id, s.mode, s.status, s.started_at, s.ended_at,
        u.username, u.display_name, ci.hanzi
      FROM agent_session s
      JOIN app_user u ON u.id = s.user_id
      LEFT JOIN corpus_item ci ON ci.id = s.corpus_item_id
      WHERE s.id = $1
    `,
    [id],
  );
  const session = sessionResult.rows[0];
  if (!session) return null;

  const messageResult = await pool.query(
    `
      SELECT id, sender, kind, content, payload, created_at
      FROM agent_message
      WHERE session_id = $1
      ORDER BY created_at ASC
    `,
    [id],
  );

  return {
    session: mapAgentSession(session, {
      username: session.username,
      displayName: session.display_name,
      hanzi: session.hanzi,
    }),
    messages: messageResult.rows.map((row) => ({
      id: row.id,
      sender: row.sender,
      kind: row.kind,
      content: row.content,
      payload: row.payload,
      createdAt: row.created_at,
    })),
  };
}

function mapAgentSession(row, extra = {}) {
  return {
    id: row.id,
    mode: row.mode,
    status: row.status,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    ...extra,
  };
}
