import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

import { config } from "./config.js";
import { getUserById } from "./repository.js";

const BCRYPT_ROUNDS = 10;

export function hashPassword(password) {
  return bcrypt.hashSync(password, BCRYPT_ROUNDS);
}

// 数据库里可能存在非 bcrypt 的历史占位值（例如 "dev-password-hash"）。
// 这类值一律判定为不可用，避免 bcrypt 解析异常被当成比对失败之外的其它错误。
export function verifyPassword(password, passwordHash) {
  if (typeof passwordHash !== "string" || !passwordHash.startsWith("$2")) {
    return false;
  }
  try {
    return bcrypt.compareSync(password, passwordHash);
  } catch {
    return false;
  }
}

export function signToken(user) {
  return jwt.sign({ sub: user.id, role: user.role }, config.jwtSecret, {
    expiresIn: config.jwtExpiresIn,
  });
}

// repository 的 mapUser 已经产出 camelCase 结构，这里只挑选可对外暴露的字段，
// 确保 passwordHash 永远不会进入响应体。
export function presentUser(user) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    nativeLanguage: user.nativeLanguage ?? null,
    country: user.country ?? null,
    isActive: user.isActive !== false,
    createdAt: user.createdAt ?? null,
  };
}

function extractToken(req) {
  const header = req.get("authorization") || "";
  const [scheme, token] = header.split(" ");
  if (scheme?.toLowerCase() !== "bearer" || !token) {
    return null;
  }
  return token.trim();
}

export async function authenticateToken(token) {
  let payload;
  try {
    payload = jwt.verify(token, config.jwtSecret);
  } catch {
    return null;
  }
  const user = await getUserById(payload.sub);
  if (!user || user.isActive === false) {
    return null;
  }
  return user;
}

export async function authRequired(req, res, next) {
  try {
    const token = extractToken(req);
    if (!token) {
      res.status(401).json({ error: "需要登录" });
      return;
    }
    const user = await authenticateToken(token);
    if (!user) {
      res.status(401).json({ error: "登录状态无效或已过期" });
      return;
    }
    req.user = user;
    next();
  } catch (error) {
    next(error);
  }
}

// 必须在 authRequired 之后使用：app.get(path, ...adminOnly, handler)
export function adminRequired(req, res, next) {
  if (!req.user || req.user.role !== "admin") {
    res.status(403).json({ error: "需要管理员权限" });
    return;
  }
  next();
}

export const adminOnly = [authRequired, adminRequired];

// FastAPI 的语音陪练服务在建立 WebSocket 时用 X-Internal-Token 访问内部接口。
// 未配置 INTERNAL_API_TOKEN 时（本地开发）放行。
export function internalRequired(req, res, next) {
  if (!config.internalApiToken) {
    next();
    return;
  }
  if (req.get("x-internal-token") !== config.internalApiToken) {
    res.status(401).json({ error: "内部接口令牌无效" });
    return;
  }
  next();
}
