import { useEffect, useRef } from "react";
import { registerCommands } from "../lib/commandRegistry";
import { EDITOR_COMMANDS, currentIsJava, runEditorCommand } from "../lib/editorActions";
import { organizeImportsCommand } from "../lib/javaActions";
import { runRefactor } from "../lib/refactor";
import { runExtractParameter } from "../lib/refactorParameter";
import { REFACTOR_KINDS } from "../lib/refactorPlan";
import { runCallHierarchy } from "../lib/callHierarchy";
import { runTypeHierarchy, typeHierarchyKey } from "../lib/typeHierarchy";
import { revealInTree } from "../lib/revealInTree";
import { goToTestPair } from "../lib/goToTest";
import { setSession } from "../lib/workspaceSession";
import { compileCancel } from "../lib/compile";
import { isJavaFile } from "../lib/autoCompile";
import { toast } from "../components/ui/toast";
import { langRegenerate } from "../lib/appConfig";
import { getLangView } from "../lib/lang";
import { setLightMode } from "../lib/lightMode";
import { openNavigation } from "../lib/navigationService";
import { NAVIGATION_LABELS, type NavigationKind } from "../lib/navigationTargets";
import { registerJavaRunCommands } from "../lib/javaRun";
import { registerDebugAdvancedCommands } from "../lib/debugAdvanced";
import { registerRefactorWorkbenchCommands } from "../lib/refactorWorkbench";
import { registerRefactorMenuCommand } from "../lib/refactorMenu";
import { registerSurroundCommand } from "../lib/surroundMenu";
import { registerMoveStatementCommands } from "../lib/moveStatementAction";
import { registerProjectWorkbenchCommands } from "../lib/projectWorkbench";
import { currentClassName, openVoTableDialog } from "../lib/voTables";

/** 命令面板里文件页命令用到的「当前值」。闭包每次渲染都是新的，所以经 ref 读最新值。 */
export interface FilesTabCommands {
  activePath: string | null;
  compiling: boolean;
  compileActive: () => void;
  /** 只编当前这一个文件（自动编译的手动版，比编整模块快）。 */
  compileActiveFile: () => void;
  closeTab: (path: string) => void;
  openOutline: () => void;
  pinOutline?: () => void;
  openHistory: () => void;
  jumpToProblem: (dir: 1 | -1) => void;
  goBack: () => void;
  goForward: () => void;
  openRename: () => void;
  openGenerate: () => void;
  /** 重开最近关闭的标签（Ctrl+Shift+T）。 */
  reopenClosed: () => void;
  /** 在当前文件上打开右侧分屏 / 关掉分屏。 */
  openSplit: () => void;
  closeSplit: () => void;
  splitOpen: boolean;
  canBack: () => boolean;
  canForward: () => boolean;
  hasProblems: () => boolean;
}

/**
 * 把文件页的命令登记进命令面板（只登记一次，动作经 ref 读最新闭包）。
 *
 * 从 `FilesTab` 抽出来：命令清单本身有 60 行，混在接线组件里会把行数顶爆。
 * 注意「闭包过期」这个坑——`registerCommands` 只在挂载时跑一次，直接把渲染作用域的
 * 变量写进 run/enabled 会让它们永远是第一帧的值。所以调用方每帧传新对象，
 * 这里每帧覆写 ref，命令执行时从 `live.current` 读。
 */
export function useFilesTabCommands(deps: FilesTabCommands) {
  useEffect(() => {
    const release = [registerJavaRunCommands(() => setSession({ panelOpen: true, panelTab: "tests" })), registerDebugAdvancedCommands(), registerRefactorWorkbenchCommands(), registerRefactorMenuCommand(), registerSurroundCommand(), registerMoveStatementCommands(), registerProjectWorkbenchCommands()];
    return () => release.forEach(dispose => dispose());
  }, []);
  const live = useRef(deps);
  live.current = deps;

  useEffect(() => registerCommands([
    { id: "build.compile", title: "编译当前模块", run: () => void live.current.compileActive(), enabled: () => !!live.current.activePath && !live.current.compiling },
    // 与「编译当前模块」是两条命令：只编一个文件约 1~3 秒，编整模块几十秒。
    // 自动编译关掉的人也能按需编一下当前文件。
    // `isJavaFile` 同时挡掉 `jdt://` 虚拟标签：jar 内的类没有可编的源文件。
    { id: "build.compileFile", title: "编译当前文件（只编这一个，比编模块快）", run: () => live.current.compileActiveFile(), enabled: () => !!live.current.activePath && isJavaFile(live.current.activePath) && !live.current.compiling },
    { id: "build.cancel", title: "取消编译", run: () => void compileCancel(), enabled: () => live.current.compiling },
    // B3：反向查这个 VO 是哪张表。只对 Java 文件有意义，且必须在类里
    // （光标在注释/文件头时 currentClassName 会退回第一个顶层类，仍然可用）。
    {
      id: "db.voTables",
      title: "查看这个 VO 对应的表与字段",
      run: () => {
        const name = currentClassName();
        if (!name) { toast("把光标放到 Java 类里再用这条命令", "warning"); return; }
        openVoTableDialog(name);
      },
      enabled: () => !!live.current.activePath && currentIsJava(),
    },
    { id: "tab.close", title: "关闭当前标签", run: () => live.current.activePath && live.current.closeTab(live.current.activePath), enabled: () => !!live.current.activePath },
    {
      id: "tab.reopen",
      title: "重新打开关闭的标签",
      run: () => live.current.reopenClosed(),
    },
    {
      id: "tab.split",
      title: "在右侧分屏打开当前文件",
      run: () => live.current.openSplit(),
      enabled: () => !!live.current.activePath && !live.current.splitOpen,
    },
    {
      id: "tab.splitClose",
      title: "关闭分屏",
      run: () => live.current.closeSplit(),
      enabled: () => live.current.splitOpen,
    },
    {
      id: "editor.outline",
      title: "文件结构（本文件的类 / 方法 / 字段列表）",
      run: () => live.current.openOutline(),
      enabled: () => !!live.current.activePath,
    },
    {
      id: "editor.outlinePin", title: "固定文件结构到侧栏", run: () => live.current.pinOutline?.(),
      enabled: () => !!live.current.pinOutline && !!live.current.activePath && !live.current.activePath.includes("://") && /\.(java|rest|upm)$/i.test(live.current.activePath),
    },
    {
      id: "editor.history",
      title: "本地历史（本文件的历史版本，可恢复）",
      run: () => live.current.openHistory(),
      enabled: () => !!live.current.activePath,
    },
    {
      id: "editor.rename",
      title: "重命名符号（跨文件，F2）",
      run: () => live.current.openRename(),
      enabled: () => !!live.current.activePath && currentIsJava(),
    },
    {
      id: "editor.generate",
      title: "生成代码（Alt+Insert：构造器 / getter / setter / toString / equals）",
      run: () => live.current.openGenerate(),
      enabled: () => !!live.current.activePath && currentIsJava(),
    },
    // 提取类重构：IDEA 同键。命令面板是给记不住键的人用的，标题里带上「要先选中什么」
    {
      id: "editor.extractMethod",
      title: `提取方法（Ctrl+Alt+M：选中${REFACTOR_KINDS.extractMethod.need}）`,
      run: () => void runRefactor("extractMethod"),
      enabled: () => !!live.current.activePath && currentIsJava(),
    },
    {
      id: "editor.extractVariable",
      title: `提取局部变量（Ctrl+Alt+V：选中${REFACTOR_KINDS.extractVariable.need}）`,
      run: () => void runRefactor("extractVariable"),
      enabled: () => !!live.current.activePath && currentIsJava(),
    },
    {
      id: "editor.extractField",
      title: `提取字段（Ctrl+Alt+F：选中${REFACTOR_KINDS.extractField.need}）`,
      run: () => void runRefactor("extractField"),
      enabled: () => !!live.current.activePath && currentIsJava(),
    },
    {
      id: "editor.extractParameter",
      title: "提取参数（Ctrl+Alt+P：选中方法体里的字面量或 static final 常量；设置里可放宽）",
      run: () => void runExtractParameter(),
      enabled: () => !!live.current.activePath && currentIsJava(),
    },
    {
      id: "editor.extractConstant",
      title: `提取常量（Ctrl+Alt+C：选中${REFACTOR_KINDS.extractConstant.need}）`,
      run: () => void runRefactor("extractConstant"),
      enabled: () => !!live.current.activePath && currentIsJava(),
    },
    {
      id: "editor.callHierarchy",
      title: "调用层级（Ctrl+Alt+H：谁调用了它 / 它调用了谁）",
      run: () => void runCallHierarchy(),
      enabled: () => currentIsJava(),
    },
    {
      id: "editor.typeHierarchy",
      // 键位随方案变（IDEA Ctrl+H / Eclipse Ctrl+T），标题按当前方案写，与设置页同源
      title: `类型层级（${typeHierarchyKey()}：父类型 / 子类型）`,
      run: () => void runTypeHierarchy(),
      enabled: () => currentIsJava(),
    },
    {
      id: "editor.organizeImports",
      title: "组织导入（删掉未用的 import，Ctrl+Alt+O）",
      run: () => void organizeImportsCommand(),
      enabled: () => !!live.current.activePath && currentIsJava(),
    },
    {
      id: "editor.goToTest",
      title: "跳到测试 / 被测类（按命名配对）",
      run: () => void goToTestPair(live.current.activePath),
      enabled: () => !!live.current.activePath && !live.current.activePath.includes("://"),
    },
    {
      id: "view.todo",
      title: "待办面板（TODO / FIXME / XXX / HACK）",
      run: () => setSession({ panelOpen: true, panelTab: "todo" }),
    },
    {
      id: "view.bookmarks",
      title: "书签面板（Shift+F11）",
      run: () => setSession({ panelOpen: true, panelTab: "bookmarks" }),
    },
    {
      id: "view.revealInTree",
      title: "在文件树中显示当前文件",
      run: () => revealInTree(live.current.activePath),
      enabled: () => !!live.current.activePath && !live.current.activePath.includes("://"),
    },
    {
      id: "nav.back",
      title: "后退（回到上一个跳转位置）",
      run: () => live.current.goBack(),
      enabled: () => live.current.canBack(),
    },
    {
      id: "nav.forward",
      title: "前进（回到后退之前的位置）",
      run: () => live.current.goForward(),
      enabled: () => live.current.canForward(),
    },
    {
      id: "problems.next",
      title: "跳到下一处问题",
      run: () => live.current.jumpToProblem(1),
      enabled: () => live.current.hasProblems(),
    },
    {
      id: "problems.prev",
      title: "跳到上一处问题",
      run: () => live.current.jumpToProblem(-1),
      enabled: () => live.current.hasProblems(),
    },
    {
      id: "lang.regenerate",
      title: "重新生成代码智能工程（补全 / 跳转异常时用）",
      run: () => void langRegenerate().then(() => toast("工程已重新生成，代码智能索引仍在准备", "success"), (e) => toast(`重新生成失败：${e}`, "error")),
    },
    {
      id: "lang.lightMode",
      title: "轻量模式（暂停代码智能与语义着色，省内存）",
      run: () => {
        void setLightMode(true, live.current.activePath).then((r) =>
          toast(r.ok ? "已进入轻量模式：jdt.ls 已停止，语义着色已暂停" : (r.error ?? "切换轻量模式失败"), r.ok ? "success" : "error"),
        );
      },
      enabled: () => getLangView().enabled,
    },
    {
      id: "lang.restore",
      title: "恢复代码智能（退出轻量模式）",
      run: () => {
        void setLightMode(false, live.current.activePath).then((r) =>
          toast(r.ok ? "已恢复代码智能" : (r.error ?? "恢复失败"), r.ok ? "success" : "error"),
        );
      },
      enabled: () => !getLangView().enabled,
    },
    // 编辑器动作也进命令面板：找引用 / 格式化 / 快速修复这些操作不该逼用户记快捷键，
    // 敲「引用」「格式化」「父类」就能找到。java 之外的文件不列出来（列了点了也没反应）
    ...(["definition", "implementation", "type", "super", "references", "assembly"] as NavigationKind[]).map(kind => ({ id: `navigation.${kind}`, title: NAVIGATION_LABELS[kind], run: () => { void openNavigation(kind); }, enabled: currentIsJava })),
    ...EDITOR_COMMANDS.filter(c => !["editor.implementation", "editor.typenav", "editor.references"].includes(c.id)).map((c) => ({
      id: c.id,
      title: c.title,
      run: () => {
        if (!runEditorCommand(c.action)) toast("先把光标放到编辑器里再执行", "info");
      },
      enabled: () => !c.javaOnly || currentIsJava(),
    })),
  ]), []);
}
