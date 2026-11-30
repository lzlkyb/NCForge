//! 影子工程：给 jdt.ls 用的、不碰用户工作副本的 Eclipse 工程描述（M4c）。
//!
//! 为什么要影子：jdt.ls 只认项目根下的 `.project` / `.classpath`，而用户的 `.classpath` 是 SVN 版本控制的文件，
//! 用的还是 UAP Studio 私有 container（`nc.uap.mde.library.container/*`），jdt.ls 没有那个插件。
//! 所以在工作台自己的目录里生成一份：源码用 junction 链过来（跳转照样 8ms 命中），其余全是我们写的文件。
//!
//! 复核探针已验证的要点（见 `docs/NCForge-代码智能-M4-方案设计-20261028.md`）：
//! - `.classpath` 里必须有 **JRE 容器条目**，否则工程里没有 JDK 的类，`List` 之类跳不过去；
//! - lib 条目写 `sourcepath="..._src.jar"` 后，NC 标准类能看到真实源码（不写就是反汇编桩）；
//! - 只有 `.classpath` 没有 `.project` 会退化成 invisible project，classpath 全部忽略。
//!
//! **安全**：本模块对工作副本只读。影子目录里唯一会被删的东西是「链接」本身（`remove_dir` 只摘链接、
//! 不碰目标），且仅限确实是链接的条目——绝不对影子目录里的任何路径做 `remove_dir_all`，那会沿 junction 删到用户源码
//! （链接层在子模块 `links`，红线在那里守着）。
//!
//! 纯逻辑模块，不含 tauri 类型（原因见 workspace.rs 头注释）。

mod links;

/// 链接层经此再导出：外部调用路径（集成测试 `nc_forge::shadow::ensure_link`）不随拆分改变。
pub use links::ensure_link;
/// `sweep_shadow` 同样再导出：`shadow::generate` 之外的调用方（集成测试）也要用。
pub(crate) use links::sweep_shadow;
use links::write_if_changed;
/// 清理旧版共用影子目录只摘链接、不挪实体，见 [`links::strip_links`]。
pub(crate) use links::{strip_links, unlink_if_link};

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use crate::build_layout::{dedupe_paths, eq_path, ModuleLayout};
use crate::compile;
use crate::eclipse_cp::ProjectCp;
use crate::launch::project_class_dirs;
use crate::nc_index::ClassIndex;
use crate::workspace::{detect_encoding, TextEncoding};

/// 影子工程名的**前缀**。真正的工程名由 [`project_name_for`] 按工程根拼出来。
///
/// 前缀留着是因为它在两处被外部看见：`jdt://contents/...?=<工程名>=` 形式的类文件
/// URI，以及 java-debug 的 `attach` 参数 `projectName`。带上前缀一眼能认出「这是影子工程」。
pub const PROJECT_NAME: &str = "nc-forge-shadow";

/// 影子工程在 Eclipse 工作区里的**工程名**：按工程根唯一。
///
/// 🔴 必须唯一（v3 单实例多工程）：一个 Equinox 工作区里同时存在多个影子工程，
/// 而工程名是工作区级主键。共用同一个名字时 jdt.ls 会拒绝导入后一个——
/// 现象是「并入的工程完全没有补全/诊断」，且没有任何报错。
///
/// 规则分两种，**都能保证唯一，但只有一种会改名字**：
/// - 根目录名「无损」（全是 `[A-Za-z0-9_-]` 且不超过 40 字符）⇒ `nc-forge-shadow-<名字>`。
///   目录名本身唯一（同一个工作区里两个工程不能同名），所以这里不需要哈希——
///   也正因为如此，正常 ASCII 工程**不会因为这次改动而改名**（改名会让 jdt.ls
///   当成新工程重导，旧名还会在 `.metadata` 里留下同名副本 ⇒ 重复类型冲突）。
/// - 根目录名「有损」（出现非 ASCII、或超过 40 字符被截断）⇒ 追加整条路径的短哈希。
///   否则两个中文目录名会拼成同一个下划线串（`供应链` 与 `财务部` 都是 `___`），
///   超长名截断后同前缀也会撞——那正是本函数要消灭的静默失效。
pub fn project_name_for(root: &Path) -> String {
    let name = root
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mut lossy = name.chars().count() > 40;
    let clean: String = name
        .chars()
        .take(40)
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                lossy = true;
                '_'
            }
        })
        .collect();
    if clean.is_empty() {
        // 连末段名都没有（盘根、`.`、`..`）：仍然要能区分，直接上路径哈希
        return format!(
            "{PROJECT_NAME}-{:08x}",
            crate::build_layout::stable_hash(&[&root.to_string_lossy()]) as u32
        );
    }
    if lossy {
        // 有损名本来就已经脱离原名了，顺手统一小写：Windows 上同一个根可能以不同大小写
        // 传进来（配置改写、未经 canonicalize 的兜底路径），名字一变 jdt.ls 就当新工程。
        // 无损名**不**做这一步——那样会给 `EyePortal` 这类存量工程改名。
        format!(
            "{PROJECT_NAME}-{}-{:08x}",
            clean.to_ascii_lowercase(),
            crate::build_layout::stable_hash(&[&root.to_string_lossy()]) as u32
        )
    } else {
        format!("{PROJECT_NAME}-{clean}")
    }
}

/// jdt.ls 的编译产物目录（相对影子根）。显式指定在影子目录内，否则会默认落到别处；
/// 再配合 `java.autobuild.enabled=false`，双保险不把 class 写进用户的工作副本。
///
/// `pub` 是为了让集成测试（`tests/` 是外部 crate）能断言「每条源根的 output 都以它开头」
/// —— 那条断言护的是「不写用户工作区」这条红线，不该在测试里重抄一遍字面量。
pub const OUTPUT_DIR: &str = "shadow-bin";
const JRE_CONTAINER: &str =
    "org.eclipse.jdt.launching.JRE_CONTAINER/org.eclipse.jdt.internal.debug.ui.launcher.StandardVMType/JavaSE-1.8";
/// 源目录三件套（NC 模块的标准布局）。`bind_resolver` 的兜底 classpath 也按它
/// 枚举工作区源根——两处必须是同一组名字，否则兜底路径会漏源根。
pub(crate) const SRC_DIRS: [&str; 3] = ["src/public", "src/client", "src/private"];
/// 不算模块的一级目录：`out` 是 Eclipse 的默认输出（含外部源码产物），
/// `META-INF` 是注册文件目录，`nclogs` 是日志，`bin` 是外部工具的输出。
const NOT_MODULE: [&str; 4] = ["out", "META-INF", "nclogs", "bin"];

// ───────────────────────── 文件内容渲染（纯函数） ─────────────────────────

/// `.classpath` 的输入。
pub struct ClasspathInputs<'a> {
    /// 源码目录，相对影子根（如 `gl/src/private`）。
    pub src_dirs: &'a [String],
    /// 需要显式声明 output 的源根：`(src 相对路径, output 相对路径)`。
    ///
    /// 🔴 **output 必须落在影子目录内**（如 `shadow-bin/gl`）。源根是 junction，
    /// 若照抄 Eclipse 官方的 `output="gl/classes"`，产物会经链接写进**用户工作区** ——
    /// 违反「jdt.ls 不写用户文件」红线（`OUTPUT_DIR` 就是为此设的）。
    /// 不在此表里的源根沿用全局 `OUTPUT_DIR`。
    pub src_outputs: &'a [(String, String)],
    /// 已编译的类目录（其他模块的二开类只在这里）。
    pub class_dirs: &'a [PathBuf],
    /// jar 与它的源码 jar（`xxx_src.jar`，没有就是 None），顺序即 classpath 顺序。
    pub jars: &'a [(PathBuf, Option<PathBuf>)],
}

fn forward(p: &Path) -> String {
    p.to_string_lossy().replace(char::from(92), "/")
}

fn xml_attr(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// 生成 `.classpath`。源码 → JRE → 类目录 → jar，最后是显式的 output。
pub fn render_classpath(inp: &ClasspathInputs) -> String {
    let mut out = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<classpath>\n");
    for d in inp.src_dirs {
        // 显式 output 的源根：产物按模块隔离，且一定在影子内
        match inp.src_outputs.iter().find(|(p, _)| p == d) {
            Some((_, o)) => out.push_str(&format!(
                "\t<classpathentry kind=\"src\" output=\"{}\" path=\"{}\"/>\n",
                xml_attr(o),
                xml_attr(d)
            )),
            None => out.push_str(&format!(
                "\t<classpathentry kind=\"src\" path=\"{}\"/>\n",
                xml_attr(d)
            )),
        }
    }
    out.push_str(&format!(
        "\t<classpathentry kind=\"con\" path=\"{JRE_CONTAINER}\"/>\n"
    ));
    for d in inp.class_dirs {
        out.push_str(&format!(
            "\t<classpathentry kind=\"lib\" path=\"{}\"/>\n",
            xml_attr(&forward(d))
        ));
    }
    for (jar, src) in inp.jars {
        match src {
            Some(s) => out.push_str(&format!(
                "\t<classpathentry kind=\"lib\" path=\"{}\" sourcepath=\"{}\"/>\n",
                xml_attr(&forward(jar)),
                xml_attr(&forward(s))
            )),
            None => out.push_str(&format!(
                "\t<classpathentry kind=\"lib\" path=\"{}\"/>\n",
                xml_attr(&forward(jar))
            )),
        }
    }
    out.push_str(&format!(
        "\t<classpathentry kind=\"output\" path=\"{OUTPUT_DIR}\"/>\n</classpath>\n"
    ));
    out
}

/// 生成 `.project`：只保留 java nature，去掉 `nc.uap.mde.*` 的 builder/nature（jdt.ls 没有那个插件）。
pub fn render_project(name: &str) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<projectDescription>\n\t<name>{name}</name>\n\t<comment></comment>\n\t<projects></projects>\n\t<buildSpec>\n\t\t<buildCommand><name>org.eclipse.jdt.core.javabuilder</name><arguments></arguments></buildCommand>\n\t</buildSpec>\n\t<natures><nature>org.eclipse.jdt.core.javanature</nature></natures>\n</projectDescription>\n"
    )
}

/// 生成 `.settings/org.eclipse.core.resources.prefs`：工程默认 GBK，探测为 UTF-8 的文件逐个登记。
///
/// 不照抄用户的 Eclipse 偏好：newar 有 53 个 UTF-8 文件没在那里登记（M0 实测），
/// 照抄会让 jdt.ls 按 GBK 读它们。键 `encoding/<project>` 里的 `<project>` 是字面值。
pub fn render_prefs(utf8_files: &[String]) -> String {
    let mut sorted: Vec<&String> = utf8_files.iter().collect();
    sorted.sort();
    let mut out = String::from("eclipse.preferences.version=1\n");
    for f in sorted {
        out.push_str(&format!("encoding//{f}=UTF-8\n"));
    }
    out.push_str("encoding/<project>=GBK\n");
    out
}

// ───────────────────────── 生成 ─────────────────────────

pub struct ShadowSpec<'a> {
    /// 工程根（如 `C:\work\aier\newar`），其下每个子目录是一个模块。
    pub workspace_root: &'a Path,
    pub module: &'a str,
    pub nc_home: &'a Path,
    /// 影子工程根（工作台自己的数据目录下，不在工作副本里）。
    pub shadow_dir: &'a Path,
    pub index: &'a ClassIndex,
    /// 该模块上次编译用到的 jar（按报错补出来的），并入后补全更完整。
    pub extra_jars: &'a [u32],
    /// 工程关联覆盖表：影子工程的 `.classpath` 必须与编译/启动用同一份，否则
    /// 编辑器里能解析、真编译却找不到（或反过来）。
    pub overrides: &'a [crate::eclipse_cp::LinkedOverride],
    /// `None` = 只链 `module`（现状，也是回滚路径）；`Some(清单)` = flat，
    /// 把清单里全部模块的源根塞进同一个工程，`module` 自动补进清单。
    ///
    /// 清单由 [`workspace_modules`] 给出（全工作区、真有 `.java` 的模块）。
    pub extra_modules: Option<&'a [String]>,
}

/// 模块目录名（按字典序，结果稳定）——只看目录形态，**不扫源码**。
///
/// 判据到「有 `SRC_DIRS` 之一」为止：这是 `workspace_modules` 的廉价前置，
/// 空壳模块（有 src 目录但还没有 .java）也列出来。
pub fn module_dir_names(workspace_root: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(workspace_root) else {
        return Vec::new();
    };
    let mut out: Vec<String> = Vec::new();
    for e in entries.flatten() {
        let p = e.path();
        if !p.is_dir() {
            continue;
        }
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || NOT_MODULE.contains(&name.as_str()) {
            continue;
        }
        if !SRC_DIRS.iter().any(|d| p.join(d).is_dir()) {
            continue;
        }
        out.push(name);
    }
    out.sort();
    out
}

/// 工作区里「真有 `.java`」的模块名（按字典序，结果稳定）。
///
/// 🔴 判据是**有源文件**，不是「有 `src/public` 之类的目录」：S0 实测本机 59 个目录含
/// `SRC_DIRS`，其中 6 个是空壳。按目录判会给 jdt.ls 塞 6 个空源根，它会报 classpath 警告，
/// 也白白拉长 import。
///
/// 不取 `eclipse_cp::graph()`：那是**工程级依赖闭包**，本机 `newar` 的闭包只有它自己
/// （模块不是独立 project），而用户要跳的恰恰是闭包外的模块。
///
/// 成本：一次全量 `collect_sources`（本机 7517 文件约 1~2s）。调用方应缓存，别在每帧调。
pub fn workspace_modules(workspace_root: &Path) -> Vec<String> {
    module_dir_names(workspace_root)
        .into_iter()
        .filter(|m| !compile::collect_sources(&workspace_root.join(m)).is_empty())
        .collect()
}

#[derive(Debug)]
pub struct ShadowProject {
    pub root: PathBuf,
    /// Eclipse 工程名（`nc-forge-shadow-<根名>`，见 [`project_name_for`]）。
    /// 调试 attach 的 `projectName` 与 `jdt://` 类文件 URI 都要用它。
    pub name: String,
    /// 本次是否有文件或链接发生变化。没变就不用让 jdt.ls 重新导入。
    pub changed: bool,
    /// 被改名挪开的非链接实体（原路径 → 新路径）。正常应为空，非空说明影子目录
    /// 被外部工具（备份/复制/还原）展开过，调用方该记一条日志。
    pub displaced: Vec<(PathBuf, PathBuf)>,
    /// 本次链进影子的模块（single 只有一个；flat 是全工作区）。调用方用它判断
    /// 「上次是 single、这次是 flat」这种形态切换，从而强制重新导入。
    pub modules: Vec<String>,
    pub source_files: usize,
    pub jar_count: usize,
    pub utf8_files: usize,
}

/// `lib` / `framework` / `middleware` 下的 jar（约 99 个，共 42MB）全放进 classpath：便宜，而且几乎每个文件都会用到。
fn common_jars(index: &ClassIndex, nc_home: &Path) -> Vec<u32> {
    let roots: Vec<PathBuf> = ["lib", "framework", "middleware"]
        .iter()
        .map(|d| nc_home.join(d))
        .collect();
    index
        .jars
        .iter()
        .enumerate()
        .filter(|(_, p)| roots.iter().any(|r| p.starts_with(r)))
        .map(|(i, _)| i as u32)
        .collect()
}

/// `xxx.jar` 同目录下的 `xxx_src.jar`。
pub(crate) fn src_jar_of(jar: &Path) -> Option<PathBuf> {
    let stem = jar.file_stem()?.to_string_lossy();
    let candidate = jar.with_file_name(format!("{stem}_src.jar"));
    candidate.is_file().then_some(candidate)
}

/// 当前模块自己的产物目录：这些是它源码的旧产物，进影子工程只会让跳转偏到旧 class。
///
/// 不能只认 `<模块>/classes`：newar 的 `.classpath` 写在**工程根**，`baseapp` 的产物是
/// `out/baseapp`；漏掉它时同一个类会以「源码 + 已编译」两份出现在符号搜索里。
///
/// 只排除该模块**明确声明**的 output，以及模块级 `.classpath` 的全部产物；工程根的
/// 默认输出（`out/bin`）保留——别的源码根（如 `ia/src`）也往那里编译，剪掉就没有
/// 它们的类了。重复条目交给上层按全限定名去重。
#[cfg(test)]
fn own_output_dirs(workspace_root: &Path, module: &str) -> Vec<PathBuf> {
    own_output_dirs_with(
        ProjectCp::load(workspace_root).as_ref(),
        workspace_root,
        module,
    )
}

/// 同上，但工程根 `.classpath` 由调用方给（flat 要给 63 个模块算，只解析一次）。
fn own_output_dirs_with(
    root_cp: Option<&ProjectCp>,
    workspace_root: &Path,
    module: &str,
) -> Vec<PathBuf> {
    let mut dirs = ModuleLayout::resolve(workspace_root, module).outputs;
    dirs.push(workspace_root.join(module).join("classes"));
    if let Some(cp) = root_cp {
        for src in &cp.srcs {
            let rel = src.path.to_string_lossy().replace('\\', "/");
            let rel = rel.trim_matches('/');
            let b = rel.as_bytes();
            let m = module.as_bytes();
            let under_module = b.len() >= m.len()
                && b[..m.len()].eq_ignore_ascii_case(m)
                && (b.len() == m.len() || b[m.len()] == b'/');
            if under_module {
                if let Some(o) = &src.output {
                    dirs.push(workspace_root.join(o));
                }
            }
        }
    }
    dedupe_paths(dirs)
}

/// 本次要链进影子的模块清单（字典序去重，`spec.module` 一定在里面）。
fn target_modules(spec: &ShadowSpec) -> Vec<String> {
    match spec.extra_modules {
        None => vec![spec.module.to_string()],
        Some(extra) => {
            let mut v: Vec<String> = extra.to_vec();
            if !v.iter().any(|m| m == spec.module) {
                v.push(spec.module.to_string());
            }
            v.sort();
            v.dedup();
            v
        }
    }
}

/// 为 `spec.module` 生成（或更新）影子工程。幂等：内容没变就什么都不写，`changed` 为 false。
///
/// `extra_modules` 为 `Some` 时是 **flat** 形态：一个工程里挂全工作区的源根。
/// 这是 NC 官方 `newar` 的形态（1 project + 223 src 根 + 63 模块），也是「不按模块切工程」
/// 的前提 —— 见 `docs/NCForge-智能代码-单索引常驻-规划-2026-11-21.md` §2.5。
pub fn generate(spec: &ShadowSpec) -> Result<ShadowProject, String> {
    let module_dir = spec.workspace_root.join(spec.module);
    if !module_dir.is_dir() {
        return Err(format!("模块目录不存在: {}", module_dir.display()));
    }
    // 校验当前模块：文案与原行为一致（single 模式就是全部；flat 模式下它是「当前页」）。
    let module_files = compile::collect_sources(&module_dir);
    if module_files.is_empty() {
        return Err(format!("模块 {} 下没有 .java 源文件", spec.module));
    }
    std::fs::create_dir_all(spec.shadow_dir.join(".settings"))
        .map_err(|e| format!("无法创建影子目录: {e}"))?;

    // 1. 源码链接：flat 链全部模块，single 只链当前模块。切清单时由 sweep 摘掉多余的链接。
    let mods = target_modules(spec);
    let mut displaced: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut changed = false;
    let mut linked: Vec<String> = Vec::new();
    for m in &mods {
        let dir = spec.workspace_root.join(m);
        if !dir.is_dir() {
            // 清单里混进了已删掉的模块（缓存/清单过期）：跳过，别让整个语言服务起不来
            continue;
        }
        changed |= ensure_link(&spec.shadow_dir.join(m), &dir, &mut displaced)?;
        linked.push(m.clone());
    }
    if linked.is_empty() {
        return Err(format!(
            "工作区里没有可用的模块: {}",
            spec.workspace_root.display()
        ));
    }
    // keep = 本次链接。v2 B8 起影子目录按归属根分（`lang_cmds::shadow_dir_for`），
    // 每个目录只归一个实例，sweep 只认本次链接就够——跨工程共用的 keep_extra 已退役。
    let mut keep = linked.clone();
    keep.sort();
    keep.dedup();
    changed |= sweep_shadow(spec.shadow_dir, &keep, &mut displaced)?;

    // 2. 源根与源文件：按「真有 src 目录」筛（`workspace_modules` 已保证有 .java）
    let mut src_dirs: Vec<String> = Vec::new();
    // (模块名, 模块真实目录, 源文件) —— 后面算 UTF-8 相对路径要按各自模块算
    let mut mod_files: Vec<(String, PathBuf, Vec<PathBuf>)> = Vec::new();
    for m in &linked {
        let dir = spec.workspace_root.join(m);
        for d in SRC_DIRS {
            if dir.join(d).is_dir() {
                src_dirs.push(format!("{m}/{d}"));
            }
        }
        // 当前模块刚扫过，复用；其余模块现扫
        let fs = if m == spec.module {
            module_files.clone()
        } else {
            compile::collect_sources(&dir)
        };
        mod_files.push((m.clone(), dir, fs));
    }
    let files: Vec<PathBuf> = mod_files
        .iter()
        .flat_map(|(_, _, fs)| fs.iter().cloned())
        .collect();

    // 3. 🔴 每条源根显式声明 output，且一定落在影子目录内（`shadow-bin/<模块>`）。
    //    源根是 junction：照抄 NC 官方的 `output="gl/classes"` 会经链接把 class 写进
    //    **用户工作区**，违反「jdt.ls 只读工作副本」红线。按模块分目录则避免同名类互相覆盖。
    let src_outputs: Vec<(String, String)> = src_dirs
        .iter()
        .map(|d| {
            let m = d.split('/').next().unwrap_or_default();
            (d.clone(), format!("{OUTPUT_DIR}/{m}"))
        })
        .collect();

    // 4. 类目录：规则与编译/启动服务共用。本次所有「有源码」模块自己的产物都要排除——
    //    那是它们自己源码的旧产物，与源码重复，留着只会让跳转偏到旧 class。
    let root_cp = ProjectCp::load(spec.workspace_root);
    let own = dedupe_paths(
        linked
            .iter()
            .flat_map(|m| own_output_dirs_with(root_cp.as_ref(), spec.workspace_root, m))
            .collect(),
    );
    let class_dirs: Vec<PathBuf> =
        project_class_dirs(spec.workspace_root, spec.nc_home, spec.overrides)
            .into_iter()
            .filter(|d| !own.iter().any(|o| eq_path(d, o)))
            .collect();

    // 5. jar：按源码全集的 import / 同包 / 父类型链精选 + 公共库 + 上次编译的 jar 集。
    //    🔴 flat 必须**一次**调用（并集 = 全部 import 的全集）。S0 实测：7517 文件一次 94.9s，
    //    逐模块循环 258s —— `select_jars` 的共同祖先遍历每模块重付一遍，再取并集只多不少。
    let mut jar_ids: BTreeSet<u32> = compile::select_jars(spec.index, &files);
    jar_ids.extend(common_jars(spec.index, spec.nc_home));
    jar_ids.extend(spec.extra_jars.iter().copied());
    let attachments = crate::classpath_sources::attachments(spec.workspace_root);
    let jars: Vec<(PathBuf, Option<PathBuf>)> = jar_ids
        .iter()
        .filter_map(|&i| spec.index.jars.get(i as usize))
        .map(|j| {
            (
                j.clone(),
                crate::classpath_sources::source_for(&attachments, j).or_else(|| src_jar_of(j)),
            )
        })
        .collect();

    // 6. 编码：按内容探测 UTF-8 的文件逐个登记（相对路径要按各自模块算）
    let mut utf8_files = Vec::new();
    for (m, dir, fs) in &mod_files {
        for f in fs {
            let Ok(bytes) = std::fs::read(f) else {
                continue;
            };
            if detect_encoding(&bytes) == TextEncoding::Utf8 && !bytes.is_ascii() {
                if let Ok(rel) = f.strip_prefix(dir) {
                    utf8_files.push(format!("{m}/{}", forward(rel)));
                }
            }
        }
    }

    let root = spec.shadow_dir;
    let classpath = render_classpath(&ClasspathInputs {
        src_dirs: &src_dirs,
        src_outputs: &src_outputs,
        class_dirs: &class_dirs,
        jars: &jars,
    });
    let classpath = crate::classpath_sources::apply_shadow_javadoc(&classpath, &attachments);
    // 工程名按**工程根**唯一：一个 Equinox 工作区里可能同时有多个影子工程（v3 单实例多工程）
    let project_name = project_name_for(spec.workspace_root);
    changed |= write_if_changed(&root.join(".project"), &render_project(&project_name))?;
    changed |= write_if_changed(&root.join(".classpath"), &classpath)?;
    changed |= write_if_changed(
        &root
            .join(".settings")
            .join("org.eclipse.core.resources.prefs"),
        &render_prefs(&utf8_files),
    )?;

    Ok(ShadowProject {
        root: root.to_path_buf(),
        name: project_name,
        changed,
        displaced,
        modules: linked,
        source_files: files.len(),
        jar_count: jars.len(),
        utf8_files: utf8_files.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    // 链接层拆到子模块后，测试直接戳它的内部件（`ensure_link` 走 `pub use` 再导出）
    use super::links::{is_link, remove_link, ORPHAN_MARK};

    /// `sweep_shadow` 的 keep 清单：`keep(&["gl", "ic"])` 比一串 `to_string()` 好读。
    fn keep(names: &[&str]) -> Vec<String> {
        names.iter().map(|s| (*s).to_string()).collect()
    }

    fn temp(tag: &str) -> PathBuf {
        // 🔴 根必须落在工程内 target/test-tmp，不能用系统 %TEMP%：
        // 后者的路径段叫 Temp，会被 jdt.ls 的 IMPORT_EXCLUSIONS（**/temp/**，
        // Windows 上大小写不敏感）整条排除 ⇒ 工作区从不导入 ⇒ 影子工程退化成
        // 默认 classpath 的 invisible project ⇒ BaseDAO 解析不出来，
        // `BaseDAO 应跳到 jdt:// ，实际 []`（2026-11-18 记录，java_debug_live.rs
        // 坏掉同根因）。rust-gate 本来就 TMP 钉到 target/test-tmp，这里写死保证
        // 直跑 cargo test 与过门禁走同一条路；段名 test-tmp ≠ temp，不中排除。
        let d = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("test-tmp")
            .join(format!("nc-forge-shadow-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn classpath_has_jre_src_sourcepath_and_explicit_output() {
        let src_dirs = vec!["gl/src/private".to_string(), "gl/src/client".to_string()];
        let class_dirs = vec![PathBuf::from("C:/work/aier/newar/out/uapbd")];
        let jars = vec![
            (
                PathBuf::from("D:/ncc/a&b.jar"),
                Some(PathBuf::from("D:/ncc/a&b_src.jar")),
            ),
            (PathBuf::from("D:/ncc/plain.jar"), None),
        ];
        let xml = render_classpath(&ClasspathInputs {
            src_dirs: &src_dirs,
            src_outputs: &[],
            class_dirs: &class_dirs,
            jars: &jars,
        });
        assert!(xml.contains(r#"kind="src" path="gl/src/private""#));
        // 复核探针：没有 JRE 容器，JDK 的类跳不过去
        assert!(xml.contains(
            "JRE_CONTAINER/org.eclipse.jdt.internal.debug.ui.launcher.StandardVMType/JavaSE-1.8"
        ));
        assert!(xml.contains(r#"kind="lib" path="C:/work/aier/newar/out/uapbd"/>"#));
        // sourcepath 让 NC 标准类能看到源码；XML 特殊字符必须转义
        assert!(xml.contains(r#"path="D:/ncc/a&amp;b.jar" sourcepath="D:/ncc/a&amp;b_src.jar""#));
        assert!(xml.contains(r#"path="D:/ncc/plain.jar"/>"#));
        // output 在影子目录内，且是最后一条
        assert!(xml.trim_end().ends_with(&format!(
            "<classpathentry kind=\"output\" path=\"{OUTPUT_DIR}\"/>\n</classpath>"
        )));
        // 源码在 JRE 之前，jar 在类目录之后
        let pos = |s: &str| xml.find(s).unwrap();
        assert!(pos("gl/src/private") < pos("JRE_CONTAINER"));
        assert!(pos("out/uapbd") < pos("plain.jar"));
    }

    #[test]
    fn own_outputs_cover_explicit_root_outputs_and_module_classpath() {
        let root = temp("own");
        let m = root.join("baseapp");
        std::fs::create_dir_all(m.join("src/public")).unwrap();
        std::fs::write(
            root.join(".classpath"),
            r#"<classpath>
              <classpathentry kind="src" path="baseapp/src/public" output="out/baseapp"/>
              <classpathentry kind="src" path="baseapp/src/client"/>
              <classpathentry kind="src" path="ia/src"/>
              <classpathentry kind="output" path="out/bin"/>
            </classpath>"#,
        )
        .unwrap();
        let own = own_output_dirs(&root, "baseapp");
        assert!(
            own.iter().any(|p| eq_path(p, &root.join("out/baseapp"))),
            "工程根 .classpath 给当前模块声明的专属产物要排除"
        );
        assert!(
            !own.iter().any(|p| eq_path(p, &root.join("out/bin"))),
            "共享默认输出是别的源码根的产物，不能剪"
        );
        assert!(
            own.iter().any(|p| eq_path(p, &m.join("classes"))),
            "旧约定的 <模块>/classes 仍要排除"
        );

        // 模块自带 .classpath 时，它的全部产物同样属于自己
        let gl = root.join("gl");
        std::fs::create_dir_all(gl.join("src")).unwrap();
        std::fs::write(
            gl.join(".classpath"),
            r#"<classpath>
              <classpathentry kind="src" path="src" output="out/gl"/>
              <classpathentry kind="output" path="bin"/>
            </classpath>"#,
        )
        .unwrap();
        let own = own_output_dirs(&root, "gl");
        assert!(own.iter().any(|p| eq_path(p, &gl.join("out/gl"))));
        assert!(
            !own.iter().any(|p| eq_path(p, &gl.join("bin"))),
            "没写 output 的 src 才用默认输出"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn project_keeps_only_java_nature() {
        let p = render_project(&project_name_for(Path::new("C:/ws/newar")));
        assert!(p.contains("org.eclipse.jdt.core.javanature"));
        assert!(!p.contains("nc.uap.mde"));
        assert!(p.contains(PROJECT_NAME));
        // 工程名按根唯一：同一个工作区里两个影子工程不能同名，否则 jdt.ls 拒导后一个
        assert!(p.contains("nc-forge-shadow-newar"));
        assert_ne!(
            project_name_for(Path::new("C:/ws/newar")),
            project_name_for(Path::new("C:/ws/pm"))
        );
    }

    /// 🔴 无损名**不许**带哈希：带哈希等于给所有存量工程改名，jdt.ls 会当新工程重导，
    /// 旧名还会在 `.metadata` 里留下同名副本（重复类型冲突）。
    #[test]
    fn project_name_keeps_plain_form_for_ascii_roots() {
        assert_eq!(
            project_name_for(Path::new("C:/ws/newar")),
            "nc-forge-shadow-newar"
        );
        // 正斜杠：`C:\aier\pm` 在 Unix 上整串只是一个分量，file_name() 拿不到 `pm`，
        // 会走进有损名分支（mac 门禁实测）。
        assert_eq!(
            project_name_for(Path::new("D:/aier/pm")),
            "nc-forge-shadow-pm"
        );
        // 大小写/尾斜杠不影响（路径哈希只用于有损名，这里顺带钉住无损名的稳定性）
        assert_eq!(
            project_name_for(Path::new("C:/ws/NewAr")),
            "nc-forge-shadow-NewAr"
        );
    }

    /// 有损名必须带哈希，否则会撞名 —— 而撞名是**静默**失效（jdt.ls 不报错、
    /// 后一个工程就是不索引），
    /// 两个中文目录名清洗后都是纯下划线，正是最容易踩的形态。
    #[test]
    fn project_name_disambiguates_lossy_names() {
        let a = project_name_for(Path::new("C:/ws/供应链管理"));
        let b = project_name_for(Path::new(r"C:\ws\财务管理"));
        assert_ne!(a, b, "中文目录名不能只靠下划线区分");

        // `a.b` 与 `a_b` 同形；超长名截断后同前缀
        assert_ne!(
            project_name_for(Path::new("C:/ws/a.b")),
            project_name_for(Path::new("C:/ws/a_b"))
        );
        let long_a = format!("C:/ws/{}x", "p".repeat(60));
        let long_b = format!("C:/ws/{}y", "p".repeat(60));
        assert_ne!(
            project_name_for(Path::new(&long_a)),
            project_name_for(Path::new(&long_b))
        );

        // 同一个根多次调用必须同名（工程名落进 `.project`，每次生成换了名字就白导）
        assert_eq!(a, project_name_for(Path::new("C:/ws/供应链管理")));
        // 大小写不同的同一个根也要同名（Windows 口径）
        assert_eq!(
            project_name_for(Path::new("C:/ws/a.b")),
            project_name_for(Path::new("C:/WS/A.B"))
        );
    }

    #[test]
    fn prefs_default_gbk_and_register_utf8_files() {
        let prefs = render_prefs(&[
            "gl/src/public/B.java".to_string(),
            "gl/src/client/A.java".to_string(),
        ]);
        assert!(prefs.starts_with("eclipse.preferences.version=1\n"));
        // 键里的 <project> 是字面值
        assert!(prefs.contains("\nencoding/<project>=GBK\n"));
        assert!(prefs.contains("\nencoding//gl/src/client/A.java=UTF-8\n"));
        assert!(
            prefs.find("A.java").unwrap() < prefs.find("B.java").unwrap(),
            "按路径排序，输出稳定"
        );
    }

    #[test]
    fn link_is_created_reused_replaced_and_never_deletes_target() {
        let base = temp("link");
        let (t1, t2) = (base.join("t1"), base.join("t2"));
        std::fs::create_dir_all(&t1).unwrap();
        std::fs::create_dir_all(&t2).unwrap();
        std::fs::write(t1.join("f.txt"), "甲").unwrap();
        let link = base.join("shadow").join("m");
        std::fs::create_dir_all(link.parent().unwrap()).unwrap();

        let mut none = Vec::new();
        assert!(ensure_link(&link, &t1, &mut none).unwrap(), "首次创建");
        assert_eq!(
            std::fs::read_to_string(link.join("f.txt")).unwrap(),
            "甲",
            "通过链接能读到目标文件"
        );
        assert!(
            !ensure_link(&link, &t1, &mut none).unwrap(),
            "指向未变就不动"
        );
        assert!(
            ensure_link(&link, &t2, &mut none).unwrap(),
            "指向变了要重建"
        );
        assert!(t1.join("f.txt").is_file(), "摘链接绝不能删到目标里的文件");
        assert!(none.is_empty(), "正常路径不该有挪开的副本");

        // 切模块：旧链接摘掉，文件与点开头的元数据不碰
        let shadow = base.join("shadow");
        std::fs::create_dir_all(shadow.join(".settings")).unwrap();
        std::fs::write(shadow.join("real-file.txt"), "x").unwrap();
        let mut displaced = Vec::new();
        assert!(sweep_shadow(&shadow, &keep(&["other"]), &mut displaced).unwrap());
        assert!(std::fs::symlink_metadata(&link).is_err(), "旧链接应被摘掉");
        assert!(shadow.join("real-file.txt").is_file());
        assert!(shadow.join(".settings").is_dir());
        assert!(displaced.is_empty(), "文件与 .settings 不该被挪走");
        assert!(t2.is_dir() && t1.join("f.txt").is_file());
        let _ = std::fs::remove_dir_all(&base);
    }

    /// 备份/复制工具会把 junction **展开**成真目录再还原（2026-11-05 现场：影子里的
    /// `aert` 变成 68 文件全等的真副本）。以前这里直接报错，语言服务再也起不来，
    /// 用户唯一的出路是手工删目录。现在改名挪开后照常建链接。
    #[test]
    fn 被展开的真目录会改名挪开而不是拒绝重启() {
        let base = temp("orphan");
        let shadow = base.join("shadow");
        let link = shadow.join("m");
        // 假扮「被展开的副本」：真目录 + 里面有源码
        std::fs::create_dir_all(link.join("src")).unwrap();
        std::fs::write(link.join("src/A.java"), "class A {}").unwrap();
        let target = base.join("real");
        std::fs::create_dir_all(target.join("src")).unwrap();
        std::fs::write(target.join("src/A.java"), "class A {}").unwrap();

        let mut displaced = Vec::new();
        assert!(
            ensure_link(&link, &target, &mut displaced).unwrap(),
            "该建链接而不是报错"
        );
        assert!(is_link(&link), "挡路的真目录应被换成链接");
        assert_eq!(displaced.len(), 1, "挪开的路径要报给调用方");
        let (from, to) = &displaced[0];
        assert_eq!(from, &link);
        assert!(
            to.to_string_lossy().contains(ORPHAN_MARK),
            "新名字应带 {} 后缀：{}",
            ORPHAN_MARK,
            to.display()
        );
        assert!(
            to.join("src/A.java").is_file(),
            "挪开的副本内容必须还在（不删）"
        );

        // 再跑一次：链接已在，什么都不该动；已挪开的副本也不能被反复改名
        let mut again = Vec::new();
        assert!(!ensure_link(&link, &target, &mut again).unwrap());
        assert!(!sweep_shadow(&shadow, &keep(&["m"]), &mut again).unwrap());
        assert!(again.is_empty(), "orphan 目录不该每轮都被再挪一次");
        let _ = remove_link(&link);
        let _ = std::fs::remove_dir_all(&base);
    }

    /// 用户工作区的完整快照：`(相对路径, 字节数, mtime 纳秒)`。
    fn snapshot(root: &Path) -> Vec<(String, u64, u128)> {
        fn go(dir: &Path, root: &Path, out: &mut Vec<(String, u64, u128)>) {
            for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
                let p = e.path();
                let md = std::fs::symlink_metadata(&p).unwrap();
                let mtime = md
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_nanos())
                    .unwrap_or(0);
                out.push((
                    p.strip_prefix(root).unwrap().to_string_lossy().into_owned(),
                    md.len(),
                    mtime,
                ));
                if md.is_dir() {
                    go(&p, root, out);
                }
            }
        }
        let mut out = Vec::new();
        go(root, root, &mut out);
        out.sort();
        out
    }

    /// flat：一个工程里挂多个模块的源根，且**每条源根都声明落在影子内的 output**。
    ///
    /// 🔴 这条钉的是「jdt.ls 不写用户工作副本」红线：源根是 junction，一旦照抄 NC 官方的
    /// `output="gl/classes"`，class 就会**经链接落进用户的工作区**（`OUTPUT_DIR` 正是为此设的）。
    /// 所以除了断言 `.classpath` 的内容，还必须断言 generate 前后工作区的
    /// **文件数、字节数、mtime 全等**。
    #[test]
    fn flat_shadow_多模块源根与影子内产物目录() {
        let base = temp("flat");
        let ws = base.join("ws");
        for (m, cls) in [("m1", "A"), ("m2", "B")] {
            let d = ws.join(m).join("src/private/p");
            std::fs::create_dir_all(&d).unwrap();
            std::fs::write(
                d.join(format!("{cls}.java")),
                format!("package p;\npublic class {cls} {{}}\n"),
            )
            .unwrap();
        }
        // 空壳模块（有 src 目录但没有 .java）与「不算模块」的一级目录，都不许进清单
        std::fs::create_dir_all(ws.join("m3/src/public/p")).unwrap();
        std::fs::create_dir_all(ws.join("out/p")).unwrap();
        std::fs::create_dir_all(ws.join("nclogs")).unwrap();

        let mods = workspace_modules(&ws);
        assert_eq!(
            mods,
            vec!["m1".to_string(), "m2".to_string()],
            "只认真有 .java 的模块"
        );

        let nc_home = base.join("nc");
        std::fs::create_dir_all(&nc_home).unwrap();
        let before = snapshot(&ws);
        let index = ClassIndex::build(vec![]);
        let shadow = base.join("shadow");
        let mut extra = mods.clone();
        let p = generate(&ShadowSpec {
            workspace_root: &ws,
            module: "m1",
            nc_home: &nc_home,
            shadow_dir: &shadow,
            index: &index,
            extra_jars: &[],
            overrides: &[],
            extra_modules: Some(&extra),
        })
        .unwrap();
        assert_eq!(p.modules, mods);
        assert_eq!(p.source_files, 2, "flat 的 source_files 是全部模块之和");

        let cp = std::fs::read_to_string(shadow.join(".classpath")).unwrap();
        for m in &mods {
            assert!(
                cp.contains(&format!("path=\"{m}/src/private\"")),
                "{m} 的源根应在 classpath 里：\n{cp}"
            );
            assert!(
                cp.contains(&format!("output=\"{OUTPUT_DIR}/{m}\"")),
                "{m} 的产物必须在影子内：\n{cp}"
            );
        }
        // 🔴 红线：不许经 junction 写用户工作区
        assert_eq!(snapshot(&ws), before, "generate 改动了用户工作区");
        assert!(
            !ws.join("shadow-bin").exists(),
            "产物目录落进用户工作区了：{}",
            ws.join("shadow-bin").display()
        );

        // 回切 single：m2 的链接要摘掉，但目标目录原样
        let single = generate(&ShadowSpec {
            workspace_root: &ws,
            module: "m1",
            nc_home: &nc_home,
            shadow_dir: &shadow,
            index: &index,
            extra_jars: &[],
            overrides: &[],
            extra_modules: None,
        })
        .unwrap();
        assert_eq!(single.modules, vec!["m1".to_string()]);
        assert!(
            std::fs::symlink_metadata(shadow.join("m2")).is_err(),
            "旧链接应摘掉"
        );
        assert!(
            ws.join("m2/src/private/p/B.java").is_file(),
            "目标文件绝不能删"
        );
        let cp = std::fs::read_to_string(shadow.join(".classpath")).unwrap();
        assert!(!cp.contains("m2/src/private"), "回切后不该再留着 m2 源根");

        // 空清单也要保住当前模块（否则 flat 开关传空数组会生成一个没有源根的工程）
        extra.clear();
        let fallback = generate(&ShadowSpec {
            workspace_root: &ws,
            module: "m2",
            nc_home: &nc_home,
            shadow_dir: &shadow,
            index: &index,
            extra_jars: &[],
            overrides: &[],
            extra_modules: Some(&[]),
        })
        .unwrap();
        assert_eq!(fallback.modules, vec!["m2".to_string()]);

        let _ = std::fs::remove_dir_all(&base);
    }

    /// `module_dir_names` 是 `workspace_modules` 的廉价前置：只看目录形态（有
    /// `SRC_DIRS` 之一），空壳模块也列出来。
    #[test]
    fn module_dir_names_只看目录形态不扫源码() {
        let ws = temp("dir-names").join("ws");
        for m in ["m1", "m2"] {
            std::fs::create_dir_all(ws.join(m).join("src/public")).unwrap();
        }
        std::fs::write(ws.join("m1/src/public/A.java"), "public class A {}\n").unwrap();
        std::fs::create_dir_all(ws.join("m3/srcx")).unwrap();
        std::fs::create_dir_all(ws.join("out/p")).unwrap();
        std::fs::create_dir_all(ws.join(".hidden/src/public")).unwrap();

        assert_eq!(
            module_dir_names(&ws),
            vec!["m1".to_string(), "m2".to_string()],
            "空壳也算模块目录（判据不到源码）"
        );
        assert_eq!(
            workspace_modules(&ws),
            vec!["m1".to_string()],
            "真有 .java 的才进 flat 清单"
        );
        let _ = std::fs::remove_dir_all(ws.parent().unwrap());
    }

    /// 端到端：生成影子工程 → 真实 jdt.ls 打开 → 跳转、看源码、找未打开的 UTF-8 文件里的中文类。
    /// 本机没有 NC home / jdt.ls 就跳过（CI 没有）。
    #[test]
    fn real_jdtls_on_generated_shadow_project() {
        use crate::lsp::{
            build_initialize_params, build_settings, path_to_uri, JdtlsLaunch, LspClient,
            LspHandler,
        };
        use serde_json::{json, Value};
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;
        use std::time::Duration;

        let nc_home = PathBuf::from(r"D:\ncc\1909home");
        let java = nc_home.join("ufjdk").join("bin").join("java.exe");
        let ls = crate::lsp::tests::test_ls_dir();
        let jar = nc_home.join("modules/uapfw/lib/pubuapfw_jdbcframeworkLevel-1.jar");
        if !java.is_file() || !ls.join("plugins").is_dir() || !jar.is_file() {
            return;
        }

        // 合成工作区：m1 模块。C.java 是 UTF-8 且含中文类名（非 public，类名可以与文件名不同），不会被打开。
        let base = temp("e2e");
        let ws = base.join("ws");
        let pkg = ws.join("m1/src/private/p");
        std::fs::create_dir_all(&pkg).unwrap();
        let b_text = "package p;\nimport java.util.List;\nimport nc.bs.dao.BaseDAO;\npublic class B {\n    List<String> names;\n    void f() throws Exception {\n        BaseDAO dao = new BaseDAO();\n    }\n}\n";
        std::fs::write(pkg.join("B.java"), b_text).unwrap();
        std::fs::write(pkg.join("C.java"), "package p;\nclass 中文类 {}\n").unwrap();
        let ws_before: Vec<_> = walk_names(&ws);

        let index = ClassIndex::build(vec![jar]);
        let shadow = base.join("shadow");
        let spec = ShadowSpec {
            workspace_root: &ws,
            module: "m1",
            nc_home: &nc_home,
            shadow_dir: &shadow,
            index: &index,
            extra_jars: &[],
            overrides: &[],
            extra_modules: None,
        };
        let first = generate(&spec).unwrap();
        assert!(first.changed);
        assert_eq!(
            (first.source_files, first.utf8_files),
            (2, 1),
            "C.java 应被登记成 UTF-8"
        );
        assert!(
            !generate(&spec).unwrap().changed,
            "内容没变第二次不应有任何改动"
        );
        let classpath = std::fs::read_to_string(shadow.join(".classpath")).unwrap();
        assert!(classpath.contains("sourcepath=") && classpath.contains("JRE_CONTAINER"));

        struct Ready(Arc<AtomicBool>);
        impl LspHandler for Ready {
            fn on_notification(&self, method: &str, params: Value) {
                if method == "language/status" && params["type"] == "ServiceReady" {
                    self.0.store(true, Ordering::SeqCst);
                }
            }
        }
        let ready = Arc::new(AtomicBool::new(false));
        let data = base.join("jdtls-data");
        let cmd = JdtlsLaunch {
            java_exe: &java,
            ls_dir: &ls,
            data_dir: &data,
            config_dir: &base.join("jdtls-config"),
            xmx_mb: 512,
            syntax_server: false,
        }
        .command()
        .unwrap();
        let client = LspClient::spawn(cmd, Arc::new(Ready(ready.clone()))).unwrap();
        let root = shadow.to_string_lossy().into_owned();
        let runtime = nc_home.join("ufjdk").to_string_lossy().into_owned();
        client
            .request(
                "initialize",
                build_initialize_params(&root, &runtime, std::process::id(), &[], None),
                Duration::from_secs(60),
            )
            .unwrap();
        client.notify("initialized", json!({})).unwrap();
        client
            .notify(
                "workspace/didChangeConfiguration",
                json!({ "settings": build_settings(&runtime, None) }),
            )
            .unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(120);
        while !ready.load(Ordering::SeqCst) && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(200));
        }
        assert!(ready.load(Ordering::SeqCst), "jdt.ls 没有在 120 秒内就绪");

        let b_path = shadow.join("m1/src/private/p/B.java");
        let b_uri = path_to_uri(&b_path.to_string_lossy());
        client
            .notify("textDocument/didOpen", json!({ "textDocument": { "uri": b_uri, "languageId": "java", "version": 1, "text": b_text } }))
            .unwrap();
        std::thread::sleep(Duration::from_secs(5));

        // 跳转到名字所在的类，返回 classFileContents 正文
        let jump = |line: &str, word: &str| -> String {
            let ln = b_text.lines().position(|l| l.contains(line)).unwrap();
            let col = b_text.lines().nth(ln).unwrap().find(word).unwrap() + 1;
            let hits = client
                .request("textDocument/definition", json!({ "textDocument": { "uri": b_uri }, "position": { "line": ln, "character": col } }), Duration::from_secs(60))
                .unwrap();
            let target = hits[0]["uri"].as_str().unwrap_or_default().to_string();
            assert!(
                target.starts_with("jdt://"),
                "{word} 应跳到 jdt:// ，实际 {hits}"
            );
            client
                .request(
                    "java/classFileContents",
                    json!({ "uri": target }),
                    Duration::from_secs(60),
                )
                .unwrap()
                .as_str()
                .unwrap_or_default()
                .to_string()
        };
        let dao_src = jump("BaseDAO dao", "BaseDAO");
        assert!(
            dao_src.contains("/**") && !dao_src.contains("Failed to get sources"),
            "NC 标准类应返回真实源码"
        );
        assert!(
            jump("List<String>", "List").contains("interface List"),
            "JDK 类应能跳（靠 JRE 容器条目）"
        );

        // 未打开的 UTF-8 文件：编码登记生效才能搜到中文类名
        let mut found = false;
        for _ in 0..15 {
            let r = client
                .request(
                    "workspace/symbol",
                    json!({ "query": "中文类" }),
                    Duration::from_secs(30),
                )
                .unwrap();
            if r.as_array().is_some_and(|a| {
                a.iter()
                    .any(|s| s["name"].as_str().is_some_and(|n| n.contains("中文类")))
            }) {
                found = true;
                break;
            }
            std::thread::sleep(Duration::from_secs(2));
        }
        assert!(found, "未打开的 UTF-8 文件里的中文类名应能搜到");

        client.shutdown();
        // 红线：用户的工作副本里一个文件都不能多
        assert_eq!(walk_names(&ws), ws_before, "工作副本里出现了多余文件");
        let _ = std::fs::remove_dir_all(base.join("jdtls-data"));
        // 不对 base 做 remove_dir_all：shadow 里有指向 ws 的 junction，先摘链接再清理
        sweep_shadow(&shadow, &[], &mut Vec::new()).unwrap();
        let _ = std::fs::remove_dir_all(&base);
    }

    /// 递归列出目录下所有路径（相对），用来对比前后是否多出文件。
    fn walk_names(root: &Path) -> Vec<String> {
        fn go(dir: &Path, root: &Path, out: &mut Vec<String>) {
            for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
                let p = e.path();
                out.push(p.strip_prefix(root).unwrap().to_string_lossy().into_owned());
                if p.is_dir() {
                    go(&p, root, out);
                }
            }
        }
        let mut out = Vec::new();
        go(root, root, &mut out);
        out.sort();
        out
    }

    /// 手动测量：真实 `newar/gl` 的生成耗时、jdt.ls 就绪耗时，以及两个已知结果文件的诊断。
    /// 运行：`cargo test --no-default-features --lib real_newar_gl -- --ignored --nocapture`
    #[test]
    #[ignore = "真实 newar/gl，首次需数十秒建类索引，手动跑"]
    fn real_newar_gl_timing() {
        use crate::lsp::{
            build_initialize_params, build_settings, path_to_uri, JdtlsLaunch, LspClient,
            LspHandler,
        };
        use crate::nc_index::classpath_jars;
        use serde_json::{json, Value};
        use std::collections::HashMap;
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::{Arc, Mutex};
        use std::time::{Duration, Instant};

        let nc_home = PathBuf::from(r"D:\ncc\1909home");
        let ws = PathBuf::from(r"C:\work\aier\newar");
        let ls = crate::lsp::tests::test_ls_dir();
        if !ws.join("gl").is_dir() || !ls.join("plugins").is_dir() {
            return;
        }
        let base = PathBuf::from(r"D:\AItool\aiwork\nc-workbench-m0\m4v\real-gl");
        let _ = sweep_shadow(&base.join("shadow"), &[], &mut Vec::new());
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();

        let t = Instant::now();
        let cache = base.parent().unwrap().join("real-index.bin");
        let index = ClassIndex::load_or_build(classpath_jars(&nc_home), Some(&cache), None);
        println!(
            "[量] 类索引 {} 个 jar / {} 个类，耗时 {:.1}s",
            index.jars.len(),
            index.class_count(),
            t.elapsed().as_secs_f32()
        );

        let shadow = base.join("shadow");
        let t = Instant::now();
        let spec = ShadowSpec {
            workspace_root: &ws,
            module: "gl",
            nc_home: &nc_home,
            shadow_dir: &shadow,
            index: &index,
            extra_jars: &[],
            overrides: &[],
            extra_modules: None,
        };
        let p = generate(&spec).unwrap();
        println!(
            "[量] 生成影子工程 {:.2}s：源文件 {}，jar {}，UTF-8 文件 {}，.classpath {}KB",
            t.elapsed().as_secs_f32(),
            p.source_files,
            p.jar_count,
            p.utf8_files,
            std::fs::metadata(shadow.join(".classpath")).unwrap().len() / 1024
        );

        #[derive(Default)]
        struct Rec {
            ready: AtomicBool,
            diags: Mutex<HashMap<String, Vec<Value>>>,
            last_diag: Mutex<Option<Instant>>,
        }
        struct H(Arc<Rec>);
        impl LspHandler for H {
            fn on_notification(&self, method: &str, params: Value) {
                if method == "language/status" && params["type"] == "ServiceReady" {
                    self.0.ready.store(true, Ordering::SeqCst);
                }
                if method == "textDocument/publishDiagnostics" {
                    let uri = params["uri"].as_str().unwrap_or_default().to_string();
                    let list = params["diagnostics"]
                        .as_array()
                        .cloned()
                        .unwrap_or_default();
                    self.0.diags.lock().unwrap().insert(uri, list);
                    *self.0.last_diag.lock().unwrap() = Some(Instant::now());
                }
            }
        }
        let rec = Arc::new(Rec::default());
        let data = base.join("jdtls-data");
        let t0 = Instant::now();
        let cmd = JdtlsLaunch {
            java_exe: &nc_home.join("ufjdk/bin/java.exe"),
            ls_dir: &ls,
            data_dir: &data,
            config_dir: &base.join("jdtls-config"),
            xmx_mb: 1024,
            syntax_server: false,
        }
        .command()
        .unwrap();
        let client = LspClient::spawn(cmd, Arc::new(H(rec.clone()))).unwrap();
        let root = shadow.to_string_lossy().into_owned();
        let runtime = nc_home.join("ufjdk").to_string_lossy().into_owned();
        client
            .request(
                "initialize",
                build_initialize_params(&root, &runtime, std::process::id(), &[], None),
                Duration::from_secs(120),
            )
            .unwrap();
        println!("[量] initialize 返回 {:.1}s", t0.elapsed().as_secs_f32());
        client.notify("initialized", json!({})).unwrap();
        client
            .notify(
                "workspace/didChangeConfiguration",
                json!({ "settings": build_settings(&runtime, None) }),
            )
            .unwrap();
        while !rec.ready.load(Ordering::SeqCst) && t0.elapsed() < Duration::from_secs(900) {
            std::thread::sleep(Duration::from_millis(500));
        }
        println!(
            "[量] ServiceReady {:.1}s（就绪={}）",
            t0.elapsed().as_secs_f32(),
            rec.ready.load(Ordering::SeqCst)
        );

        // 打开两个已知结果的文件：VoucherResources 应无错，Step4View 应有 2 个真错（ecj 与 Eclipse 产物都如此）
        let open = |rel: &str| -> (String, String) {
            let path = shadow.join("gl").join(rel);
            let text = crate::workspace::decode_lossy(&std::fs::read(&path).unwrap());
            let uri = path_to_uri(&path.to_string_lossy());
            client.notify("textDocument/didOpen", json!({ "textDocument": { "uri": uri, "languageId": "java", "version": 1, "text": text } })).unwrap();
            (uri, text)
        };
        let (v_uri, _) = open("src/public/nc/api/gl/resource/VoucherResources.java");
        let (s_uri, s_text) = open("src/client/nc/ui/glcom/reckoning/Step4View.java");
        // 等诊断稳定：连续 8 秒没有新的发布（最多 120 秒）
        let t = Instant::now();
        loop {
            std::thread::sleep(Duration::from_secs(1));
            let quiet = rec
                .last_diag
                .lock()
                .unwrap()
                .is_none_or(|l| l.elapsed() > Duration::from_secs(8));
            if (quiet && t.elapsed() > Duration::from_secs(10))
                || t.elapsed() > Duration::from_secs(120)
            {
                break;
            }
        }
        println!("[量] 诊断稳定用时 {:.1}s", t.elapsed().as_secs_f32());
        let errs = |uri: &str| -> Vec<String> {
            rec.diags
                .lock()
                .unwrap()
                .get(uri)
                .map(|l| {
                    l.iter()
                        .filter(|d| d["severity"] == 1)
                        .map(|d| {
                            d["message"]
                                .as_str()
                                .unwrap_or_default()
                                .chars()
                                .take(90)
                                .collect()
                        })
                        .collect()
                })
                .unwrap_or_default()
        };
        println!(
            "[量] VoucherResources 错误 {} 个 {:?}",
            errs(&v_uri).len(),
            errs(&v_uri)
        );
        println!(
            "[量] Step4View 错误 {} 个 {:?}",
            errs(&s_uri).len(),
            errs(&s_uri)
        );

        // 跳到 NCLocator（NC 标准类）
        let ln = s_text
            .lines()
            .position(|l| l.contains("NCLocator.getInstance()"))
            .unwrap();
        let col = s_text.lines().nth(ln).unwrap().find("NCLocator").unwrap() + 1;
        let t = Instant::now();
        let hits = client.request("textDocument/definition", json!({ "textDocument": { "uri": s_uri }, "position": { "line": ln, "character": col } }), Duration::from_secs(60)).unwrap();
        let target = hits[0]["uri"].as_str().unwrap_or_default().to_string();
        let body = client
            .request(
                "java/classFileContents",
                json!({ "uri": target }),
                Duration::from_secs(60),
            )
            .unwrap();
        let body = body.as_str().unwrap_or_default();
        println!(
            "[量] 跳 NCLocator {:.2}s → {} · 正文 {} 字节 · 有javadoc={} · 是桩={}",
            t.elapsed().as_secs_f32(),
            &target[..target.len().min(60)],
            body.len(),
            body.contains("/**"),
            body.contains("Failed to get sources")
        );

        // 补全：在 Step4View 里找一个成员访问点
        let ln = s_text
            .lines()
            .position(|l| l.contains("service."))
            .unwrap_or(ln);
        let col = s_text
            .lines()
            .nth(ln)
            .unwrap()
            .find("service.")
            .map_or(1, |c| c + 8);
        let t = Instant::now();
        let comp = client.request("textDocument/completion", json!({ "textDocument": { "uri": s_uri }, "position": { "line": ln, "character": col } }), Duration::from_secs(60)).unwrap();
        let n = comp["items"]
            .as_array()
            .map_or_else(|| comp.as_array().map_or(0, Vec::len), Vec::len);
        println!("[量] 补全 {:.2}s → {} 项", t.elapsed().as_secs_f32(), n);
        println!(
            "[量] 总用时 {:.1}s（从拉起 jdt.ls 起）",
            t0.elapsed().as_secs_f32()
        );
        // 给外部采样内存留一点时间
        std::thread::sleep(Duration::from_secs(8));

        client.shutdown();
        let _ = sweep_shadow(&shadow, &[], &mut Vec::new());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn write_if_changed_is_idempotent() {
        let d = temp("write");
        let f = d.join("x.txt");
        assert!(write_if_changed(&f, "a").unwrap());
        assert!(!write_if_changed(&f, "a").unwrap());
        assert!(write_if_changed(&f, "b").unwrap());
        let _ = std::fs::remove_dir_all(&d);
    }
}
