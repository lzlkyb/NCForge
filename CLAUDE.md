# NCForge 项目开发规则

> 可复用的 Tauri 2 桌面应用壳子：技术架构（托盘/单实例/窗口生命周期）+ 软件更新架构
> （签名/多源回退/updater.json 合并）+ UI 风格架构（设计 token + 组件库 + 动效体系）。
> 规则从 cc-bridge 移植，剔除业务专属条目，保留全部工程纪律。

## 0. 三层架构

本仓库即 **NCForge 应用本体**。「从壳子复制再改」的流程已废弃（`desktop-app-shell`
目录与 `scripts/rename-app.mjs` 均已移除，壳子时代的文档 `docs/桌面应用壳子抽离方案-2026-10-26.md`
仅作历史参考）。下表三层资产仍是本仓库的组织方式：

三层资产与边界：

| 层 | 资产 | 位置 |
|----|------|------|
| UI 风格 | 设计 token + 30+ ui 组件 + layout 壳 + 动效体系 | `src/index.css` `src/components/ui/` `src/components/layout/` `src/lib/motion.ts` |
| 技术架构 | App 骨架 + 托盘/单实例/窗口销毁重建/DWM 圆角 + 命令分层 + 安全原语 | `src/App.tsx` `src-tauri/src/main.rs` `src-tauri/src/commands/` `security/` |
| 更新架构 | 单飞闸+退避重试+错误分类 → 前端状态机 → 一键发版链 | `src-tauri/src/commands/update.rs` `src/contexts/UpdateContext.tsx` `src/components/update/` `scripts/release.mjs` `scripts/generate-updater-json.mjs` |

**不抽什么**：任何业务代码（MCP/SSH/对话 GUI/防火墙/备份等）。新功能一律在复制出的
仓库里加，壳子只接受**通用架构改进**的回流。

## 1. 先出方案再动手

修改代码前先出方案让用户确认，涉及取舍时提供 2-3 个方案对比（含优缺点），让用户选择。复杂任务先进 Plan Mode 规划再执行。

## 2. 版本号只有一个真源：Cargo.toml

- **真源**：`desktop/src-tauri/Cargo.toml` 的 `version`。
- `desktop/src-tauri/tauri.conf.json` 与 `desktop/package.json` 的 `version` 由 `desktop/scripts/sync-version.mjs` 在 `predev` / `prebuild` 自动同步，**禁止手改这两处**——手改会被脚本覆盖，还会造成"改了这两处就齐了"的错觉。
- **发版只走 `npm run release`**（见「发版流程」），它 bump 真源一处并触发同步。

**不要因为改了代码就跳版本号**。日常改动（bug 修复、加小功能）：不动任何版本文件，只把变更条目追加到 `CHANGELOG.md` 顶部的 `## [Unreleased]` 分区（按 新增/变更/修复 分类）。

**什么时候才递增版本号**：仅当用户明确说 **"tag"** 或 **"打tag"** 时。在这之前，无论经历多少次修复/新增功能，版本文件都保持原样不动。

## 3. 构建 exe / 安装包前要询问用户

用户确认后才在 `desktop/` 目录执行 `npm run build`（= `tauri build`，产出 `<app-name>.exe` + NSIS 安装包）。构建前先结束占用进程（`taskkill //F //IM <app-name>.exe`）。

## 4. 改动 UI 要先出 HTML 设计稿

涉及界面变更时，先生成 HTML 设计稿让用户确认效果，再改代码。设计稿放 `design/`（见规则 13）。

## 5. 等用户说「提交」再 commit

不要自动 `git commit`。等用户明确说"提交"或"commit"再操作。CI 分支为 `main`。

## 6. 预览测试用 Tauri dev 后台运行

在 `desktop/` 目录下启动，独立窗口后台运行，支持 Vite HMR 热更新，不阻塞主终端：

```powershell
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd desktop; npm run dev" -WindowStyle Minimized
```

🔴 **跑 dev 前先确认没有同 identifier 的已安装版本在跑**：`tauri-plugin-single-instance` 无条件注册，安装版持锁会让 dev 秒退。启动失败先查这个，不是配置问题。

## 7. 方案设计需考虑代码架构

模块化、可维护性、扩展性，遵循已有的分层架构：

- **Rust 命令分层**（`src-tauri/src/commands/`）：`mod.rs` 只做 `pub mod` + `pub use` 汇总，具体命令按域拆文件（`system.rs` / `update.rs`）。新增命令三处：写函数 → `pub mod` → `pub use` + `main.rs` 的 `invoke_handler` 注册（三处都有注释标出）。
- **前端公共纯函数统一放 `lib/`**，按主题分文件（`utils.ts` 已 500+ 行且不在体量门禁扫描范围，**不要再往里堆**，新建主题文件）。

**前端组件体量限制**（硬性规则，**已由机器执行**）：

门禁在 `desktop/scripts/check-component-size.mjs`，以 `component-size` 项挂在 `gate.mjs` 清单里（pre-push 与 CI 都调它）。两个指标，扫 `src/components/**` 与 `src/hooks/**`：

- **行数 ≤ 300**，且**同时管 `.tsx` 与 `.ts`**（只管 `.tsx` 会让复杂度搬家到 hooks 里躲计数器）。
- **单文件里 `useState` + `useEffect` 总数 ≤ 8**（比行数准：100 行 JSX 与 100 行异步状态逻辑的阅读成本差一个数量级）。

存量超标记在脚本里的 `BASELINE`，采用**棘轮**：存量文件只允许变小不允许变大，新文件必须直接合规；改小了脚本会提醒把基线跟着调低。

**Rust 源文件体量限制**（硬性规则，**已由机器执行**）：

门禁在 `desktop/scripts/check-source-size.mjs`，以 `source-size` 项挂在 `gate.mjs` 清单里（pre-commit / pre-push / CI 都调它；纯文件扫描 ~0.1s，不需要 Rust 工具链，所以跑在 frontend job）。扫 `src-tauri/src/**/*.rs`：

- **新文件 ≤ 600 行**（硬红线，无基线、无例外）。
- **超 600 行的文件个数只许减**（基线 `desktop/scripts/source-size-baseline.json`，2026-11-12 首次登记 43 个，最大 `db_rust.rs` 生产段 2,939 行）。

行数按**第一个顶层 `#[cfg(test)]` 之前**的生产段算——否则"多写测试"会被这条规则惩罚。`tests/` 目录不扫。

🔴 **为什么数「个数」而不是逐个文件记行数**：把 43 个存量文件按当前行数逐一登记、只许变小，看着更严，实际会在第一次给 `db_rust.rs` 加 3 行修复时就红；于是每次提交都得 `--update`，棘轮退化成一条顺手的命令，只剩噪音。数个数与正常编辑无关：往 2,939 行的文件里加代码**不改变个数**，只有"又长出一个超 600 行的 `.rs`"才会红——那正是要拦的事（与 `check-rust-tempdir.mjs` 数总处数同构）。`--update` 是显式的棘轮松动，会把"哪个文件涨了"打印出来，别拿它当日常操作。

拆法：纯计算 → 同目录新文件；状态编排 → 子模块（Rust 允许 `impl` 写在子模块里，父模块的私有字段对子模块可见，所以 `impl Session` 能拆成 `session/{conn,tx,query,meta}.rs` 而不用改字段可见性）。

**ESLint**（`desktop/eslint.config.mjs`）：为 `react-hooks` 两条规则（`rules-of-hooks` / `exhaustive-deps`）而上——依赖数组不全导致的"闭包拿陈旧值" tsc 完全看不出来。壳子基线**零豁免**；若确需存量豁免，用 `eslint . --suppress-all` 生成 `eslint-suppressions.json`（棘轮，只许减少），修好后跑 `npm run lint:prune` 收紧。

**Rust 后端规则**——提交前跑 `node scripts/gate.mjs`，保持零警告。三项已在清单里，想单独复现时：

```bash
node scripts/gate.mjs --only fmt         # = cargo fmt --check
node scripts/gate.mjs --only clippy      # = rust-gate clippy --all-targets --no-default-features -- -D warnings
node scripts/gate.mjs --only rust-test   # = rust-gate test --no-default-features（含 tests/update_flow.rs：本地假源无头跑通更新链路）
```

`--no-default-features` 与 `--all-targets` 不是可选项——已经写死在清单里，不靠记性。

🔴 **不要手敲裸 `cargo test` / `cargo clippy`**，走 `scripts/rust-gate.mjs`（`npm run gate:rust` 亦可）。它把 `TEMP`/`TMP` 指到 `desktop/src-tauri/target/test-tmp`（跑完清空）、把编译并发压到 3 路，并在跑完自检「有没有临时文件漏回 C 盘 / target 有没有涨破 6GB」。完整规则与实测数据见 **§8.3**。

**Windows 测试二进制 0xc0000139 的根因与修复**（2026-10-27 定位，改 build.rs 前必读）：mock 应用集成测试会把 wry 运行时的原生对话框代码链进测试二进制，导入表含 `comctl32.dll!TaskDialogIndirect`（仅 comctl32 v6 有）。tauri-build 只给 **bin** 目标嵌 Common-Controls v6 manifest，测试目标拿不到 ⇒ 加载器给 comctl32 v5 ⇒ 进程启动即 STATUS_ENTRYPOINT_NOT_FOUND。`build.rs` 用 `embed_resource::compile_for_tests` 给测试目标补嵌了同款 manifest；且该指令**只作用于 `tests/` 集成测试目标**，不覆盖 `cargo test --lib`——所以构建 mock 应用的测试必须放 `tests/` 下，不能放 `#[cfg(test)] mod tests`。

**安全模块不得放松**：路径白名单校验（`security/path.rs` 的 `canonicalize` + 祖先遍历）任何改动都不能削弱，且要保留被拒时附带白名单的错误提示。

## 8. 方案设计需考虑性能

内存占用、二进制体积（体积预算红线：**程序本体** NSIS ≤ 15MB，不含随包外部资源；壳子实测约 3.2MB，引依赖前先评估增量。随包资源（放 `src-tauri/resources/`，如 jdt.ls 0.57.0 约 53.5MB）单独计，整包预计约 75MB）、前端加载速度、轮询频率（窗口不可见时必须停轮询，统一用 `useAppHidden` + `refetchInterval: false`，不要自己起 `setInterval` 轮询）。

**JS 产物体积预算**（`scripts/check-bundle-size.mjs` + `bundle-budget.json`）带 **5% 余量**：`--update` 自动按「实际 × 1.05 向上取整到 10KB」写预算，**不要手工贴着实际值写**——那会让正常开发涨 1~2KB 就把发版构建打红（2026-11-05 v0.1.2 与 11-07 的 mac 补发构建两次踩中）。余量只防日常增长误伤，真拖进大依赖（几百 KB 级）依然会被拦住。

**启动路径的定量目标**（2026-11-22 定）：

| 形态 | 目标 | 本机实测（2026-11-22） |
| --- | --- | --- |
| 安装版 / 内嵌 dist：exe 启动 → 前端首帧 | **≤ 2000 ms** | 1675 / 1692 / 1947 ms |
| `npm run dev`：cargo 秒过 → 首帧 | **≤ 8000 ms** | 6099 / 6440 ms（cargo 有编译那趟 2513 ms） |

**dev 那一行要连读**：首帧快慢取决于 preheat 是被 cargo 编译期吸收、还是与窗口抢 CPU。cargo 有活干时 preheat 藏在编译期里，窗口 2.5s 就出来；cargo 秒过时两者并行，首帧落在 6~6.5s。**别拿 2.5s 当常态**——日常改前端代码走的正是后一条路。

判据只认 `boot-history.jsonl`（`boot_timing::append_history_once` 每次启动落一条，按 `mode` 分 `dev` / `app` 两组），**不认任务管理器、不认感觉**。门禁 `boot-budget`（`npm run boot:check`，在 `win` scope）取各形态最近 10 次的中位数比 `scripts/boot-budget.json`，超 20% 红。**基线文件不入库**（`.gitignore` 已忽略，机器相关的数字对别人没意义），新机器第一次校验前跑 `npm run boot:update`；文件缺失或指纹（主机名）不符时只跳过、不判红。**改启动路径后必须真启动一次应用**，否则历史里没有样本，门禁只会打印「样本不足」。

🔴 **dev 首帧的大头是 vite 的 `transformIndexHtml` 首次调用（实测 8.2s，tailwind 懒初始化），不是 dep 预打包、也不是 monaco**。`vite.config.ts` 的 `ncforge-preheat-html` 插件把它挪到 cargo 编译期间执行 ⇒ 首帧 10.3s → 2.5s。**删掉这个插件，每次 dev 首帧回退 8 秒**，而它自己只会留一行 `[preheat]` 日志。挂载点必须是 `configureServer` **返回的 post 钩子**——在本体里 `httpServer` 还是 null，`once("listening")` 永远不触发（已踩）。四个已证伪的路子别再试：`optimizeDeps.exclude: ["monaco-editor"]`（首开编辑器 1.6→3.3s）、BFS 递归预热模块图（抢 CPU，首帧 7.1→23.3s）、tailwind `@source not "../target"`（无效）、`server.warmup`（预热模块而非 HTML）。

🔴 **采启动样本的 exe 必须来自 `npx tauri build --debug --no-bundle`，不能用 `cargo build` 的产物**：后者出的 exe（58MB）启动即静默退出、一条历史都不写，白等一轮（2026-11-22 踩过）。tauri CLI 那一步的资源嵌入 / config 合并是它能跑起来的前提。采样方式是「启动 → 轮询 `boot-history.jsonl` 新增一行 → 立刻关闭」，一轮 3 次，`npm run boot:update` 按形态各取中位数。

### 8.1 常驻循环 / 后台任务的硬性检查项（每新增一个就过一遍）

新增或修改任何 `loop` / 周期任务 / 事件消费循环时，**逐条回答**：

1. **让出点在哪里？** 必须能指出 `sleep` / `interval().tick()` / 阻塞系统调用 / 有界的 IO 其中一个。"循环里有 `.await`" **不算**——`await` 一个立即完成的 future 等于没让出。
2. **如果生产端异常，这个循环会变成什么？** 把"通道关闭 / 返回错误 / 立即返回"当成**必然会发生**的情形去推一遍。
3. **"流已结束"的信号有没有被处理？** 禁止 `let _ = rx.recv().await`。`None` / `Err` / `Ok(None)` 必须显式分支。特别注意：`timeout(d, fut).await.is_ok()` 对**已关闭的通道是 `Ok(None)` → `is_ok()` 为真**。
4. **每轮的单次成本是多少？** 频率 × 单次成本要能口头算出来。
5. **有没有兜底上限？** 吸收/重试/合并类循环必须有 `MAX_*` 或退避，使"生产端发疯"时最坏退化成固定频率。
6. **平台分支那一半怎么验？** 写了 `cfg(not(windows))` 就必须回答它在 mac 上的行为靠什么保证（CI 测试 / 代码契约注释 / 真机）——**不能靠"看着对"**。

### 8.2 空实现（no-op）必须写明对调用方的契约

接过一个资源然后什么都不做的空实现，代价不在它自己那一行，而在别的文件里。空实现处**必须写注释说明调用方需要怎么处理**，并优先还回"同步返回值"而不是"默默吃掉资源"。

### 8.3 本机构建 / 测试的资源红线（硬性规则）

开发机 15.8GB 内存，2026-11-01 连续两次 `0x10E VIDEO_MEMORY_MANAGEMENT_INTERNAL` 蓝屏（10-31 另有三次）；显卡 TDR 先于蓝屏 3 分钟发生。高内存压力会放大 iGPU 共享显存上的这类故障，所以**跑重任务时不许把机器顶满**。2026-11-02 又量到另一半代价：**跑一次测试会在 C 盘留 512MB 垃圾、内存顶到 99%**。下面五小节是规则，不是建议。

#### 8.3.1 唯一入口：`desktop/scripts/rust-gate.mjs`（禁止裸跑 cargo）

```bash
cd desktop
node scripts/rust-gate.mjs test  --no-default-features     # 等价 npm run gate:rust -- test ...
node scripts/rust-gate.mjs clippy --all-targets --no-default-features -- -D warnings
```

- **不许**再手敲 `cargo test` / `cargo clippy`——在 `src-tauri/` 里也不行，pre-push 钩子里的这两步已经改成调它。
- 它替你做三件裸 cargo 不做的事：`TEMP`/`TMP` → `src-tauri/target/test-tmp`（跑完清空）、`CARGO_BUILD_JOBS=3`、`CARGO_INCREMENTAL=0`；test 还自动补 `--test-threads=2`。
- 跑完会自检并告警：**本轮有没有把临时文件写回 C 盘的 `%TEMP%`**、`target/debug` 有没有涨破 6GB。看到告警按 §8.3.4 修，别当噪音。

#### 8.3.2 并发：按内存定，不按核数

1. **同一时间只跑一个重任务**：`cargo test/build/clippy` 与 `vite` / Playwright 不并发；也不许同时开两个 cargo（争同一个 PDB 会报 `LNK1207`，删掉对应 `.pdb` 重跑）。
2. **并发上限**：编译 **3 路**（`.cargo/config.toml` 的 `[build] jobs = 3`，wrapper 再用 `CARGO_BUILD_JOBS=3` 压一遍），测试 **2 线程**，Playwright 保持 headless。实测冷编最低可用内存：3 路 **3.0GB**、4 路 **2.0GB**——4 路已经贴线，别往上调。
3. **开跑前看余量**：`powershell.exe -NoProfile -Command "Get-CimInstance Win32_OperatingSystem | Select-Object FreePhysicalMemory,TotalVisibleMemorySize | Format-List"`；未测过的重任务以 **3GB** 可用内存起跑，低于 4GB 时设 `CARGO_BUILD_JOBS=1`，4GB 以上最多 3 路；测试仍为 2 线程，重任务仍串行。已有相同缓存、并发条件的成功采样时，以「该类任务实测最大内存消耗 + 至少 1GB 余量」决定能否运行，低于该余量暂缓。记录启动、最低及结束可用内存和任务结果，以实测决定后续阈值，不能把一次增量构建通过当成冷编译上限。
4. **后台任务完成即收**，不堆积；长任务用后台运行 + 完成通知，不要盲等或轮询。
5. 用 `| tail` 看输出时，退出码是 `tail` 的——判定构建成败必须看输出里的 `error:` / `test result:`，或单独取 `PIPESTATUS[0]`。

#### 8.3.3 磁盘：不许给依赖开全量 debuginfo

- 现状（2026-11-02 定）：`[profile.dev/test] debug = "line-tables-only"` + `[profile.dev/test.package."*"] debug = false`。改前 `target/debug/deps` **14.24GB，其中 93 个 `.pdb` 占 9.46GB**；改后 `target/debug` 只有 **2.35GB**、`.pdb` 0.33GB。
- **别为了「能单步进依赖」把 `package."*"` 长期改回 `true`**：那 9GB 不只是磁盘，它更是 link.exe 峰值内存的主要来源。真要钻依赖就临时改、调完改回来。
- 新增依赖 / 测试目标后 `target/debug` 又涨过 6GB，**别直接 `cargo clean` 糊过去**（会连依赖 rlib 一起废掉，下次全量重编）。
- 🔴 **debuginfo 关掉之后，涨破 6GB 的元凶换人了**（2026-11-13 实测 17.18GB；`.pdb` 只占 2.36GB，且经时间戳核对**全是新产物、没有一份是 11-02 前的历史遗留**）：

  | 位置 | 大小 | 成因 |
  |---|---|---|
  | `target/debug/incremental/` | 8.11 GB | 增量缓存（`.bin` 6.03 + `.o` 1.93），只增不减 |
  | `deps/` 里同名旧 hash | 6.03 GB | 196 个测试目标各产一份 `exe+pdb`，cargo 不回收上一轮的 hash |
  | `build/` 重复目录 | 0.88 GB | 同一 crate 多份 `-<hash>` 目录，只该留最新 |

  清理顺序（实测 17.18GB → 2.16GB，随后 `cargo check` 重编 4 分钟通过，属预期代价）：
  1. 整删 `target/debug/incremental`；
  2. `deps` 下 `.exe/.pdb/.rlib/.rmeta` 按「去掉 16 位 hash 后的同 base，只留 mtime 最新一份」删；
  3. `build` 下同一 crate 的多个 `-<hash>` 目录只留最新（旧目录约 36MB/份）。
- 🔴 **dev 在跑时 `cargo test` 必红**：Windows 不允许替换正在运行的 `target/debug/nc-forge.exe`，cargo 以 `failed to remove file … (os error 5)` 退出。别当成代码问题——先 `Get-Process nc-forge` 与 `Win32_Process` 的 `ParentProcessId` 确认是不是有人开着 `cargo run` / `tauri dev`。
- 🔴 **安装版在跑时 `npm run dev` 会「假死」**：`tauri-plugin-single-instance` 无条件注册，dev 的 exe 一启动就把**已存在的安装版窗口**提到前台、自己退出。现象是「dev 看着起来了，但窗口是旧的、`boot-history.jsonl` 不多一行、热更新无效」。启动 dev 前先 `taskkill //F //IM nc-forge.exe`。这与上一条是同一个单实例锁的两面（2026-11-22 从 cc-bridge 的同款规则学来，它记的是同一个现象）。

#### 8.3.4 测试临时目录：不许落系统盘，不许造大文件

- **根目录**：测试统一用 `std::env::temp_dir()`，wrapper 已把它指向 `src-tauri/target/test-tmp`（D 盘、随 `cargo clean` 消失、跑完清空）。**不要硬编码** `C:\...` 或 `%TEMP%` 路径。
- 🔴 **禁止用 `set_len` / 大 `write` 造「超大文件」当测试数据**。NTFS 上 `SetEndOfFile` **真的分配**空间（不是稀疏文件）：`local_history` 曾用 `set_len(MAX_TOTAL_BYTES + 1)` 造"稀疏文件"，一次门禁往 C 盘写 **512MB** 且永不回收，累积成 1981 个目录 / 5.12GB。要测「文件比预算大」，把预算做成参数注入（参照 `local_history::capture_limited`）。
- **测试创建的临时目录必须能回收**：优先 `TempDir`；手写 `join` 的用完要删。wrapper 的统清空只兜本轮，不救历史残留。
- **新增涉及落盘 / 大对象的测试后**，本地跑一次门禁，确认输出里没有 `[gate] ⚠️` 开头的临时目录泄漏告警。
- 清理历史残留**只删本工具自己的前缀**（`ncf-*` / `nc-forge*` / `ncforge-*`），不许对 `%TEMP%` 整体 `rm -rf`——那里还有系统和其他软件的文件。

#### 8.3.5 怀疑反弹时的核对命令

```bash
# target/debug 体积（先按一级目录分组看，pdb 早已不是大头）
powershell.exe -NoProfile -Command "$p='desktop\src-tauri\target\debug'; '{0:N2} GB' -f ((Get-ChildItem $p -Recurse -File | Measure-Object Length -Sum).Sum/1GB)"
# 谁在占：逐个子目录算（incremental / deps / build）
powershell.exe -NoProfile -Command "$p='desktop\src-tauri\target\debug'; Get-ChildItem $p -Directory | ForEach-Object { '{0,-16} {1,7:N2} GB' -f $_.Name, ((Get-ChildItem $_.FullName -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum/1GB) }"
# C 盘残留目录数（健康值是 0~个位数）
powershell.exe -NoProfile -Command "Get-ChildItem $env:TEMP -Directory | Where-Object Name -like 'nc*' | Measure-Object"
```

## 9. 方案设计需考虑用户体验

交互流畅度、反馈及时性、边界状态（加载中 / 空状态 / 错误）。白名单为空、连接失败等场景要有明确引导，不让用户盲猜。

## 10. 前端改动不用重启 dev，Rust 改动必须重启

`tauri dev` 运行中，前端改动 Vite HMR 自动热更新；**改动 Rust 后端（`src-tauri/`）HMR 不生效**，须重启 dev 或重新 build。

## 11. 改动 UI 前必须读取真实组件源码

生成 HTML 设计稿前，先读相关 `.tsx` 与样式（`index.css` / TailwindCSS 变量）源码，设计稿的样式、结构、图标、文案必须与真实代码一致，不得凭空自创。

## 11.1 判「有没有 / 做没做」一律以代码为准，旧台账不可信

🔴 **`docs/` 里的对标台账与方案会过期，而且过期得很安静。** 2026-11-15 实测复核发现
`NCForge-能力台账-对标IDEA-20261102.md` 有 **9 条判定是错的**：3 条标「缺」的早已实现、
6 条标「不做」的也早已实现（文件模板、提取参数、移动类/改签名/内联重构、SSR、批量检查、
Inlay Hints、jar 内搜索）。**该文已停用**，头部与 §0 有逐条更正。

**规矩**：
1. 判「缺 / 不做 / 待验证」之前**当场 grep**，不许引用任何台账的结论。台账只当线索。
2. 「服务端不支持」≠「做不了」——类型层级、Inlay Hints 都是自研绕过的。
3. 结论被推翻时**就地更正原文并标注日期**，不要只在别处写一份新的（旧文仍会被读到）。

**当前真源**（引用前先读）：

| 主题 | 真源文档 |
|---|---|
| 代码编辑能力与速度 | `docs/NCForge-代码编辑能力-对标与超越方案-2026-11-15.md` + `docs/NCForge-代码编辑-6条落地-2026-11-15.md` |
| 数据库能力边界 | `docs/NCForge-数据库行业差距终版台账-2026-11-10.md` + `docs/NCForge-数据库能力边界决策-2026-11-10.md` |
| 速度基线数字 | `cd desktop && npm run test:perf`（结论落 `src-tauri/target/perf/`）；**没数就是未测**，不沿用旧值 |

已停用 / 仅作历史：`NCForge-能力台账-对标IDEA-20261102.md`、`NCForge-对标IDEA-能力缺口-20261101.md`、
`NCForge-代码智能-M4-方案设计-20261028.md` §6 第 2 条（格式化决策已推翻）、
`代码区对标主流开发工具能力补齐方案-2026-11-14.md` 的第三/四批部分条目。

## 12. 文件存放目录与命名规范

| 文件类型 | 存放目录 |
|---------|---------|
| `.md` 文档 | `docs/` |
| `.html` 设计稿 | `design/` |

（README.md 保留在项目根。）

**命名一律用中文**：文件名主体用简体中文描述主题，禁止英文短语、蛇形拼接；日期后缀 `-YYYY-MM-DD` 放末尾；同类多稿用 `-方案A` / `-v2` 区分。允许出现的 ASCII 仅限：日期数字、`vN` 版本后缀、已进入中文技术语境的缩写（`MCP` `UI` `AI` `bug` 等）。

## 13. 换行符统一为 LF

根目录 `.gitattributes`：`* text=auto eol=lf`（二进制显式 `binary` 保护）。提交或新增文本文件保持 LF 写入。不要改回 CRLF 方向。

## 14. 提交前必须审查一遍本次改动有无 bug

用户说「提交 / commit」后，**先不要直接 `git add`**。按顺序执行：

1. **逐文件审 diff**（`git diff` + 新增文件通读），重点查：逻辑错误、边界条件（空值/越界/极端输入）、安全问题（凭据泄漏、路径/注入）、遗漏的接线点（改了 A 却没改调用方）、与既有约定的冲突。
2. **有问题当场修复**，修复后重跑 `node scripts/gate.mjs`（全量、与 CI 同源），再进入提交流程。只想重跑某一项时用 `--only <id>`，别凭记忆拼命令。
3. **确认无问题才提交**；审查发现但「决定不修」的点，须在 commit message 或回复里向用户说明。
4. 工作区混有并行会话改动时，按批次归属分开处理，只审查并提交本批文件，绝不 `git add -A`。

## 15. 修一个问题时，同类问题一并修完

修复任何问题时（用户反馈、自测发现、审查发现），**先做同类扫描，再动手**：

1. **找全同类**：同一根因、同一模式的全部位置——同一函数的所有调用点、同源的文案生成器、同类弹窗/列表/模板、同一 CSS 状态选择器、同一枚举的各个分支。用 grep / 类型引用列出清单，不能只修复现路径上的那一处。
2. **一次修完、一次验证**：同类项放在同一批交付；验证要覆盖每一类，而不是只跑最初那个场景。UI 类问题要在真实界面逐类走查（如字段、表名、函数、条件模板、动作），并检查相邻宽度、窄窗、空值等边界。
3. **范围边界**：同类 = 同一根因或同一套展示/交互契约，不是顺手重构无关代码；发现超出本问题范围的大改，先说明再另开一批。
4. **修不完要明说**：因产品取舍暂不修的同类项，必须在交付时点名剩余项、原因和触发条件，不能沉默略过。

本条约束“修什么范围”；§14 约束“提交前怎么审”。两者都过才提交。

---

## 发版流程

当用户说 **"tag"** / **"打tag"** 时，走 `npm run release`，**不要手抄步骤**：

```bash
cd desktop && npm run release -- --patch      # 或 --minor / --major / version X.Y.Z
```

`desktop/scripts/release.mjs` 一条命令完成：bump `Cargo.toml` 真源 → 同步另两处版本 → 在 `CHANGELOG.md` 顶部插版本段（`git log` 自动分类出草稿 + 交互填「更新摘要」）→ commit → push main → tag → push tag。

**跑之前必读（这四件事脚本替你做不了，顺序错了要返工）：**

1. **功能代码先单独 commit**——`release` 只 `git add` 元数据文件（版本三件套 + `Cargo.lock` + CHANGELOG + README + `changelog.generated.ts`，精确清单见 `release.mjs` 的 `const files`），**不含任何功能代码**。
2. **发版前停 dev**——钩子要跑两次 cargo，dev 占着 `target/` 锁会让门禁失败。
3. 🔴 **非 TTY（AI 执行）改不了摘要**：不交互时脚本只准备到 commit、不 push/tag（防误发）。要在 tag 前精修摘要，必须走：`release`（只 commit）→ 手改摘要 → `node scripts/gen-changelog.mjs` → `git commit --amend --no-edit` → push main → `git tag vX.Y.Z` → push tag。顺序反了摘要就冻在 tag 里。
4. 拿不准时先 `npm run release -- --patch --dry-run`：只打印将要做什么，不动任何文件。

**CHANGELOG 结构（CI 与脚本都依赖）**：版本段顶部先写 `### 更新摘要`（一句话人话，会渲成更新弹框顶部高亮卡片；禁止代码符号/根因），再按 `### 新增` / `### 修复` / `### 变更` / `### 优化` / `### 安全` 写 1~3 条用户能看懂的点；`### 技术细节` / `### 实现说明` / `### 开发者` 小节不进弹框（`build.yml` 正则会剔除）。

### Gitee 镜像（发版成功后做，只能本地执行）

GitHub Release 出包后，把同一批产物镜像到 Gitee（客户端更新端点的兜底源）：

```bash
cd desktop
HTTPS_PROXY=http://127.0.0.1:7897 NO_PROXY=gitee.com,localhost,127.0.0.1 \
  GITEE_TOKEN=<token> npm run mirror:gitee -- vX.Y.Z
```

1. 🔴 **必须带 `HTTPS_PROXY`**：脚本用 `gh release download` 拉资产，直连 GitHub 只有 ~25KB/s（85MB 要跑一小时，现场表现为「卡在 2/6 下载」）；走代理 2.4MB/s。Gitee 侧上传反而是直连更快（3.5~7MB/s），所以用 `NO_PROXY=gitee.com` 把它排除在代理外。
2. 🔴 **中断后重跑前先删 `<TEMP>/ncforge-gitee-mirror-<tag>/assets`**：脚本按 `existsSync` 判断「已下载」，被 kill 留下的半截文件会被当成完整文件上传，镜像出去就是坏包——而脚本自检只看 raw 版本号和附件是否 200，不重新比对源文件，所以不会报错。
3. 🔴 **不要在 CI 里做**：境外 runner 到 Gitee 只有 ~50KB/s，实测 13 分钟被断连（`send-pack: unexpected disconnect`）。raw 的 `releases` 分支只放几 KB 清单；大文件走发行版附件——Gitee raw 对 >50MB 返回 403 `large file require login for access`（jdtls.zip 56MB 正好踩线）。
4. **令牌只从环境变量传**，不写进任何入库文件、不落 `.env`。
5. **验收（脚本自检之外再抽查一次）**：`raw/releases/latest/updater-gitee.json` 跟随重定向后 200、`version` 与 tag 一致、`url` 指向 `gitee.com/<repo>/releases/download/<tag>/...`；各附件 `Content-Length` 与本地 `assets/` 内文件大小逐个相等。

> CI 说明：main push 跑 `frontend`（体量/knip/契约/token/UI/Rust 临时目录棘轮/eslint/tsc/vitest/vite build/体积预算）、Windows `test`（fmt/machete/clippy/test）、macOS `check`（clippy/test）；**tag 时 `test` job 被 `if` 跳过**，改由 `build-macos` → `build-windows` 串联，Windows 内先 `cargo test --release` 再打包。tag 前确认测试可过。

> ⚠️ **pre-push 钩子会自己跑全部门禁，push 前不要手动起独立 `cargo test`**（会争抢 `target/` 构建锁导致钩子失败）。
>
> 🔴 **门禁清单只有一处真源：`desktop/scripts/lib/gate-plan.mjs`**。增删门禁只改那里的 `STEPS`，`pre-push` 与 CI 都只引用它：
> - 本地全量：`node scripts/gate.mjs`（钩子就是这一句，也等价于 `npm run gate`）
> - CI 每步：`node scripts/gate.mjs --only <id>` —— 工作流里**不许再写命令本身**
> - 一致性：`node scripts/gate.mjs --verify-ci` —— 断言每个 job 的 id 序列 == 清单里该 scope 的序列；少了、多了、顺序漂了、或谁又手写了一遍命令都会红（本地 `npm test` 的 `pretest` 也会跑这条断言）
> - 看清单：`node scripts/gate.mjs --list`
>
> 当前 15 项，按「失败越快越靠前」排。历史教训（11-06）：清单原先抄在三处（钩子 + build.yml 的两个 job），`cargo fmt --check` 因此从 11-05 起在 CI 里一次都没跑过；按记忆手动跑又漏了 knip / 设计 token / UI 约定 / 体积预算四项，push 后 CI 三个 job 全红。
>
> **pre-commit（提交前，30 秒内）**：只有三项 —— 设计 token / `cargo fmt` / `tsc`，清单同样在 `gate-plan.mjs` 的 `PRECOMMIT`。它按**暂存文件后缀**挑：只改文档时三项都跳过并打印「跳过：…」，改 `.rs` 跑 fmt、改 `.ts/.tsx` 跑 tsc、改 `.css/.tsx` 跑 token。eslint / vitest / clippy / cargo test 一律不进——钩子一旦超过半分钟就会被 `--no-verify` 绕过，等于没有。tsc 带增量缓存（`node_modules/.cache/tsc.tsbuildinfo`）：冷跑 ~23s，热跑 ~8s。同工作树里别人的半成品把 tsc 弄红时，用 `git commit --no-verify` 跳过，不要改自己的代码去迁就它。
>
> 🔴 钩子靠 `core.hooksPath` 生效：`npm install`（postinstall）与 `npm run dev`（predev）会自动设好，手工修复是 `git config core.hooksPath .githooks`。用传统 `cp` 方式装的话记得 `chmod +x`——没有可执行位的钩子会被 git 静默跳过，一项门禁都不跑。钩子没启用时 `node scripts/gate.mjs` 会打印一行提醒。

### Commit 前缀规范

| 前缀 | 分类 | 示例 |
|------|------|------|
| `feat:` | ✨ 新功能 | `feat: 新增导出配置命令` |
| `chg:` / `change:` | 🔄 变更 | `chg: 更新端点改为多源回退` |
| `fix:` | 🐛 修复 | `fix: 修复托盘菜单重启后不刷新` |
| `refactor:` | 🔧 重构 | `refactor: 拆分 ConnectTab` |
| `docs:` | 📖 文档 | `docs: 更新 README 快速开始` |

## 附：更新架构关键决策（改动前必读）

- **单飞闸（SingleFlight）**：`commands/update.rs` 同一时刻只允许一个检查，重复调用直接返回进行中的状态——防止用户连点出多个下载。
- **多源回退**：`tauri.conf.json` 的 endpoints 数组按序尝试，配了 `APP_GITEE_REPOSITORY` env 才启用 Gitee 候选组（没配镜像时第一候选必然 404，每次检查白等一轮退避）。
- **updater.json 跨平台合并**：mac 与 Windows 两个 job 各产平台片段，由 build-windows 用 `UPDATER_MERGE_INTO` 合并成完整 updater.json——**防止两个平台互相覆盖**。改动发版链时先读 `scripts/generate-updater-json.mjs` 头部注释。
- **密钥必须自签**：每个新应用必须自己 `tauri signer generate`，公钥进 `tauri.conf.json` 的 `plugins.updater.pubkey`，私钥进 GitHub secret `TAURI_SIGNING_PRIVATE_KEY`。**复制壳子的密钥对是发不了版的**（验签必失败）。
