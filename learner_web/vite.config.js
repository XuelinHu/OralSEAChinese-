import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 学习者端固定跑在 4022（见 ~/.claude/skills/frp/references/project-ports.md）。
// 必须监听 0.0.0.0：学习者用手机访问同一台机器的 4022，只监听回环会连不上。
export default defineConfig({
  plugins: [react()],
  server: { host: '0.0.0.0', port: 4022, strictPort: true },
  preview: { host: '0.0.0.0', port: 4022, strictPort: true },
});
