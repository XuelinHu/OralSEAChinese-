#!/usr/bin/env bash
# 启动 Node 业务后端（认证 / 练习 / 管理 / 内部接口），默认端口 8021。
# 用法：scripts/run-backend.sh [--bg]
set -euo pipefail
cd "$(dirname "$0")/../backend_node"

if [ ! -f .env ]; then
  echo "缺少 backend_node/.env，请先复制 .env.example 并填写数据库连接。" >&2
  exit 1
fi

if [ "${1:-}" = "--bg" ]; then
  # setsid 让服务脱离调用方的进程组/会话：只 nohup 的话，调用它的 shell 一退出
  # （比如从工具里临时起一个）服务会跟着被收走。
  setsid nohup node src/server.js >> /tmp/node-backend.log 2>&1 < /dev/null &
  sleep 2
  echo "backend started pid=$! log=/tmp/node-backend.log"
else
  exec node src/server.js
fi
