// 用运行时 bcrypt 覆盖演示账号的密码哈希。
// 迁移 SQL 里不能写死 bcrypt 值（每次盐不同），所以密码种子放在这里执行。
import dotenv from "dotenv";
import pg from "pg";

import { hashPassword } from "../src/auth.js";

dotenv.config();

const { Client } = pg;

const ACCOUNTS = [
  {
    username: process.env.SEED_ADMIN_USERNAME || "admin",
    password: process.env.SEED_ADMIN_PASSWORD || "admin1234",
    displayName: "系统管理员",
    role: "admin",
    country: "China",
  },
  {
    username: process.env.SEED_DEMO_USERNAME || "demo_learner",
    password: process.env.SEED_DEMO_PASSWORD || "demo1234",
    displayName: "演示学习者",
    role: "learner",
    country: "Malaysia",
    nativeLanguage: "ms",
  },
];

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required. Copy .env.example to .env and set your PostgreSQL connection string.");
  }

  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    for (const account of ACCOUNTS) {
      const { rows } = await client.query(
        `INSERT INTO app_user (username, password_hash, display_name, role, native_language, country)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (username) DO UPDATE SET
           password_hash = EXCLUDED.password_hash,
           display_name = EXCLUDED.display_name,
           role = EXCLUDED.role,
           is_active = TRUE
         RETURNING id`,
        [
          account.username,
          hashPassword(account.password),
          account.displayName,
          account.role,
          account.nativeLanguage || null,
          account.country || null,
        ],
      );
      console.log(`Seeded ${account.role} "${account.username}" (id=${rows[0].id})`);
    }
    console.log("请尽快修改默认密码（可用 SEED_ADMIN_PASSWORD / SEED_DEMO_PASSWORD 覆盖）。");
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
