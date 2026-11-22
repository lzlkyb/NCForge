/**
 * `scripts/serve-preview.mjs` 专用的 vite 配置：在项目主配置基础上**只换 cacheDir**。
 *
 * 🔴 为什么必须隔离（2026-11-22 实测）：vite 的依赖预打包产物落在 `node_modules/.vite/deps`，
 * 同一项目根上跑第二个 dev server（比如 `npm run vite:dev` 的 1420）会与它抢同一个目录：
 * 一方重写 `_metadata.json` / 产物 hash，另一方立刻判定「有新依赖」→ 全量重建 → 期间所有
 * 请求阻塞。表现就是单页导航 9s 变 120s、`page.goto` 成片 30s 超时（motion:check 假红的真因）。
 *
 * 隔离后两边各写各的缓存目录，谁重启都不影响对方。配置本体仍只有 `vite.config.ts` 一份，
 * 这里只做浅合并，别把插件/构建选项复制进来。
 */
import { defineConfig } from "vitest/config";
import base from "../vite.config.ts";

export default defineConfig({
  ...base,
  cacheDir: "node_modules/.vite-preview",
});
