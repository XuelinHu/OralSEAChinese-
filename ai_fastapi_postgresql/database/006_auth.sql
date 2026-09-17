-- 认证与账号状态。
-- app_user 在 001 中已有 username UNIQUE / password_hash / role 列，这里只补账号启用状态。
ALTER TABLE app_user ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

-- 说明：管理员与演示账号的密码哈希不写在本文件里。
-- bcrypt 哈希带随机盐，无法在 SQL 中稳定复现，且提交哈希等于泄露口令。
-- 请使用 backend_node/scripts/seed-auth.js（npm run db:seed-auth）在运行时生成。
