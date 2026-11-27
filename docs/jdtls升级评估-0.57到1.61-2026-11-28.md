# jdt.ls 升级评估：0.57.0（2020-06）→ 1.61.0（2026-09）

> 评估日期：2026-11-28 · 版本基线：NCForge 0.6.0
> 结论口径：这是**一次跨代升级**，不是一次版本号 bump。可行，但成本结构与原先设想不同。

---

## 一、结论先行

1. **"重新适配 4 个自定义命令"这个前提是错的** —— 实际是 **9 个**（`plugin.xml` 里逐个声明），其中 **3 个依赖上游已删除的内部 API**，需要重写而不是重编译。
2. **"中间有大量索引和内存优化"缺少证据** —— 上游 CHANGELOG 里没有索引/内存专项条目；性能条目集中在 Maven/Gradle 导入与监听器延迟注册，而 NC 是纯 Eclipse 工程（无 pom/build.gradle），这部分收益对我们**接近零**。新版本 bundle 更多、基础内存更高，不是更省。
3. **真正的门槛不是扩展 jar，是运行期 JRE** —— 0.57 是最后一个能跑在 Java 8 上的版本，1.61 要求 **Java 21**。这一条连带把 ecj 桥（约 2400 行内部 API）一起拖下水。

**建议**：不现在全量升级。先做 3 天 spike 验证三件事（见第六节），拿数据再决策。若三项全绿，再按第八节的工作分解立项。

---

## 二、事实核查

| 项 | 事实 | 证据 |
|---|---|---|
| 当前版本 | `0.57.0.202006172108`（2020-06-17） | `resources/jdtls/plugins/org.eclipse.jdt.ls.core_0.57.0.202006172108.jar` |
| 最新版本 | `1.61.0`（2026-09-03） | Eclipse 项目页 / GitHub tag v1.61.0 |
| 中间正式版本 | **52 个**（1.0 ~ 1.61），非"约 60" | Eclipse 项目 release 列表 |
| 0.57 的地位 | 最后一个**能在 Java 8 上运行**的版本 | `scripts/fetch-jdtls.mjs` 版本锁注释（原话："升版会直接起不来"） |
| 1.61 运行要求 | **Java 21（最低）** | v1.61.0 tag 的 README `Requirements` |
| 门槛演变 | 1.28 文档写明 17 → **1.44.0 明确 17 升 21** | CHANGELOG 1.44.0 `debt - Bump minimum required Java Execution Environment from 17 to 21` |
| 编译目标支持 | 1.61 仍支持编译 Java 1.8 项目 | v1.61.0 README `Supports compiling projects from Java 1.8 through 25` |

注意最后两行的分离：**编译目标仍是 Java 1.8（我们的项目不受影响），但运行语言服务本身需要 Java 21**。这是本次评估的核心矛盾。

---

## 三、硬约束（按阻塞强度排序）

### 🔴 约束 1：运行期 JRE 21，而现场只有 ufjdk 1.8

`JdtlsLaunch::command()` 用 `self.java_exe` 直接拉起 jdt.ls（`src/lsp.rs:262`），该路径来自 `nc_home::resolve().java`，即 NC 自带 JDK 1.8。1.61 在 Java 8 上会在类加载阶段就失败。

附带的具体适配点（实测会卡住启动的）：
- 当前启动参数**没有** `--add-modules=ALL-SYSTEM` 与两条 `--add-opens`（`src/lsp.rs:264-283` 只有 `-D` 与 GC 参数）。Java 21 下 Equinox 反射访问 `java.base` 必须靠这两条，否则起不来。
- `-noverify` 在 Java 13+ 已废弃，21 上仍接受但会告警，应删。
- `-Dsun.zip.disableMemoryMapping=true`、`-XX:+UseParallelGC` 在 21 上仍有效，可保留。

**工程代价可控**：项目已有 JRE 按需分发先例 —— `pack-resources.mjs` 的 `ncdb` 包就是「JRE + 驱动」，deflate 后约 40MB，且已处理"JRE 平台强相关、跨平台打包直接报错"的问题（`pack-resources.mjs:108-119`）。新增一个 `jre21` 包或把 JRE 折进 jdtls 包，走同一套 `fetch-*.mjs` 通道即可。代价是 **+40MB 量级的按需下载 × 平台矩阵（win/mac/linux × x64/arm64）**，这与 0.6.0 刚把安装包从 63.8MB 砍到 8MB 的方向相反。

### 🔴 约束 2：ecj 桥被同一个 ECJ 绑死（约 2400 行内部 API）

`resolver_env()` 把 **jdtls plugins 全集**当 classpath，用 **NC home 的 java** 跑桥（`src/commands/lang_binding_cmds.rs:192-208`），注释里钉死了判据："两边必须拿到同一个 jdtls——ECJ 版本不一致会让索引说在 3 行、resolver 说在 5 行"。

现状工作量：

| 文件 | 行数 | 依赖面 |
|---|---|---|
| `ecj-bridge/BindingResolver.java` | 940 | `org.eclipse.jdt.internal.compiler.ast.*`、`batch.FileSystem`、`env.*` |
| `ecj-bridge/NcIndexer.java` | 935 | `jdt.core.dom.*`、`internal.compiler.classfmt.ClassFileReader` |
| `ecj-bridge/NcEcjBridge.java` | 528 | `internal.compiler.classfmt.*`、`lookup.TagBits`、`impl.Constant` |

ECJ 从 3.22 到 2026-09 平台版本，`internal.compiler.*` 的签名/常量必然有变动。所以：
- 桥**必须换 JRE 21 运行**（否则加载不了新 ECJ 的 Java 21 字节码）；
- 桥源码可以保持 Java 8 字节码（JRE 21 向下兼容），但**必须重新编译并逐个修 `internal.*` 的编译错误**；
- `build-bridge-jar.mjs` 的「Java 8 编译约束 + ecj-bridge-contract 校验」要重新定义边界；
- 全部索引/绑定契约测试要重跑 —— 这是**行为级回归**，不是编译通过就完事。

这条是本次升级里**最容易被低估**的部分：它不是"配置文件改一下"，是 2400 行贴着 ECJ 内部实现的代码要跟着上游走。

### 🟠 约束 3：9 个自定义命令，其中 3 个要重写

`jdtls-ext/plugin.xml` 实际注册 9 个命令：

| 命令 | Handler | 用到的上游 API | 适配判断 |
|---|---|---|---|
| `ncforge.typeHierarchy` | TypeHierarchyHandler (263) | `JsonRpcHelpers`（ls 内部）、`IType.newTypeHierarchy` | 🟢 **可直接退休** —— 1.61 原生支持 LSP `typeHierarchy` |
| `ncforge.includeType` | IncludeTypeHandler (53) | `JDTUtils`、`IClasspathEntry` | 🟡 重编译；类路径更新语义需实测 |
| `ncforge.completionMetadata` | CompletionMetadataHandler (40) | `JDTUtils` | 🟢 低风险（且新版已原生返回 deprecated 标记，可能可退休） |
| `ncforge.batchInspect` | BatchInspectHandler (45) | `OrganizeImportsOperation`（core.manipulation） | 🟡 签名变动 |
| `ncforge.projectClasspath` | ProjectClasspathHandler (45) | `JDTUtils`、`Path` | 🟢 低风险 |
| `ncforge.fieldAccesses` | FieldAccessHandler (62) | `SearchEngine`/`SearchPattern` | 🟡 中等 |
| `ncforge.structuralSearch` | StructuralSearchHandler (93) | `ASTRewrite`、`lsp4j.*` | 🟡 lsp4j 0.9 → 0.2x API 变化 |
| `ncforge.signatureWorkbench` | SignatureWorkbenchHandler (228) | **`o.e.jdt.ls.internal.corext.refactoring.rename.RenameSupport`**、`RippleMethodFinder`、**`o.e.jdt.internal.core.JavaElement`** | 🔴 **重写** |
| `ncforge.refactorWorkbench` | RefactorWorkbenchHandler (119) | **`internal.corext.refactoring.code.InlineMethodRefactoring` / `InlineTempRefactoring`**、`internal.corext.refactoring.reorg.*` | 🔴 **重写** |

上游已明确删除这些内部 API：
- `1.28.0` — `Remove more o.e.jdt.ls.internal.corext classes and use from jdt.core.manipulation`
- `1.31.0` — `Delete large number of files/API now accessible through org.eclipse.jdt.core.manipulation`

**唯一的好消息**：扩展点 `org.eclipse.jdt.ls.core.delegateCommandHandler` 在 1.61 仍然存在，`IDelegateCommandHandler.executeCommand(String, List, IProgressMonitor)` **签名一字未变**（已核对 main 分支源码）。所以 9 个 handler 的骨架不用推倒，坏的是它们伸手去够的那些内部类。

### 🟠 约束 4：java-debug 必须同步换代

`java_debug_bundle()` 硬编码 `com.microsoft.java.debug.plugin-0.32.0.jar`（`src/commands/lang_cmds.rs:118-124`），那是**最后一个声明 JavaSE-1.8 的构建**（0.35.0 起要 Java 11）。JRE 换 21 后旧 java-debug 仍能跑，但它内部的 JDI/Launching 与 1.61 的 `org.eclipse.jdt.launching` 版本不匹配的风险很高（共享 OSGi 容器）。换代则要重新验证 DAP 会话建立、`vscode.java.startDebugSession` 命令名、以及我们自己 DAP 客户端（工作台自连）的握手假设。

### 🟡 约束 5：config_win 裁剪规则整份重做

`resources/jdtls/config_win/config.ini` 里的 `osgi.bundles` 是 2020-06 的 70 余个 bundle 清单，1.61 的集合完全不同（新增 fernflower 反编译器、`org.eclipse.jdt.core.manipulation` 权重上升等）。裁剪规则、`usable_jdtls()` 的必需项判据（`src/commands/lang_cmds.rs:69-110`）、`prepare_config()` 的 osgi_dir 逻辑都要复核。

### 🟡 约束 6：`java.*` settings 大面积复核

`build_settings()`（`src/lsp.rs:320+`）里几十个 key 是 0.57 时代写的。6 年间 `java.completion.*`、`java.configuration.*`、`java.import.*` 有新增/改名/废弃。必须逐项对照 1.61 的 `package.json` 配置清单，否则表现为"设置静默无效"——这类问题不会报错，只会让人觉得"升级后功能变差了"。

---

## 四、收益盘点（区分真实与名义）

| 类别 | 条目 | 对我们的实际价值 |
|---|---|---|
| ✅ 真实 | LSP 原生 Type Hierarchy | 可删 263 行 handler + 一条往来链路 |
| ✅ 真实 | 原生 deprecated 标记（completion resolve） | 可删 40 行 handler |
| ✅ 真实 | 6 年 bug 修复（补全排序、诊断准确率、搜索边界） | 无法量化，但是升级的主要正当理由 |
| ✅ 真实 | 内置 FernFlower 反编译、inlay hints、LSP 3.18 | 新增能力，与现有 CFR 可能重叠 |
| ⚪ 名义 | 支持 Java 17/21/25 语法 | **为零** —— NC 源码是 Java 1.8 |
| ⚪ 名义 | Maven/Gradle 导入性能优化（1.44/1.50/1.53/1.61 的性能条目） | **接近零** —— NC 无 pom/build.gradle |
| ❌ 反向 | 内存 | 新版本 bundle 更多、语言特性更多，**基础占用更高**；每实例 `-Xmx` 是我们在控制（`LANG_INSTANCE_MAX=3`），升级不会让 3×700MB 变小 |

**"索引优化"需要特别澄清**：我们自己感知到的索引慢，瓶颈在 `java_types::TypeCatalog` 与 Rust 侧 jar 扫描（见 `MEMORY-jar-search`），不在 jdt.ls 的索引。换 jdt.ls 不解决那个问题。

---

## 五、三条路线

### 路线 A（推荐）：留在 0.57，做定点补强
- 明确把"索引/内存"问题归因到自有 Rust/ECJ 层，按既有台账推进（jar 搜索、TypeCatalog、SVN 列表窗口化）。
- 0.57 的已知缺陷用我们自己的扩展 jar 补（这套机制已经跑了 9 个命令，证明可行）。
- 代价 0，风险 0；代价是继续背着 6 年陈旧版本，未来升级窗口只会更贵。

### 路线 B：全量升到 1.61
- 工作量（粗估，基于上面 6 条约束，非承诺）：JRE 分发 3~5 人日；ecj 桥 8~15 人日（含契约回归）；9 个命令 8~12 人日（含 2 个重写）；java-debug 2~4 人日；config + settings 3~5 人日；影子工程/`.classpath` 实测 3~5 人日；总计 **约 27~46 人日**，另有不可预估的内部 API 反复。
- 收益：见第四节，以 bug 修复为主。
- 风险：中偏高。不属于"中等风险、单独评估"，属于**跨代迁移**。

### 路线 C（先做）：3 天 spike 验证，拿数据再决策
不改主干，在 `D:/BDrj/AImemory/jdtls-spike/` 下独立验证三件事（第六节）。这是本次评估的直接建议。

---

## 六、spike 方案（3 天，可执行）

前置：准备 Temurin JRE 21（Windows x64 zip）+ jdt.ls 1.61 milestone 包，均放在 `D:/BDrj/AImemory/jdtls-spike/`，不碰仓库资源目录。

| # | 验证项 | 方法 | go 判据 |
|---|---|---|---|
| 1 | **扩展 jar 能不能编过** | 用 JRE 21 的 javac，以 1.61 plugins 全集为 classpath，编译 `jdtls-ext/src`（`--release 8` 保持字节码兼容） | 9 个 handler 中 ≥7 个零改动编译通过；失败项的错误类型是"类不存在/签名变"而非"整体架构不兼容" |
| 2 | **ecj 桥能不能编过** | 同上，编译 `ecj-bridge/*.java` | 错误数可枚举（<30 处），且集中在 `internal.compiler.*` 常量/签名，无结构性重写 |
| 3 | **影子工程能不能起来** | 用 1.61 + JRE 21 拉一个真实 NC 模块的影子工程，跑 `initialize` + 一次补全 + 一次诊断 | 索引走完、补全有结果、诊断行号与 0.57 基线一致（抽样 20 个文件对比） |

补充记录项（不设 go 门槛，但要量化）：冷启动到 `ready` 的耗时、`-Xmx` 默认值下的 RSS、`typeHierarchy` 原生命令是否可直接替代自定义实现。

**no-go 触发条件**：第 1 或第 2 项出现"必须重写架构"级别的问题，或第 3 项诊断行号出现系统性偏移（说明 ECJ 行为变了，索引契约整体失效）。

---

## 七、若走路线 B：回滚与止损设计

- **版本目录并存**：资源包路径已是 `config_dir/resources/jdtls@<版本>`（`src/commands/lang_cmds.rs:56`），天然支持新旧并存。升级后保留 0.57 包一个版本周期，前端加"代码智能引擎版本"切换开关（仅内部灰度用），出问题一键退回。
- **JRE 与 jdtls 解耦**：JRE 21 用独立 pack（`jre21`），不折进 jdtls 包 —— 否则以后换 jdt.ls 版本会连带重下 40MB。
- **桥的止损**：桥继续保留 Java 8 字节码，只在启动参数里换 JRE；一旦新版 ECJ 的行为回归不通过，可以只把**桥**切回旧 ECJ + 旧 JRE，语言服务单独前进（代价是承认"两个 ECJ"的行号风险，仅作临时手段）。
- **判据留痕**：升级后第一件事是把 `index-probe`（`tools/index-probe/`）在真实工程上跑一遍，与 0.57 基线存成对照表，否则"感觉变慢了"无法归因。

---

## 八、一句话给决策者

这次升级的**收益是"少踩旧 bug"，不是"变快"**；成本的大头不在那 9 个命令，而在"必须自带一个 Java 21"以及被它拖下水的 2400 行 ECJ 内部 API 代码。如果当前没有具体的、由 jdt.ls 0.57 导致的用户可感问题，这笔投入的回报率很低；如果有，先把那个问题定位出来 —— 它大概率不在 jdt.ls 这一层。
