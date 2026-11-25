import { useCallback } from "react";
import { toast } from "../components/ui/toast";
import { friendlySvnError, keyOf, parseSvnError, svnCommit, svnResolve, svnRevert, svnUpdate, type CommitResult, type StatusResult, type UpdateResult } from "../lib/svn";
import { completeSvnDraft, getSvnDraft, markSvnUnknown, setSvnMessage } from "../lib/svnDraft";
import { isUnknownSvnCommitError, prepareSvnSubmit } from "../lib/svnSubmit";
import { getSession } from "../lib/workspaceSession";
import { trackOperation, waitForFileOperations } from "../lib/operations";
import { getSvnWriteAny, useSvnWriteAny, withSvnWriteLock } from "../lib/svnWrite";
import { invalidateBaselines } from "../lib/changedLinesStore";
import { isUnsaved } from "../lib/tabDirty";
import { requirementsForPaths } from "../lib/reqGroups";
import { getRequirements } from "../lib/requirements";
import { assertSvnTarget, groupBySvnRoot, SvnTargetGoneError } from "../lib/svnTargets";

type Busy = null | "commit" | "update" | "revert" | "resolve" | "auth";

export function svnUnsavedUpdateFiles(root: string) {
  const scope = keyOf(root).replace(/\/+$/, "") + "/";
  return getSession().tabs.filter(tab => keyOf(tab.path).startsWith(scope) && isUnsaved(tab));
}

export type SvnUpdateOutcome = { result: UpdateResult; conflicts?: string[] | null };

/**
 * 版本控制页的写操作（F8：多工程归属根）。
 *
 * 与 v2 之前的区别全在「操作目标是谁」：
 * - 提交/撤销按 `rootOf(path)` **分组执行**——SVN 不能跨工作副本一批提交，
 *   后端会整批拒绝，所以一组一次锁、一次预检、一次提交；
 * - 丢弃判据是「目标根还在导入清单内」（`assertSvnTarget`），不再看会话根与
 *   epoch：扫描覆盖全部工程、写命令目标根显式，切会话根不是丢弃理由；
 * - 面板只有一份，忙态看**任一根**（`useSvnWriteAny`）：提交 B 工程时会话根
 *   是 A，面板照样要锁。
 */
export function useSvnChanges({ setBusy, setAuth, refresh, onCommitted, onReverted, rootOf }: {
  setBusy: (busy: Busy) => void;
  setAuth: (auth: { open: boolean; error: string | null }) => void;
  refresh: (force?: boolean) => Promise<StatusResult | undefined>;
  onCommitted: (paths: readonly string[]) => void;
  onReverted: (paths: readonly string[]) => void;
  /** 路径 → 所属工程根（wc 根）。写操作按它分组。 */
  rootOf: (path: string) => string;
}) {
  const writeBusy = useSvnWriteAny();
  const handle = useCallback((error: unknown) => {
    if (parseSvnError(error).code === "auth") { setAuth({ open: true, error: null }); return; }
    toast(friendlySvnError(error), "error");
  }, [setAuth]);
  /**
   * 写后复核。目标根被移出导入清单时**静默收手**（用户主动移的，不是异常）；
   * 清单取不到或扫描失败照原样提示「但刷新未完成」。
   */
  const rescan = useCallback(async (roots: readonly string[], prefix: string) => {
    if (roots.length === 0) return undefined;
    try {
      for (const root of roots) {
        try { await assertSvnTarget(root); }
        catch (error) {
          if (error instanceof SvnTargetGoneError) return undefined;
          throw error;
        }
      }
      // 写操作之后一律全量：更新/提交/撤销改的是盘上的真实状态，靠脏模块省几秒，
      // 一旦 watcher 漏标就是「界面说已提交、实际没动」。
      const scanned = await refresh(true);
      if (!scanned) throw new Error("扫描结果未返回");
      // commit / update / revert / resolve 都会改 BASE：清掉基线缓存，
      // 让当前挂载的编辑器按需重取，色条立刻归零（P0-3）。不清的话直到重启都在误报。
      invalidateBaselines();
      return scanned;
    } catch (error) {
      toast(`${prefix}，但刷新未完成：${friendlySvnError(error)}。请刷新清单核对。`, "warning");
      return undefined;
    }
  }, [refresh]);

  const doCommit = useCallback(async (message: string, paths: string[]): Promise<CommitResult | null> => {
    const text = message.trim();
    const groups = groupBySvnRoot(paths, rootOf).map(group => ({ root: group.root, paths: [...new Map(group.paths.map(path => [keyOf(path), path])).values()] }));
    if (!text || groups.length === 0) return null;
    // 任一组还挂着「上次结果待确认」就整体停：那组提交可能已经成功，不能再发一批
    for (const group of groups) {
      if (getSvnDraft(group.root).unknown) { toast("上次提交结果尚未确认，请先核实服务器历史", "warning"); return null; }
    }
    const done: { root: string; paths: string[]; result: CommitResult }[] = [];
    /** 已成功的组收尾：草稿完成与清单刷新必须跟上，不能随失败组一起吞掉。 */
    const finish = async () => {
      if (!done.length) return;
      const sent = done.flatMap(entry => entry.paths);
      try { onCommitted(sent); } catch (error) { console.warn("[svn] commit UI callback failed", error); }
      const prefix = done.length === 1 ? `r${done[0].result.revision} 已提交` : `${done.length} 个工程已提交`;
      await rescan(done.map(entry => entry.root), prefix);
    };
    try {
      for (const group of groups) {
        // 说明只写在会话根草稿里，而预检要比对**每个组根自己的**草稿：先复制过去，
        // 否则「提交说明或所选文件已变化」必挂。
        setSvnMessage(group.root, text);
        const snapshot = { message: text, paths: group.paths };
        const result = await withSvnWriteLock(group.root, "commit", async guard => {
          setBusy("commit");
          return trackOperation<CommitResult | null>({ key: `svn.commit:${group.root}`, label: "提交 SVN 改动", scope: group.root, page: "svn", phase: "检查本次提交范围与未保存内容", errorDetail: error => getSvnDraft(group.root).unknown ? "提交结果待确认，请核实服务器历史，确认前不要重试提交" : friendlySvnError(error) }, async operation => {
            const prepared = await prepareSvnSubmit(group.root, snapshot, operation);
            if (!prepared) return null;
            const requirements = requirementsForPaths(getRequirements().view, prepared.paths);
            operation.update({ phase: "提交选中文件，等待服务器确认" });
            let result: CommitResult;
            try { result = await svnCommit(prepared.paths, prepared.message, group.root, guard); }
            catch (error) {
              if (isUnknownSvnCommitError(error)) markSvnUnknown(group.root, prepared, friendlySvnError(error));
              throw error;
            }
            completeSvnDraft(group.root, prepared, result, requirements);
            toast(`服务器已确认 r${result.revision}，提交 ${prepared.paths.length} 个文件`, "success");
            operation.update({ phase: `服务器已确认 r${result.revision}，刷新工作副本状态` });
            return result;
          }, result => ({ state: result ? "success" : "cancelled", detail: result ? `服务器已确认提交 r${result.revision}` : "已取消提交，草稿保留" }));
        });
        // 用户在保存确认框取消：整批停，已成功的组照常收尾
        if (!result) { await finish(); return null; }
        done.push({ root: group.root, paths: group.paths, result });
      }
    } catch (error) {
      await finish();
      const failedRoot = groups[done.length]?.root ?? "";
      if (failedRoot && getSvnDraft(failedRoot).unknown) toast("提交结果待确认。请查看服务器历史，核实后再解除待确认状态。", "warning");
      else handle(error);
      return done.length ? done[done.length - 1].result : null;
    } finally {
      if (!getSvnWriteAny()) setBusy(null);
    }
    await finish();
    return done.length ? done[done.length - 1].result : null;
  }, [setBusy, onCommitted, rescan, handle, rootOf]);

  const doUpdate = useCallback(async (revision?: number, report?: (outcome: SvnUpdateOutcome) => void) => {
    // 更新的是面板那一份工作副本（会话根）；目标根仍要在导入清单里
    const actionRoot = getSession().root ?? "";
    try {
      await withSvnWriteLock(actionRoot, "update", async guard => {
        setBusy("update"); await waitForFileOperations(); await assertSvnTarget(actionRoot);
        const unsaved = svnUnsavedUpdateFiles(actionRoot);
        if (unsaved.length) throw new Error(`工作副本有 ${unsaved.length} 个未保存文件（${unsaved[0].name}），请先保存这些编辑，再更新。`);
        const result = await svnUpdate(actionRoot, revision, guard);
        report?.({ result });
        const scanned = await rescan([actionRoot], `已更新到 r${result.revision}`);
        const conflictPaths = scanned?.changes.groups.flatMap(group => group.items).filter(item => item.letter === "C").map(item => item.path) ?? null;
        report?.({ result, conflicts: conflictPaths });
        if (!scanned) return;
        const conflicts = conflictPaths?.length ?? 0;
        toast(`已更新到 r${result.revision}${conflicts ? `，${conflicts} 个文件有冲突待处理` : "，工作副本状态已核对"}`, conflicts ? "warning" : "success");
      });
    } catch (error) { handle(error); }
    finally { if (!getSvnWriteAny()) setBusy(null); }
  }, [setBusy, rescan, handle]);

  const doRevert = useCallback(async (paths: string[], recursive: boolean) => {
    // 一批撤销可能横跨多个工作副本：按根分组，各锁各的、各备份各的
    const groups = groupBySvnRoot(paths, rootOf);
    if (groups.length === 0) return;
    try {
      let count = 0;
      const backupDirs: string[] = [];
      for (const group of groups) {
        await withSvnWriteLock(group.root, "revert", async guard => {
          setBusy("revert"); await waitForFileOperations(); await assertSvnTarget(group.root);
          const result = await svnRevert([...group.paths], recursive, group.root, guard);
          count += result.count; backupDirs.push(...result.backupDirs);
        });
      }
      // 备份目录按各自的根给（见后端 RevertResult）
      toast(backupDirs.length > 0 ? `已撤销 ${count} 处改动，备份在 ${backupDirs.join("、")}` : `已撤销 ${count} 处改动`, "success");
      onReverted(paths);
      await rescan(groups.map(group => group.root), "本地改动已撤销");
    } catch (error) { handle(error); }
    finally { if (!getSvnWriteAny()) setBusy(null); }
  }, [setBusy, onReverted, rescan, handle, rootOf]);

  const doResolve = useCallback(async (path: string, choice: "mine" | "theirs" | "base") => {
    // 冲突文件属于哪个工程就锁哪个工程、写哪个工程的草稿
    const actionRoot = rootOf(path);
    try {
      await withSvnWriteLock(actionRoot, "resolve", async guard => {
        setBusy("resolve"); await waitForFileOperations(); await assertSvnTarget(actionRoot);
        const result = await svnResolve(path, choice, actionRoot, guard);
        toast(result.backupDir ? `冲突已解决，另一版备份在 ${result.backupDir}。请重新编译这个类` : "冲突已解决，请重新编译这个类", "success");
        onReverted([path]);
        await rescan([actionRoot], "冲突处理已完成");
      });
    } catch (error) { handle(error); }
    finally { if (!getSvnWriteAny()) setBusy(null); }
  }, [setBusy, onReverted, rescan, handle, rootOf]);

  return { doUpdate, doCommit, doRevert, doResolve, writeBusy };
}
