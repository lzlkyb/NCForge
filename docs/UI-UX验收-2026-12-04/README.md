# UI / UX 验收证据索引

日期：2026-12-04。

完整范围、实现行为及验证边界见 [实施与验收报告](../NCForge-UI-UX实施与验收-2026-12-04.md)。

| 证据 | 内容 |
|---|---|
| frontend-static-gates.log | 7 项静态检查通过 |
| frontend-vitest.log | 最终完整前端测试：683 文件、5,155 测试通过 |
| scripts-tests.log | 工程脚本：203 测试通过 |
| frontend-build.log | Vite 生产前端构建与原定 JS 体积预算通过 |
| results.json | 真实生产组件夹具的 15 项行为断言、12 组外观及 3 档有效 CSS 视口检查 |
| visual-contact-sheet.jpg | 服务告警与补丁字段布局外观组合总览 |
| effective-scale-*.png | 任务面板在三档有效 CSS 视口中的边界 |
| design-detector.json | 27 个变更 UI 目标的设计扫描结果，3 条存量提示 |
| comparison-regression.log | 比对表格 7 项集成测试 |
| page-switch.log | 六页生产产物浏览器验收输出 |
| pages/after.json | 6 页冷加载、18 次热切换及状态保留、键盘、减少动态效果、窄屏检查 |
| pages/six-pages-contact-sheet.jpg | 六页 ready 状态截图总览 |
| pages/after-*-loading*.png | 六页加载态及元数据、日志的 1024×768 加载态 |
| pages/after-*-ready.png | 六页生产产物就绪截图 |
| memory-samples.jsonl | 串行测试、构建与验收期间的内存采样，非连续峰值测量 |

frontend-tests-interrupted.log 仅保存早先中断过程，不作为最终验收结果。

浏览器验收使用模拟 IPC，不连接真实数据库或 NC 服务；CSS 视口折算不等同 Windows / WebView2 原生 DPI 验收。本轮未构建安装包。
