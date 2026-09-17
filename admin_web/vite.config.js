import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 管理后台固定跑在 4020（见 ~/.claude/skills/frp/references/project-ports.md）。
// 必须监听 0.0.0.0：老师可能用同网段的另一台机器打开后台，只监听回环会连不上。
//
// 注意 plugins 里的 react() 不能省：没有它 Vite 会用 esbuild 的经典 JSX 运行时，
// 编译结果里出现 React.createElement 而组件文件并没有 import React，页面直接白屏。
export default defineConfig({
  plugins: [react()],
  server: { host: '0.0.0.0', port: 4020, strictPort: true },
  preview: { host: '0.0.0.0', port: 4020, strictPort: true },
});
