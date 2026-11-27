# NCForge 多工程语言服务：Eclipse 对照与合并实例方案

- 日期：2026-11-28
- 状态：**调研完成，未动代码**
- 一句话结论：Eclipse 没有"切工程冷启动"，是因为它**不存在"切工程"这个动作**；我们的冷启动是"每工程一个 jdt.ls 进程"这个架构的必然产物，不是索引没落盘。真正的解法是把实例合并，而不是把索引做快。
- 适用范围：`ShadowMode` / `LangRun` / `data_dir_for` / 多工程 v2 显示集合

> 本文所有结论标注来源：`[实测]` = 本机量到的数据，`[代码]` = 仓库内可核对的文件:行号，`[推断]` = 尚未验证的假设，**动手前必须先验**。

---

## 1. 问题

用户诉求（原话）：

> 多工程直接在左侧树目录显示出来，类似 Eclipse 导入工程后可以操作多个工程，有关联关系的工程。

显示层已解决（见 `workspace_projects::merge` 第 5 参 `workspace`，`members == None` 时自动扫工作区目录，2026-11-27 落地）。**剩余问题是切换成本**：在 8 个工程之间来回操作，每次切到未被索引的工程，补全/跳转要等几分钟。

本文只讨论这个成本从哪来、Eclipse 为什么没有、以及该怎么消掉。

---

## 2. Eclipse 的三层机制

对标结论：**Eclipse 快不是因为索引算法更好，而是因为它在架构上就没有"切换"这个动作。**

### 2.1 没有"当前工程"这个概念

Eclipse 只有*当前编辑器*和*当前选中项*。8 个工程同时 open 时，8 个都常驻内存，索引同时有效。在 Package Explorer 里点 `pm` 下的类，只是焦点变化，**没有任何服务被启动或停止**。

所以"切工程冷启动"在 Eclipse 里不是"很快"，而是**不存在可切换的对象**。

### 2.2 索引是工作区级的，且不跟工程绑定卸载

所有工程的 `.index` 全部共存于同一个目录：

```
<workspace>/.metadata/.plugins/org.eclipse.jdt.core/*.index
```

不同工程之间不做目录隔离。只有当用户**主动** Close Project，那份索引才释放。

关键点：**"哪些工程在内存里"由用户显式决定，不是由 LRU 隐式决定**。用户 close 掉一个工程，知道自己下次打开要等；而 LRU 踢掉一个工程，用户不知道，切回去才发现要重来 —— 后者观感上就是"莫名变慢"。

### 2.3 JDT 是进程内插件，不是外挂服务

`JavaCore.create(project)` 是一次内存 map 查找。没有 LSP 握手、没有 `initialize`、没有 `import project` 阶段、没有 JVM 冷启动。

这是根本性差异：**把语言智能做成独立进程，就必然继承"进程生命周期"这件事**。Eclipse 把 JDT Core 编译进自己的 JVM，所以"工程可用"这个状态是进程内的一个对象，不是一次协议握手的结果。

### 2.4 Open/Close Project 是显式的资源控制

Eclipse 也怕内存爆，但它的做法是**把决定权交给用户**：默认全 open，用户主动 close 暂时不用的工程（不索引、不构建、不搜索）。这是 "8 个工程能跑得动" 的核心手段。

对照我们：`LANG_INSTANCE_MAX = 3` 是**系统替用户决定**，而且决定是隐式的、按最近使用排序的。这是设计取向差异，不只是数值差异。

---

## 3. NCForge 现状与代码地标

| 机制 | 我们的实现 | 地标 | 后果 |
|---|---|---|---|
| 实例上限 | `pub const LANG_INSTANCE_MAX: usize = 3` | `src/lang.rs:245` | 第 4 个工程要等第一个退出 |
| 实例表 | `Vec<LangInstance>`，顺序即 LRU（front 最久未用） | `src/lang.rs:310` | 切工程 = 调整 LRU 顺序 |
| 路径路由 | `instance_for_path` 取最长前缀匹配 | `src/lang.rs:366` | 一个实例只服务一个根 |
| 数据目录 | `data_dir_for(base, root, nc_home, ls_dir, shadow)`，key = 稳定哈希 | `src/commands/lang_cache_paths.rs:73` | **按 root 分目录**，切根 = 换 data dir |
| 缓存布局版本 | `const DATA_LAYOUT: u32 = 2` | `lang_cache_paths.rs:19` | 版本一变，全部索引作废重建 |
| 缓存保留份数 | `const DATA_KEEP: usize = 8` | `lang_cache_paths.rs:27` | 超过 8 份才淘汰 |
| 影子目录 | `shadow_dir_for(&base, root)` | `src/commands/lang_cmds.rs:570` | 同样按根分 |
| flat 形态 | `workspace_modules(root)` → `extra_modules` → 同一实例 | `src/commands/lang_cmds.rs:589-603` | **只覆盖本工程的模块** |
| 模块清单来源 | `module_dir_names(workspace_root)` | `src/shadow.rs:178`、`src/shadow.rs:211` | 取 `root` 的子目录名 |
| 模块落盘 | `spec.workspace_root.join(m)` 拼绝对路径后建链接 | `src/shadow.rs:340`、`src/shadow.rs:345` | **模块名是相对 `workspace_root` 的** |

### 3.1 一个容易误读的地方

`ShadowMode::Flat` 是**默认值**（`src/config.rs:24-28`，`#[default]` 在 `Flat` 上），注释也写着"一个工程挂全工作区的源根"（`src/shadow.rs:318-320`）。

**但这里的"工作区"是 NC 术语**，指 `newar` 这类 NC 产品目录，不是 Eclipse 的 workspace。`workspace_modules(root)` 取的是 `root.join(m)` 的子目录：

```rust
// src/shadow.rs:211
pub fn workspace_modules(workspace_root: &Path) -> Vec<String> {
    module_dir_names(workspace_root)
        .into_iter()
        .filter(|m| !compile::collect_sources(&workspace_root.join(m)).is_empty())
        .collect()
}
```

所以 flat 解决的是 **NC 模块级**（`newar/` 下 63 个模块共用一个实例），**没有**解决 **Eclipse 工程级**（`newar` / `pm` / `EyePortal` 各一个实例）。这是当前差距的准确定位。

---

## 4. 实测数据

环境：`C:\work\aier`（8 个含 `.project` 的工程），配置目录 `%APPDATA%\io.github.lzlkyb.ncforge\lang\`。

### 4.1 影子目录与数据目录是两套

[实测] `lang/shadow-roots/` 下每个占 **1 MB**，只有 `.settings` —— 这是链接容器，不是索引。

[实测] 真正的索引在 `lang/jdtls-ws/<工程名>-<hash16>/`：

| 目录 | 总体积 | 索引体积 | `.index` 文件数 | 最后修改 |
|---|---|---|---|---|
| `newar-ed3a3c9ce4babc62` | 494 MB | **478 MB** | 1395 | 11-27 22:48 |
| `uapbd-8f44ed221ed1f48a` | 307 MB | 305 MB | 895 | 11-16 16:15 |
| `pu-0cab9edf09d44b41` | 252 MB | 250 MB | 848 | 11-12 17:01 |
| `ic-1683b1393f58a936` | 235 MB | 233 MB | 839 | 11-17 12:54 |
| `arap-2fcd5cd6762419d8` | 211 MB | 210 MB | 772 | 11-16 09:08 |
| `EyePortal-3925b9fb2a2a44f8` | 120 MB | 120 MB | 282 | 11-27 22:46 |
| `pm-12d7b81607b60634` | 1 MB | **0** | **0** | 11-27 22:48 |

[实测] `pm` 目录里只有 `.ncforge-used` 和 `.ncforge-workspace` 两个标记文件，**没有 `.metadata`** ⇒ 那次 launch 从未真正跑起来。这是独立缺陷，与性能无关。

### 4.2 索引确实落盘了，但没兑现成"秒级"

[实测] `newar` 的 1394 个 `.index` 里，**1227 个写入时间晚于 11-27 21:40**（即本次会话），最早的是 11-21 18:04。

[实测] `.metadata/.log` 时间线：

```
21:46:39.736  >> initialize（Java Language Server 0.57.0.202006172108）
21:46:40.x    工程导入、插件安装、命令注册
21:50:50.503  >> workspace/didChangeConfiguration
21:50:58.563  >> build jobs finished
```

**从 `initialize` 到 `build jobs finished` = 4 分 19 秒。**

而 `build jobs finished` 之后索引还在后台写（最新文件 21:54）—— 说明实际可用的等待可能更长。

### 4.3 由此推翻的两个旧假设

**假设 A（已推翻）：「切回旧工程慢，是因为索引缓存被 LRU 挤掉了」。**

这条假设有代码注释为证 —— `DATA_KEEP` 的实验记录（`lang_cache_paths.rs:21-27`）：

> 原来是 4 份……4 份会在切回第一个工程时把它挤掉，等于每次切回去都从头索引。现在……8 份约 800 MB。

当初把 4 提到 8 就是针对这个假设。但 [实测] `newar` 的 478 MB 索引**一直在**（最早文件 11-21），`DATA_KEEP = 8` 也没淘汰它，**本次仍然重写了 1227 个 index、仍要 4 分 19 秒**。

⇒ **缓存保留份数不是瓶颈。继续调 `DATA_KEEP` 不会有效果，不要再往这个方向立项。**

**假设 B（已推翻）：「索引已持久化 ⇒ 二次进入同一工程是秒级」。**

[推断] 最可能的解释：`shadow::generate` 每次 launch 都会重建影子工程，`.classpath` / `.project` 的 mtime 或内容变化让 jdt.ls 判定工程有变更，从而触发全量重索引。**这条尚未验证**，是下一步首选验证项（见 §8-1）。

---

## 5. 差距定位

```
Eclipse 工作区 C:\work\aier
├─ newar        ← 一个 jdt.ls 实例（flat：63 个模块已合并）✅ 模块级已解决
├─ pm          ← 另一个实例
├─ EyePortal   ← 另一个实例
└─ ...         ← 超出 LANG_INSTANCE_MAX=3 就要排队
```

已解决：**同一工程内的模块切换**不冷启动（flat 模式 + `extra_modules`）。

未解决：**跨工程切换**仍是换 data 目录 + 重启 JVM。

根因链条（`[代码]`）：

1. `data_dir_for` 的哈希 key 含 `root`（`lang_cache_paths.rs:80-88`）⇒ 不同工程必然不同目录
2. `LANG_INSTANCE_MAX = 3`（`lang.rs:245`）⇒ 第 4 个工程必须踢掉一个
3. `extra_modules` 只能表达"`root` 下的模块名"（`shadow.rs:301-314` + `shadow.rs:340`）⇒ 兄弟工程的源根进不来

---

## 6. 合并实例方案（对齐 Eclipse）

> 🔴 **2026-11-28 更新：本节 §6.2 的"改造 `extra_modules` 收跨根源根"方案已被取代，且方案 A 已落地。**
> 行业对标（`docs/多工程语言服务-行业对标与轻量化方案-2026-11-28.md` §4.1）后确认：jdt.ls 从 2018 年就支持多 `workspaceFolders`，只需把 N 个影子目录作为 N 个 folder 发给**同一个**实例，**`shadow.rs` 一行都不用改**，且每个工程仍是独立 Eclipse project（classpath/输出目录各自独立，功能不阉割）。
> 本节保留作为"如果方案 A 实测不成立"的备选（方案 B），不要照 §6.2 直接开工。
>
> **落地结果（2026-11-28，实测记录见同文档 §6.5）**：方案 A 成立，但实现方式与当初设想不同——
> jdt.ls **0.57 会忽略 initialize 里的 `workspaceFolders` 数组**，只有 `workspace/didChangeWorkspaceFolders` 生效。
> 因此最终做成「先只服务当前工程，打开别的工程文件时再懒并入」，而不是「一次发全 8 个」。
> 4 个核心改动（`lsp.rs` / `lang.rs` / `lang_cmds.rs` / `lang_cache_paths.rs`）+ 1 个必要修正（`shadow.rs` 影子工程名按根唯一，
> 否则第二个工程 import 时因重名被静默拒绝）。`LANG_INSTANCE_MAX` 3 → 1。
> 实测：`C:\work\aier` 打开第二个工程后 **jdt.ls 进程数仍为 1**，内存 365 MB → 507 MB，`.projects` 里两个影子工程并存。

### 6.1 目标

一个 jdt.ls 实例服务整个 Eclipse 工作区（8 个工程），跨工程补全/跳转天然可用，彻底消除"切工程"这个动作。

### 6.2 改造点（比看起来大，不要低估）

`extra_modules: Option<&[String]>` 装的是**模块名**，`generate` 里才拼路径：

```rust
// shadow.rs:339-345
for m in &mods {
    let dir = spec.workspace_root.join(m);   // ← 模块名必须相对 workspace_root
    if !dir.is_dir() { continue; }
    changed |= ensure_link(&spec.shadow_dir.join(m), &dir, &mut displaced)?;
    linked.push(m.clone());
}
```

兄弟工程的源根不在 `workspace_root` 下面，所以**不能只加参数**，需要把"模块名"升级成"(链接名, 绝对路径)"：

| 位置 | 现状 | 需要变成 |
|---|---|---|
| `ShadowSpec.extra_modules` | `Option<&[String]>` | 能表达绝对根的形态，如 `&[(String, PathBuf)]` |
| `target_modules`（`shadow.rs:301`） | `Vec<String>` | 返回 `(链接名, 绝对路径)`，链接名要防重名（如 `pm@src`） |
| `generate` 的链接循环（`shadow.rs:339`） | 无条件 `workspace_root.join(m)` | 走传入的绝对路径 |
| `mod_files` / `src_dirs`（`shadow.rs:362-366`） | 按各模块真实目录算 UTF-8 相对路径 | 同一逻辑，但源路径来源要换 |
| `.classpath` 源根生成 | 由 `src_dirs` 派生 | 同上，需检查是否假设了单根 |
| `sweep_shadow` 的 keep 集合 | 模块名列表 | 链接名列表，语义一致但要核对 |

`ensure_link(链接位置, 源路径)` 本身支持任意绝对源路径（现在就是 `junction`），所以 IO 层不用改，改的是**调用方怎么算出这两个参数**。

### 6.3 代价（要先算清再动）

| 项 | 现状 | 合并后（估算，需实测） |
|---|---|---|
| 索引体积 | newar 单工程 478 MB | 8 个工程 ≈ **1.5~2 GB** |
| 单 JVM 内存 | 约 700 MB | **2~3 GB** |
| 换取 | 8 个 JVM 各 700 MB 底噪 | 省掉 7 份 JVM 开销 |
| 故障域 | 一个工程崩不影响其他 | **一个实例崩，全部工程失去语言智能** |
| 索引重建 | 按工程 | **一次全量，代价集中但更贵** |

Eclipse 一个工作区也就 1~2 GB，所以合并后的量级是可接受的 —— 但"重建一次要多久"必须先量（见 §8-3）。

---

## 7. 三条路对比

| 方案 | 做法 | 判断 |
|---|---|---|
| **合并实例（对齐 Eclipse）** | 一个 jdt.ls 实例服务整个工作区；新工程用 `workspace/didChangeWorkspaceFolders` 懒并入（**已落地 2026-11-28**，不是 `extra_modules` 方案） | **已实施**。彻底消除切换动作，跨工程跳转天然可用 |
| 提高上限 | `LANG_INSTANCE_MAX` 3 → 8 | **不可行**。8 × 700 MB ≈ 5.6 GB 常驻 |
| 做 Open/Close | 用户显式控制哪些工程索引 | 治标。补上了 Eclipse 的显式控制，但地基仍是"每工程一进程"，每次打开都要付重建成本 |

补充：`LANG_INSTANCE_MAX` 从 3 往上调一点（如 4~5）可以作为**过渡手段**，但它是拿内存换切换次数，不解决根本问题。

---

## 8. 待验证清单（动手前必须量）

按优先级排列，每条写明判据。**没有实测数据不要开始写 §6.2 的改造。**

1. **索引重写的真实原因**
   判据：让 `shadow::generate` 在一次 launch 中打印 `changed` 是否为 `true`；若为 `true`，再对照 `.classpath` / `.project` 的内容与 mtime 是否真的变了。
   若确认是影子重建导致 ⇒ 这可能是一个**独立于合并实例的优化**（只改一处即可让二次进入变快）。

2. **jdt.ls 版本**
   现状 `0.57.0.202006172108`（2020-06）。新版在工程导入/索引上有明确改进。
   判据：升版后用同一工程对比 `initialize → build jobs finished` 耗时。

3. **8 工程单实例的真实体积与耗时**
   判据：在临时副本上手工造一个含 8 个工程源根的 `.classpath`，用 jdt.ls 直接打开，量索引体积、JVM 峰值内存、全量索引耗时。

4. **`pm` 为什么没有 `.metadata`**
   判据：复现一次切到 `pm`，抓 `jdtls-stderr-<hash>.log` 与 launcher 返回值。这是**功能缺陷**，优先级可能高于性能优化。

5. **跨工程同名类冲突**
   判据：8 个工程合入一个实例后，检查是否出现 duplicate type 警告；NC 多工程常有同名 `VO`/`Utils`，需确认补全结果是否可区分。

---

## 9. 复核方式（可复制执行）

```bash
# 1) 索引体积与文件数
B="$APPDATA/io.github.lzlkyb.ncforge/lang/jdtls-ws"
for d in "$B"/*/; do
  echo "$(basename $d) total=$(du -sm "$d"|cut -f1)MB \
index=$(du -sm "$d/.metadata/.plugins/org.eclipse.jdt.core" 2>/dev/null|cut -f1)MB \
files=$(find "$d" -name '*.index' 2>/dev/null|wc -l)"
done

# 2) 本次会话重写了多少索引
find "$B" -name '*.index' -newermt "2026-11-27 21:40" | wc -l

# 3) 启动时间线
grep -a "MESSAGE" "$B/newar-ed3a3c9ce4babc62/.metadata/.log" | grep -aE "initialize|build jobs finished"

# 4) 哪些工程从未真正启动（缺 .metadata）
for d in "$B"/*/; do [ -d "$d.metadata" ] || echo "未启动: $(basename $d)"; done
```

PowerShell 版（`$env:APPDATA\io.github.lzlkyb.ncforge\lang\jdtls-ws`）：

```powershell
Get-ChildItem $ws -Directory | ForEach-Object {
  $idx = Join-Path $_.FullName '.metadata\.plugins\org.eclipse.jdt.core'
  '{0,-32} total={1,5:N0}MB idx={2,5:N0}MB files={3}' -f $_.Name,
    ((Get-ChildItem $_.FullName -Recurse -File -EA SilentlyContinue|Measure Length -Sum).Sum/1MB),
    (if(Test-Path $idx){(Get-ChildItem $idx -Recurse -File -EA SilentlyContinue|Measure Length -Sum).Sum/1MB}else{0}),
    (Get-ChildItem $_.FullName -Recurse -Filter *.index -EA SilentlyContinue).Count
}
```

---

## 10. 相关文档

- `docs/NCForge-智能代码-单索引常驻-规划-2026-11-21.md` §2.5 —— flat 形态的原始依据（"不按模块切工程"）
- `docs/jdtls-多实例-B8-2026-11-25.md` —— `LangRun` / LRU / `shadow-roots` 按根分的落地记录
- `docs/多工程-自有导入与全能力公民-方案-2026-11-24.md` —— 多工程 v2 显示集合口径
- `desktop/src-tauri/src/commands/lang_cache_paths.rs` —— `DATA_LAYOUT` / `DATA_KEEP` 与 LRU 淘汰
- `desktop/src-tauri/src/shadow.rs` —— 影子工程生成（§6.2 改造面全在这里）

---

## 变更记录

| 日期 | 内容 |
|---|---|
| 2026-11-28 | 初稿。基于本机 `C:\work\aier` 实测 + 代码核对；推翻"缓存被 LRU 挤掉导致切回慢"的旧假设 |
