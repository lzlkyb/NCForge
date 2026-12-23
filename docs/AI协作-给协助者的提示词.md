# 用 AI 协助开发 NCForge —— 给协作者的提示词

> 面向外部贡献者。仓库里的规则真源是 [`CLAUDE.md`](../CLAUDE.md) 与 [`CONTRIBUTING.md`](../CONTRIBUTING.md)；
> 本文件只提供一段**可直接粘贴给 AI 编码助手**的开场提示词与分阶段用法，不新增规则。
> 两者若有出入，以 `CLAUDE.md` 为准。

## 一、先认识仓库里的规则文件

| 文件 | 作用 |
|---|---|
| [`CLAUDE.md`](../CLAUDE.md) | 工程纪律本体：架构分层、体量红线、门禁、构建/测试资源红线、发版流程 |
| [`CONTRIBUTING.md`](../CONTRIBUTING.md) | 外部贡献流程：fork → 分支 → PR、提交前检查、commit 前缀 |
| [`docs/待办清单.md`](待办清单.md) | 有判据、可验收的待办项——任务优先从这里挑 |

注意：`.workbuddy/` 目录被 `.gitignore` 排除，维护者本机积累的历史结论（踩过的坑、已证伪的路线）不随 clone 分发。
协作者可依赖的是 `CLAUDE.md` 与 `docs/` 里的文档；历史台账可能过期，一律以当前代码为准。

## 二、开场提示词（整段复制）

```text
你在参与 NCForge（Tauri 2 + React + Rust 的 NC65/NCC 二开桌面工作台）开发。
动手前先读仓库根目录的 CLAUDE.md 和 CONTRIBUTING.md，以它们为准；
本提示词与 CLAUDE.md 冲突时，以 CLAUDE.md 为准。硬约束：
1. 修改前先出方案让我确认；有取舍时给 2-3 个方案并列出优缺点。
2. 判「有没有 / 做没做」一律当场搜索当前代码，docs/ 里的旧台账与方案会过期，只当线索。
3. 构建/测试只走 `cd desktop && node scripts/gate.mjs`（单项用 `--only <id>`）；
   Rust 走 `node scripts/rust-gate.mjs test --no-default-features`，
   禁止直接跑 cargo test / cargo clippy；重任务串行、不并发（cargo 与 vite / Playwright 不同时跑）。
4. 文件体量红线：前端组件/hooks ≤300 行且 useState+useEffect ≤8；
   新增 .rs ≤600 行（按第一个 #[cfg(test)] 之前的生产段算）。
5. 版本号唯一真源 desktop/src-tauri/Cargo.toml，不要手改 desktop/package.json 与
   desktop/src-tauri/tauri.conf.json；不要打 tag、不要构建安装包；
   用户可见改动只追加到 CHANGELOG.md 顶部的 ## [Unreleased]。
6. 不要自动 git commit，等我说「提交」；提交前逐文件审 diff（逻辑、空值、安全、调用方遗漏）。
7. 改 UI 先读 desktop/src/index.css 的 token 和真实组件源码，再出 HTML 设计稿到 design/ 让我确认。
8. 修 bug 先做同类扫描（同根因的调用点/分支/模板一次修完），验证要覆盖每一类。
9. 文档用中文文件名，文本文件 LF 换行；测试临时目录用 crate::test_support::tmp，不要写系统盘。
我的任务是：<优先从 docs/待办清单.md 里选一条有判据的未勾选项，写在这里>
```

## 三、怎么用这段提示词

- **会自动读 `CLAUDE.md` 的助手**（如 Claude Code、WorkBuddy）：用仓库根目录打开即可，规则自动生效，
  只需发任务描述，不必整段粘贴。
- **不会自动读的助手**（如网页聊天、部分 IDE 插件）：开场整段粘贴；或先让它通读 `CLAUDE.md` 再开工。
- **挑任务**：优先从 [`docs/待办清单.md`](待办清单.md) 的未勾选项里选，每项都写了依据、做法和完成判据，
  助手不容易跑偏；没有合适条目再自己写需求。
- **协作方式**：按 `CONTRIBUTING.md` 走 fork → 分支 → PR，`main` 由维护者合并；
  不要申请 Collaborator 写权限。启用钩子：`git config core.hooksPath .githooks`（`npm install` 会自动设置），
  否则 pre-commit / pre-push 不会执行。
- **提交前**：`cd desktop && node scripts/gate.mjs` 全量跑一遍，与 CI 同源；只想复验某一项用 `--only <id>`。

## 四、分阶段追加提示词（可选）

出方案阶段：

```text
先不要改代码。请给出：1) 涉及的现有文件与关键函数（带路径:行号）；
2) 2-3 个方案对比（优缺点、改动面、风险）；3) 验收判据（可复跑的命令或测试名）。
```

实现收尾阶段：

```text
实现完成后：1) 做一次同类扫描并一次修完；2) 只跑受影响的门禁项，最后跑全量 gate.mjs；
3) 若改了 docs/待办清单.md 里某条所指的行为，当场勾掉或改写该条并写依据；
4) 用户可见改动追加到 CHANGELOG.md 的 ## [Unreleased]；5) 不要 commit，先汇报 diff 摘要。
```

提交审查阶段：

```text
我准备提交了。先不要 git add：逐文件审 diff，检查逻辑错误、边界条件（空值/越界/极端输入）、
安全问题、遗漏的调用点、与既有约定的冲突，列出问题并当场修复；只审本批文件，不用 git add -A。
```

## 维护约定

- 本文件是对 `CLAUDE.md` / `CONTRIBUTING.md` 的**摘要与转写**，规则变更时同步检查本文是否过期；
  有冲突一律以 `CLAUDE.md` 为准。
- 提示词里不写具体门禁项数与命令清单（真源是 `desktop/scripts/lib/gate-plan.mjs`），避免两边数字漂移。
