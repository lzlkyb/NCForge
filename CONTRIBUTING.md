# 参与 NCForge 开发

感谢你愿意参与 NCForge。本项目是 NC65 / NCC 二开的轻量桌面工作台（Tauri 2 + React + Rust），
以 MIT 协议开源。本文面向外部贡献者；完整工程纪律见 [`CLAUDE.md`](CLAUDE.md)，
快速开始与目录结构见 [`README.md`](README.md)。

用 AI 编码助手参与开发时，先看 [`docs/AI协作-给协助者的提示词.md`](docs/AI协作-给协助者的提示词.md)，
里面有一段可直接粘贴给助手的开场提示词与分阶段用法。

## 参与方式

- **发现缺陷 / 提需求**：用 Issues 描述现象、复现步骤、系统环境与版本；涉及显示/性能问题时附上诊断包。
- **提交代码**：从 `main` 建分支 → 提交 → 开 Pull Request 指向 `main`；
  外部贡献者先 fork 本仓库，受邀协作者可直接在仓库内建分支。
- `main` 走分支保护规则集：所有改动必须经 PR 合入，且三项必需检查通过后才允许合并
  （`Frontend (tsc + vitest + build)`、`Rust test suite (Windows)`、`Rust check + test (macOS)`）；
  同时禁止强推与删除分支。合并方式支持 merge / squash / rebase。
- PR 不需要等待人工批准即可合并（`required_approving_review_count=0`），但欢迎维护者先行审查；
  维护者角色可绕过以上限制，用于 `npm run release` 直推发版。
- 发版由维护者执行 `npm run release`；`v*` tag 受规则集保护，禁止协作者创建、删除或更新。
- PR 合并后 GitHub 会自动删除远端的源分支（本地分支不受影响）。

## 本地环境

- Node 22+、Rust stable、Tauri 2 系统依赖（Windows 需 WebView2 + VS C++ Build Tools）。
- 首次 `npm install` 若报 `Cannot read properties of null (reading 'edgesOut')`，
  用 `npm install --legacy-peer-deps` 跑一次，生成 `package-lock.json` 后恢复正常。
- 启动：`cd desktop && npm run tauri dev`。
- 启用 Git 钩子：`git config core.hooksPath .githooks`（`npm install` / `npm run dev` 会自动设置）。
  钩子靠 `core.hooksPath` 生效，用 `cp` 安装时记得保留可执行位，否则会被 git 静默跳过。

## 提交前检查

门禁清单的唯一真源是 `desktop/scripts/lib/gate-plan.mjs`；不要自己拼门禁命令：

```bash
cd desktop
node scripts/gate.mjs              # 全量，与 CI 同源
node scripts/gate.mjs --only <id>  # 单项复验
```

本机构建/测试有资源红线，请务必遵守：

- **禁止裸跑 `cargo test` / `cargo clippy`**，统一走 `node scripts/rust-gate.mjs`；
  它把临时目录指到 D 盘、压编译并发到 3 路、测试 2 线程并控内存。
- **重任务串行**：cargo 与 vite / Playwright 不并发，同时只跑一个 cargo；开跑前确认可用内存（见 `CLAUDE.md` §8.3）。
- **测试临时目录**用 `crate::test_support::tmp`，不要把临时文件写进 `%TEMP%` 或系统盘；
  不要用 `set_len` / 大 `write` 造「超大文件」当测试数据。
- **文件换行符统一 LF**（`.gitattributes` 已配置 `* text=auto eol=lf`）。

## 代码约定

- **先出方案再动手**：涉及取舍、架构或 UI 改动时，先在 Issue / PR 描述方案，确认后再落代码。
- **改 UI**：先读 `desktop/src/index.css` 的 token 与真实组件源码，再出 HTML 设计稿；
  组件有体量红线（≤300 行且 `useState` + `useEffect` ≤8），由门禁机器执行。
- **加后台循环 / 常驻任务**：过一遍 `CLAUDE.md` §8.1 六条检查项。
- **修一个问题时做同类扫描**：同一根因、同一模式的位置一次修完、一次验证。
- **判「有没有 / 做没做」以当前代码为准**，旧台账不可信；实现后同步更新 `docs/待办清单.md`。

## Commit 与变更记录

| 前缀 | 分类 | 示例 |
|------|------|------|
| `feat:` | 新功能 | `feat: 新增导出配置命令` |
| `chg:` / `change:` | 变更 | `chg: 更新端点改为多源回退` |
| `fix:` | 修复 | `fix: 修复托盘菜单重启后不刷新` |
| `refactor:` | 重构 | `refactor: 拆分 ConnectTab` |
| `docs:` | 文档 | `docs: 更新 README 快速开始` |

- 面向用户的改动请追加到 `CHANGELOG.md` 顶部的 `## [Unreleased]`
  （按 新增 / 变更 / 修复 分类），不要把改动写进已发布版本段。
- **不要手改版本号、不要打 tag、不要构建安装包**：版本真源只有 `desktop/src-tauri/Cargo.toml`，
  发版由维护者执行 `npm run release`。

## 安全

- 不要提交任何账号密码、私钥、`.gitee-token` 或真实数据库连接串；
  更新签名密钥对每个发布者独立生成，见 `README.md`「发布前准备」。
- 涉及真实数据库探针时，必须显式提供凭据与 DDL 授权，使用独立命名对象，且只清理本轮创建的对象。

## 许可

提交即表示同意按本仓库 [MIT License](LICENSE) 发布你的贡献。
