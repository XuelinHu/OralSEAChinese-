import dotenv from "dotenv";

dotenv.config();

const DEV_JWT_SECRET = "dev-secret-change-me";

// 管理台能选的标准音频合成引擎，_须_与 FastAPI /api/v1/tts 支持的取值一致。
export const TTS_ENGINES = ["piper", "edge"];

export const config = {
  port: Number(process.env.PORT || 3000),
  aiServiceUrl: process.env.AI_SERVICE_URL || "http://127.0.0.1:8022",
  databaseUrl: process.env.DATABASE_URL || "",
  uploadDir: process.env.UPLOAD_DIR || "uploads",
  jwtSecret: process.env.JWT_SECRET || DEV_JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "7d",
  internalApiToken: process.env.INTERNAL_API_TOKEN || "",
  maxUploadBytes: Number(process.env.MAX_UPLOAD_BYTES || 20 * 1024 * 1024),
  ttsEngine: process.env.TTS_ENGINE || "piper",
  usesDevJwtSecret: !process.env.JWT_SECRET,
};

if (config.usesDevJwtSecret) {
  console.warn("[config] JWT_SECRET 未设置，正在使用开发用默认密钥。请在 .env 中设置正式密钥。");
}
