import { askUnsavedFiles } from "./dbConfirm";
import { getSession, setSession } from "./workspaceSession";
import { isUnsaved } from "./tabDirty";
import { waitForFileOperations, type OperationHandle } from "./operations";
import { keyOf, svnStatus } from "./svn";
import { getSvnDraft, isSvnCommittable, isSvnPicked, type SvnCommitSnapshot } from "./svnDraft";
import { checkProjectPreflight } from "./projectPreflight";
import { assertSvnTarget } from "./svnTargets";

/** 网络响应丢失不等于服务器没提交：先核实历史，绝不自动重放。 */
export function isUnknownSvnCommitError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  if (/^(auth|conflict|wc)\|/i.test(text)) return false;
  return /^(timeout|unknown)\|/i.test(text) || /E175002|E170013|E170004|connection.*(reset|closed)|unexpected.*eof|broken pipe|桥.*(退出|断开)|响应.*(丢失|超时)/i.test(text);
}

/**
 * 提交预检。`root` = 本次提交的**目标工程根**（不是会话根）：多工程下一批提交
 * 按归属根拆成多组，每组各过一次预检（F8）。
 *
 * 丢弃判据是「该根还在导入清单内」（`assertSvnTarget`）：v2 之前比的是会话根
 * 加 epoch，切走工程就让在途提交作废——多工程下扫描覆盖全部工程、写命令目标根
 * 显式，切会话根不再是丢弃理由。
 */
export async function prepareSvnSubmit(root: string, snapshot: SvnCommitSnapshot, handle: OperationHandle): Promise<SvnCommitSnapshot | null> {
  handle.update({ phase: "等待已有文件保存，核对编辑器修改" });
  await waitForFileOperations();
  await assertSvnTarget(root);
  const keys = new Set(snapshot.paths.map(keyOf));
  const dirty = () => getSession().tabs.filter(tab => keys.has(keyOf(tab.path)) && isUnsaved(tab));
  const targets = dirty();
  let allowDirtyDisk = false;
  if (targets.length > 0) {
    const choice = await askUnsavedFiles(targets.map(tab => ({ path: tab.path, name: tab.name, preview: !!tab.preview })), async onProgress => {
      const [{ saveOne }, { applySaved }] = await Promise.all([import("./fileSave"), import("./tabSession")]);
      const failed: { path: string; name: string; reason: string }[] = [];
      for (let i = 0; i < targets.length; i += 1) {
        await assertSvnTarget(root);
        const target = targets[i];
        handle.update({ phase: `保存选中文件 ${i + 1} / ${targets.length}`, progress: { done: i, total: targets.length } });
        const tab = getSession().tabs.find(t => keyOf(t.path) === keyOf(target.path));
        onProgress(i + 1, targets.length);
        if (!tab || !isUnsaved(tab)) continue;
        try {
          const result = await saveOne(tab);
          await assertSvnTarget(root);
          setSession({ tabs: tabs => applySaved(tabs, tab.path, result) });
        } catch (error) {
          failed.push({ path: tab.path, name: tab.name, reason: error instanceof Error ? error.message : String(error) });
        }
      }
      return failed;
    }, "提交选中文件", true, "svn");
    await assertSvnTarget(root);
    if (choice === "cancel") return null;
    allowDirtyDisk = choice === "discard";
    if (!allowDirtyDisk && dirty().length > 0) throw new Error("选中文件在保存期间又有修改，请先保存再提交");
  }
  handle.update({ phase: "重新核对本次文件与冲突状态", progress: undefined });
  // 全量：这一份清单直接决定「哪些文件会被提交」。增量靠的是 watcher 的脏集合，
  // 那里漏一次就是漏提交一个文件，几秒钟不值得赌。
  const status = await svnStatus(true);
  await assertSvnTarget(root);
  const current = status.changes.groups.flatMap(group => group.items);
  const byKey = new Map(current.map(item => [keyOf(item.path), item]));
  const invalid = snapshot.paths.filter(path => !byKey.has(keyOf(path)) || !isSvnCommittable(byKey.get(keyOf(path))!));
  if (invalid.length > 0) throw new Error(`${invalid.length} 个选中文件已消失、发生冲突或不可提交，请刷新清单后重新选择`);
  handle.update({ phase: "检查选中文件的 Java 错误与冲突标记" });
  await checkProjectPreflight(snapshot.paths.filter(path=>byKey.get(keyOf(path))?.letter!=="D"));
  await assertSvnTarget(root);
  if (!allowDirtyDisk && dirty().length > 0) throw new Error("预检期间选中文件又有未保存修改，本次提交已停止");
  const draft = getSvnDraft(root);
  if (draft.unknown) throw new Error("上次提交结果尚未确认，请先核实服务器历史");
  if (draft.initialized && (draft.message.trim() !== snapshot.message || snapshot.paths.some(path => !isSvnPicked(draft.picked,path)))) {
    throw new Error("提交说明或所选文件已变化，本次提交已停止，请重新确认");
  }
  return { message: snapshot.message, paths: snapshot.paths.map(path => byKey.get(keyOf(path))!.path) };
}
