// defineConfig 从 vitest/config 导入：vite 的 UserConfig 类型没有 test 字段，
// 用 vite 自家的 defineConfig 写 test 段会被 tsc 当成未知属性拦下。
// vitest/config 是 vite defineConfig 的超集（含 test 类型），vite 构建无感知。
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react(), tailwindcss(), {
    name: "project-license",
    resolveId(id) { if (id === "virtual:project-license") return "\0project-license"; },
    load(id) {
      if (id !== "\0project-license") return;
      const path = fileURLToPath(new URL("../LICENSE", import.meta.url));
      this.addWatchFile(path);
      // Import the authoritative license without broadening the dev server's file boundary.
      return `export default ${JSON.stringify(readFileSync(path, "utf8"))};`;
    },
  }, {
    // 🔴 dev「启动慢」的实测大头：**第一个 HTML 请求**要 8.3s，第二个只要 0.07s。
    // 这笔一次性成本来自插件链的首轮初始化（去掉 tailwind 后降到 2.8s），
    // 与 dep 预打包、monaco、模块 transform 都无关——`/src/main.tsx` 首个请求只要 1s。
    // 而 `tauri dev` 在 vite ready 之后还要 cargo 编译 10s~2min，窗口才来取页面。
    // 所以在这里主动走一遍 `transformIndexHtml`，把成本付在 cargo 编译期间：
    // 等 WebView2 真正请求时，它是热的。失败一律忽略——预热只影响体感，不该拦住 dev。
    name: "ncforge-preheat-html",
    configureServer(server) {
      // 必须是 post 钩子（返回函数）：`configureServer` 本体执行时 httpServer 还没建好，
      // 直接挂 `once("listening")` 会挂到 null 上，预热永远不触发。
      return () => {
        const preheat = async () => {
          const t0 = Date.now();
          let htmlMs = 0;
          try {
            const file = resolve(server.config.root, "index.html");
            const html = await readFile(file, "utf8");
            await server.transformIndexHtml("/", html);
            htmlMs = Date.now() - t0;
          } catch (e) {
            server.config.logger.warn(`[preheat] HTML 预热失败，忽略：${(e as Error)?.message ?? e}`);
            return;
          }
          // 只预热 HTML。**别再递归预热模块图**：实测把 257 个模块一起 transform
          // 要 15.8s，与 cargo 编译 / WebView2 初始化 / 窗口自己的模块请求抢 CPU，
          // 首帧反而从 7.1s 涨到 23.3s（2026-11-22 实测，别重复试）。
          // 模块 transform 与窗口请求天然重叠，交给浏览器自己的并发更划算。
          server.config.logger.info(`[preheat] index.html 首轮 transform 完成 ${htmlMs}ms（窗口打开时不用再等）`);
        };
        if (server.httpServer?.listening) void preheat();
        else server.httpServer?.once("listening", () => void preheat());
      };
    },
  }],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    // 只盯真正会进 bundle 的目录。根下 target/（1.8GB 杂物）、dist/、
    // visual-baseline/、docs/、scripts/ 都不参与前端构建，却会被 watcher 全量
    // 扫一遍：任何一个脚本往 scripts/ 里写文件，都会触发一整套 page reload
    // （2026-11-22 在 dev 日志里看到 material-workbench-acceptance.mjs 每几分钟
    // 触发一次整页刷新），启动/改代码时白白多等一轮。
    watch: {
      ignored: [
        "**/src-tauri/**",
        "**/target/**",
        "**/dist/**",
        "**/visual-baseline/**",
        "**/docs/**",
        "**/scripts/**",
      ],
    },
  },
  // E-P2-6: 代码分割——vendor 拆离主 bundle
  build: {
    target: "esnext",
    rollupOptions: {
      output: {
        manualChunks: {
          "vendor-react": ["react", "react-dom"],
          "vendor-query": ["@tanstack/react-query"],
          "vendor-tauri": ["@tauri-apps/api"],
        },
      },
    },
  },
  // vitest 只扫 src/：scripts/ 下是 node:test 范式（check-motion.mjs、
  // lib/zip-store.test.mjs），由 `node --test` 跑（npm run motion:check /
  // test:scripts）。vitest 的默认通配 **/*.test.* 会把它们扫进来，node:test
  // 的用例在 vitest 眼里是「No test suite found」——整批门禁红，但跟业务代码
  // 毫无关系（2026-10-29 实测踩到）。
  test: {
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    // 默认 5s 是按「逻辑测试」定的，但这个 suite 里**每个测试文件的第一条**
    // 都要替整个文件背下 jsdom/monaco 环境构建 + 模块图求值的耗时：实测单独跑
    // 首条 1.2s，全量并行（600+ 文件抢 CPU）能涨到 5.4s 直接踩默认线超时
    // （2026-11-22 sqlAssistGhost.test.ts 首条实测）。这与用例逻辑无关，
    // 却让「全量绿」变成负载彩票。真正的挂起仍然会被抓到，只是晚 10s 报。
    // 逻辑用例本身都是毫秒级，放宽这条不掩盖任何退化。
    testTimeout: 15_000,
  },
});
