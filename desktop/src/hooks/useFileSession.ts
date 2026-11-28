import { useCallback, useEffect, useRef, useState } from "react";
import { closeModel, openModel } from "../lib/editorStore";
import { baseName, encodingMarks, filePathKey, readFile, type Eol } from "../lib/workspace";
import type { Problem } from "../lib/compile";
import { consumePendingOpen, onOpenFileRequest, type OpenFileRequest } from "../lib/openFileRequest";
import { useFileSave } from "./useFileSave";
import { useExternalReload } from "./useExternalReload";
import { useJdtOpen } from "./useJdtOpen";
import { useSplitView } from "./useSplitView";
import { useFileTabLifecycle } from "./useFileTabLifecycle";
import { recordRecent } from "../lib/recentFiles";
import { reopenClosed } from "../lib/reopenClosed";
import {
  addTab,
  applyUnifiedEol,
  pinTab,
  tabMetaFromDisk,
} from "../lib/tabSession";
import {
  getSession,
  setSession,
  setTree,
  useWorkspaceSelector,
  type TabMeta,
  type Updater,
} from "../lib/workspaceSession";
import { toast } from "../components/ui/toast";
import { trackOperation } from "../lib/operations";
import { workspaceEpoch } from "../lib/workspaceEpoch";
import { friendlyError } from "../lib/friendlyError";
import { navCommit, navLook, navLookAt, type NavStep } from "../lib/navHistory";
import { createNavQueue } from "../lib/navQueue";
import { captureFileJumpOrigin, recordFileJump } from "../lib/navContext";
import { emptyEditorGroups, removeGroupView, selectGroupFile } from "../lib/editorGroups";
import { isHistoryRestoring } from "../lib/historyRestoreGuard";

/** 标签与文件操作共用打开序号，避免异步读盘把较新的选择顶掉。 */
export function useFileSession() {
  const tabs = useWorkspaceSelector((s) => s.tabs);
  const activePath = useWorkspaceSelector((s) => s.activePath);
  const splitPath = useWorkspaceSelector((s) => s.splitPath);
  const conflictPath = useWorkspaceSelector((s) => s.conflictPath);
  const closingPath = useWorkspaceSelector((s) => s.closingPath);
  const setTabs = (v: Updater<TabMeta[]>) => setSession({ tabs: v });
  const setActivePath = (v: Updater<string | null>) => setSession({ activePath: v });
  // 「等用户决定」的三态放仓库：切页卸载后必须还在（见 workspaceSession 的注释）
  const setClosingPath = (v: Updater<string | null>) => setSession({ closingPath: v });

  // 点问题行/搜索命中要跳到的位置；null = 没有待跳转。
  const [reveal, setReveal] = useState<{ line: number; column?: number; nonce: number; path?: string; group?: "left" | "right" } | null>(null);
  const revealSeq = useRef(0);
  /** 打开 jar 内类：读源码（没有就反编译）、建标签、失败提示都在里面。 */
  const openJdtTab = useJdtOpen(setTabs);
  /**
   * 打开文件的序号。
   *
   * 打开是异步的：连点两条搜索结果时，先发的那次可能后回。没有这道判定的话，
   * 它会 `setActivePath` 把用户最后点的那条顶掉——而定位（`revealSeq`）只对最后一次
   * 生效，于是出现「激活的是 A、该跳的行被丢弃」这种组合。
   */
  const openSeq = useRef(0);
  /**
   * 历史跳转的执行体（队列在 `lib/navQueue`）。用 ref 转发是因为队列在挂载时
   * 就建好，而 `goToNav` 闭包里的 `openAt` / `openJdt` 每次渲染都是新的。
   */
  const goToNavRef = useRef<(step: NavStep) => Promise<boolean>>(async () => false);

  /**
   * 打开文件。`preview`：文件树单击的预览打开——顶替现有预览标签，不固定。
   * 已经开着的文件再次以非预览方式打开（双击、搜索命中、问题跳转）就把它固定下来。
   *
   * 返回是否真的打开成功了：导航历史只记成功的——记了打不开的文件，
   * 「后退」过去只会再撞一次报错。
   */
  const openFile = useCallback(
    async (path: string, opts?: { preview?: boolean; silent?: boolean; group?: "left" | "right" }): Promise<boolean> => {
      const existing = getSession().tabs.find((t) => filePathKey(t.path) === filePathKey(path));
      if (existing && !existing.deferred) {
        path=existing.path;
        const group = opts?.group ?? getSession().editorGroups?.focused ?? "left";
        if (existing.preview && (!opts?.preview || !getSession().editorGroups?.[group].includes(path))) setTabs((ts) => pinTab(ts, path));
        // 已有标签是同步命中的，也要占号：它同样是「用户此刻要点的那一个」
        openSeq.current += 1;
        setSession({ editorGroups: old => selectGroupFile(old ?? emptyEditorGroups(), group, path) });
        return true;
      }
      const nonce = ++openSeq.current;
      const root=getSession().root,epoch=workspaceEpoch(),focused=getSession().editorGroups?.focused ?? "left",group=opts?.group ?? focused;
      try {
        const c = opts?.silent ? await readFile(path) : await trackOperation({key:`file.open:${path.toLowerCase()}`,label:`读取 ${baseName(path)}`,scope:path,page:"files",path,phase:"正在读取文件"},()=>readFile(path));
        // 慢读取属于旧工程/旧预览时，不能把它加进当前工作区或顶替最新预览。
        if(epoch!==workspaceEpoch() || root!==getSession().root || opts?.preview && nonce!==openSeq.current) return false;
        path=getSession().tabs.find(t=>filePathKey(t.path)===filePathKey(path))?.path??path;
        openModel(path, c);
        const meta = { ...tabMetaFromDisk(path, c), previewGroup: group };
        // 连点两次时第二次可能已经加过，避免重复标签
        setSession({ tabs: (ts) => {
          if (ts.some((t) => t.path === path)) return ts.map(t => t.path === path && t.deferred ? meta : t);
          const r = addTab(ts, meta, !!opts?.preview);
          if (r.dropped) closeModel(r.dropped);
          return r.tabs;
        }, editorGroups: (old) => {
          const groups = old ?? emptyEditorGroups();
          // A late read joins its original group, but never takes focus from another group.
          return nonce === openSeq.current && groups.focused === focused ? selectGroupFile(groups, group, path)
            : { ...groups, [group]: groups[group].includes(path) ? groups[group] : [...groups[group], path] };
        } });
        recordRecent(getSession().root, path);
        // 从搜索结果打开的文件不在树里，树上那次扫描覆盖不到它，这里补一次，
        // 状态栏的「UTF-8 未登记」才不会只在树里点开时才有。
        void encodingMarks([path])
          .then((found) => epoch === workspaceEpoch() && root === getSession().root &&
            setTree((t) => {
              const next = { ...t.marks };
              if (found.length > 0) next[path] = found[0];
              else delete next[path];
              return { ...t, marks: next };
            }),
          )
          .catch(() => {});
        return true;
      } catch (e) {
        // 会话恢复时静默：上次开着的文件可能已被删/改名，启动就弹一串红字没有意义
        if (!opts?.silent) toast(`无法打开 ${baseName(path)}：${friendlyError(e)}`, "error");
        return false;
      }
    },
    [],
  );
  useEffect(() => {
    const current = getSession();
    for (const path of [current.activePath, current.splitPath]) {
      if (path && current.tabs.some(tab => tab.path === path && tab.deferred)) void openFile(path);
    }
  }, [activePath, splitPath, openFile]);
  const split = useSplitView(openFile);

  // 别的页面（搜索页）请求「打开这个文件的第 N 行」：
  // 订阅 + 取走挂载前攒下的那一条。取 pending 是必须的——切页时本组件才挂载，
  // 订阅必然晚于事件，只订阅会漏掉第一次点击。
  //
  // 回调存 ref、effect 只跑一次：`openFile` 依赖 tabs，每次开/关标签都会换身份，
  // 直接挂依赖等于每开一个文件就整体退订重订一次。
  const openFileRef = useRef(openFile);
  openFileRef.current = openFile;
  useEffect(() => {
    const handle = (req: OpenFileRequest) => {
      // nonce 提前占号：连点两条命中时，只有最后一次的定位算数
      // （打开是异步的，后点的那个可能先 resolve，旧请求不能把定位抢回去）
      const nonce = ++revealSeq.current;
      const origin = captureFileJumpOrigin();
      const group = getSession().editorGroups?.focused ?? "left";
      void openFileRef.current(req.path).then((ok) => {
        // 打开失败的文件不进导航历史：否则「后退」过去还是打不开，还多一声报错
        if (!ok || nonce !== revealSeq.current || group !== (getSession().editorGroups?.focused ?? "left")) return;
        recordFileJump(origin, { path: req.path, line: req.line ?? 1, column: req.column });
        if (req.line == null) return;
        setReveal({ line: req.line, column: req.column, nonce, path: req.path, group });
      });
    };
    const off = onOpenFileRequest(handle);
    // 挂载前攒下的可能不止一条：连点两条搜索结果时页面还没挂载，只取一条会丢掉前一次
    for (let pending = consumePendingOpen(); pending; pending = consumePendingOpen()) handle(pending);
    return off;
  }, []);

  const { saving, saveFile, saveAsUtf8, reloadFile } = useFileSave(activePath);
  useExternalReload(reloadFile);
  const lifecycle = useFileTabLifecycle();
  const { closeMany, handleRenamed, handleDeleted } = lifecycle;
  const closeTab = (path: string, confirmed = false) => {
    if (isHistoryRestoring(path)) return false;
    const groups = getSession().editorGroups, other = groups?.focused === "right" ? "left" : "right";
    if (!confirmed && groups?.[groups.focused].includes(path) && groups[other].includes(path)) { setSession({ editorGroups: removeGroupView(groups, groups.focused, path) }); return true; }
    return lifecycle.closeTab(path, confirmed);
  };

  const reopenLast = () => reopenClosed(path => path.startsWith("nc-library://") ? openJdt(path, 1) : openFile(path));

  /**
   * 打开文件（已在标签里就是切过去）并跳到该行。
   * nonce 提前占号：连点同一个文件的两条问题时，只有最后一次的定位算数
   * （打开是异步的，后点的那个可能先 resolve，旧请求不能把定位抢回去）。
   * 打开失败的不进导航历史也不定位：否则「后退」过去还是打不开，还多一声报错。
   *
   * `push=false` 是「后退 / 前进」在用的：那两个动作本身就是回到历史里的某个点，
   * 再记一笔会让前进栈立刻被自己清掉（退两步就再也前进不回去）。
   */
  const openAt = (path: string, line: number, push = true, column?: number, destination?: "left" | "right"): Promise<boolean> => {
    const origin = push ? captureFileJumpOrigin() : null;
    const nonce = ++revealSeq.current;
    const group = destination ?? getSession().editorGroups?.focused ?? "left";
    // 跳转目标的盘符/大小写可能与标签里的不一致：已有同一文件的标签就复用它，免得开出重复标签
    return openFile(tabs.find((t) => filePathKey(t.path) === filePathKey(path))?.path ?? path, { group }).then((ok) => {
      if (!ok || nonce !== revealSeq.current || group !== (getSession().editorGroups?.focused ?? "left")) return false;
      if (push) recordFileJump(origin, { path, line, column });
      setReveal({ line, column, nonce, path, group });
      return true;
    });
  };

  const openProblem = (p: Problem) => void openAt(p.file, p.line);

  /** 打开 jar 内的类（jdt.ls 给出的 `jdt://` 地址）为只读标签页。 */
  const openJdt = async (uri: string, line: number, push = true, column?: number, destination?: "left" | "right"): Promise<boolean> => {
    const origin = push ? captureFileJumpOrigin() : null;
    const focused = getSession().editorGroups?.focused ?? "left", group = destination ?? focused;
    const existed = getSession().tabs.some(tab => tab.path === uri);
    // 与 openFile 同一个道理：读源码是异步的，只有最后一次打开有权激活
    const nonce = ++revealSeq.current,openNonce=++openSeq.current;
    if (!(await openJdtTab(uri))) return false;
    if (!getSession().tabs.some(tab => tab.path === uri)) return false;
    setSession({ editorGroups: old => {
      const groups = old ?? emptyEditorGroups();
      return { ...groups, left: group === "right" && !existed ? groups.left.filter(path => path !== uri) : groups.left, [group]: groups[group].includes(uri) ? groups[group] : [...groups[group], uri] };
    } });
    if (nonce !== revealSeq.current || openNonce !== openSeq.current || focused !== (getSession().editorGroups?.focused ?? "left")) return false;
    // Binary/signature locations belong to another document; only attached source preserves them.
    if (["decompiled", "stub"].includes(getSession().tabs.find(tab => tab.path === uri)?.virtual ?? "")) { line = 1; column = 1; }
    setSession({ editorGroups: old => selectGroupFile(old ?? emptyEditorGroups(), group, uri) });
    if (push) recordFileJump(origin, { path: uri, line, column, jdt: true });
    setActivePath(uri);
    setReveal({ line, column, nonce, path: uri, group });
    return true;
  };

  /**
   * 回到历史里的某个点。不要走 openAt 的默认参数——那会把它重新记成新历史。
   *
   * 打开成功才 `navCommit`：目标文件可能已经被删了，那时游标必须留在原处，
   * 否则用户想退回去的位置被一次失败的白跳吃掉（连点两下就跳过一格）。
   */
  const goToNav = async (step: NavStep) => {
    const p = step.point;
    // 🔴 jdt 分支也要传 column（openJdt 第 4 参就是它）：漏传会让反编译/jar 内类的
    // 后退只回到行首，同一行多个引用时落错位置。普通分支一直传着，别在这里例外。
    const ok = p.jdt ? await openJdt(p.path, p.line, false, p.column) : await openAt(p.path, p.line, false, p.column);
    if (ok) navCommit(step);
    return ok;
  };
  goToNavRef.current = goToNav;

  /**
   * 历史跳转的唯一入口（队列见 `lib/navQueue`，L16：连点两下退两格，不吃格）。
   *
   * `{delta}` 是后退 / 前进，`{index}` 是历史列表的绝对下标——**必须分开**：
   * `goToHistory(1)` 的 1 是下标不是「前进一格」，混成一个数字参数会跳错地方。
   * 目标在**出队时**才求值，第二次拿到的才是已经落定的新游标。
   */
  const navGo = useRef(createNavQueue(async (req) => {
    const step = "delta" in req ? navLook(req.delta) : navLookAt(req.index);
    return step ? goToNavRef.current(step) : false;
  })).current;

  const goBack = () => navGo({ delta: -1 });

  const goForward = () => navGo({ delta: 1 });

  const pin = (path: string) => setTabs((ts) => pinTab(ts, path));

  const unifyEol = (path: string, eol: Eol) => setTabs((ts) => applyUnifiedEol(ts, path, eol));

  return {
    conflictPath,
    closingPath,
    splitPath: split.splitPath,
    saving,
    reveal,
    openFile,
    selectTab: (path: string) => { openSeq.current++; revealSeq.current++; setReveal(null); setActivePath(path); },
    saveFile,
    saveAsUtf8,
    reloadFile,
    closeTab,
    closeMany,
    openSplit: split.openSplit,
    closeSplit: split.closeSplit,
    reopenLast,
    pin,
    handleRenamed,
    handleDeleted,
    openProblem,
    openAt,
    openJdt,
    goBack,
    goForward,
    goToHistory: (index: number) => navGo({ index }),
    unifyEol,
    cancelClose: () => setClosingPath(null),
  };
}
