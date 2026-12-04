/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";

// #227：设置页「关于与诊断」显示的版本号 = 安装包版本（tauri.conf.json），构建时写进前端
const APP_VERSION = (JSON.parse(readFileSync(new URL("../../desktop/src-tauri/tauri.conf.json", import.meta.url), "utf8")) as { version: string }).version;

// 开发时（npm run dev）把 API 转给本机后端；生产由 FastAPI 同源托管 dist，不需要代理。
const API = ["/health", "/datasets", "/sessions", "/messages", "/charts", "/settings", "/diagnostics"];
const backend = process.env.DATACHAT_BACKEND ?? "http://127.0.0.1:8765";

export default defineConfig({
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(APP_VERSION) },
  build: {
    // 只跑现代 WebView / Chrome，不需要 modulepreload polyfill；index.html 必须没有内联 <script>（CSP，见 scripts/check-dist.mjs）
    modulePreload: { polyfill: false },
    sourcemap: false,
  },
  server: {
    // 默认只许读 ui/web 内的文件；switches.test.ts 用 ?raw 读 docs/roadmap/M13-图表方案.md 的 §12 表比对 FRONTEND_KEYS（F3 第五步）。
    // 只放开这一个文档目录；产品代码不 import 它（build 产物检查见 scripts/check-dist.mjs）。
    fs: { allow: [".", "../../docs/roadmap"] },
    proxy: Object.fromEntries(API.map((p) => [p, { target: backend, changeOrigin: true }])),
  },
  test: {
    environment: "jsdom",
    globals: true,
    include: ["src/**/*.test.{ts,tsx}"],
    // #224：读坏的数据集记在 localStorage；同一文件里前一条测试读坏的数据集不能串到下一条
    setupFiles: ["src/test-setup.ts"],
    // U1：typeScale.test.ts 用 ?raw 读 styles.css 原文；vitest 默认不处理 CSS（?raw 也读成空串），只放开这一个文件
    css: { include: [/styles\.css/] },
  },
});
