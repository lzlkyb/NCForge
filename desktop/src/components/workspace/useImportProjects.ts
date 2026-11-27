import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "../ui/toast";
import { getConfig, type ProjectMember } from "../../lib/appConfig";
import { isUnderPath } from "../../lib/treeProjects";
import { useWorkspaceSelector } from "../../lib/workspaceSession";
import { invalidateTreeProjects } from "../../hooks/useTreeProjects";
import { resetSvnTargetRoots } from "../../lib/svnTargets";
import {
  closeImportDialog,
  memberKey,
  pickProjectFolder,
  saveProjectMembers,
  useImportDialog,
  workspaceCandidates,
  type ProjectCandidate,
} from "../../lib/projectImport";

/**
 * 「导入工程」弹框的状态编排（2026-11-25 从 ImportProjectsDialog 拆出：组件体量红线）。
 *
 * 组件留 JSX，这里留「打开时装载 / 候选排序 / 草稿增删 / 全量保存」的全部状态与
 * 动作。行为与拆前逐字一致（弹框的测试原样通过）。
 *
 * 🔴 一次加载、一次保存各自合成**一个**状态对象（pending + error 是同一件事的两个面）：
 * 拆开写是 8 个 useState，正撞红线 8 的上限，再来一个状态就得再拆一次文件。
 */
export function useImportProjects() {
  const { open } = useImportDialog();
  const primary = useWorkspaceSelector((s) => s.root);
  const tabs = useWorkspaceSelector((s) => s.tabs);

  const [loadState, setLoadState] = useState<{ pending: boolean; error: string | null }>({
    pending: true,
    error: null,
  });
  const [saveState, setSaveState] = useState<{ saving: boolean; error: string | null }>({
    saving: false,
    error: null,
  });
  const [candidates, setCandidates] = useState<ProjectCandidate[]>([]);
  const [workspaceDir, setWorkspaceDir] = useState<string | null>(null);
  /** 清单草稿：顺序即用户导入顺序（后加的追加在后）。 */
  const [selected, setSelected] = useState<ProjectMember[]>([]);
  /** 打开时落盘的清单键序列：与草稿比出「有没有改过」，没改就不写盘。 */
  const [baseKeys, setBaseKeys] = useState<string[]>([]);

  const reload = useCallback(() => {
    let alive = true;
    setLoadState({ pending: true, error: null });
    setSaveState({ saving: false, error: null });
    void (async () => {
      try {
        // 候选与配置并行：两条命令互不依赖，串行要多等一次 IPC
        const [cands, cfg] = await Promise.all([workspaceCandidates(), getConfig()]);
        if (!alive) return;
        // 清单为 null = 自动模式（后端 `merge` 按工作区目录全量扫）。此时弹框必须
        // 把候选全部预选上，否则「树上 8 个、弹框说 0 个」当场自相矛盾。
        // 用户取消勾选并保存后，清单才变成显式的排除结果（落盘仍是全量替换）。
        const members: ProjectMember[] =
          cfg.project_members ?? cands.map((c) => ({ name: c.name, path: c.path }));
        setCandidates(cands);
        setWorkspaceDir(cfg.workspace_dir);
        setSelected(members);
        setBaseKeys(members.map((m) => memberKey(m.path)));
        setLoadState({ pending: false, error: null });
      } catch (e) {
        if (!alive) return;
        setLoadState({ pending: false, error: String(e) });
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    return reload();
  }, [open, reload]);

  const selectedKeys = useMemo(
    () => new Set(selected.map((m) => memberKey(m.path))),
    [selected],
  );
  const dirty = useMemo(() => {
    if (selected.length !== baseKeys.length) return true;
    return selected.some((m, i) => memberKey(m.path) !== baseKeys[i]);
  }, [selected, baseKeys]);

  /** 候选区排序：未导入在前（方案 §2.2），组内保持后端序（目录名、大小写不敏感）。 */
  const orderedCandidates = useMemo(() => {
    const fresh = candidates.filter((c) => !selectedKeys.has(memberKey(c.path)));
    const done = candidates.filter((c) => selectedKeys.has(memberKey(c.path)));
    return [...fresh, ...done];
  }, [candidates, selectedKeys]);

  const toggleCandidate = (c: ProjectCandidate) => {
    const key = memberKey(c.path);
    setSelected((prev) =>
      prev.some((m) => memberKey(m.path) === key)
        ? prev.filter((m) => memberKey(m.path) !== key)
        : [...prev, { name: c.name, path: c.path }],
    );
  };

  const removeMember = (m: ProjectMember) => {
    // 移除前数一下这个工程下还开着几个标签：白名单收紧后它们将不能保存。
    // 只是告知，不拦截——用户可能就是要移（方案 §2.1 的口径）。
    const openCount = tabs.filter((t) => isUnderPath(t.path, m.path)).length;
    if (openCount > 0) {
      toast(`还有 ${openCount} 个打开的标签，移除后将不能保存`, "warning");
    }
    setSelected((prev) => prev.filter((x) => memberKey(x.path) !== memberKey(m.path)));
  };

  const browse = async () => {
    const picked = await pickProjectFolder("选择要导入的工程目录", primary ?? undefined);
    if (!picked) return;
    if (selectedKeys.has(memberKey(picked))) {
      toast("这个工程已经在导入清单里", "warning");
      return;
    }
    // 名字取目录名：链接导入没有 `.project` 可读，用户认的是目录名
    const name = picked.split(/[\\/]+/).filter(Boolean).pop() ?? picked;
    setSelected((prev) => [...prev, { name, path: picked }]);
  };

  /**
   * 全选 / 全不选（对应 Eclipse Import 对话框的 Select All / Deselect All）。
   *
   * 只增删**候选区**里的工程；「浏览…」链接导入的工程不在候选区，全选时保留在尾部，
   * 全不选时一并清掉（用户点的就是「全不选」，留着才是意外）。
   */
  const selectAll = (on: boolean) => {
    if (!on) {
      setSelected([]);
      return;
    }
    setSelected((prev) => {
      const keep = prev.filter(
        (m) => !candidates.some((c) => memberKey(c.path) === memberKey(m.path)),
      );
      return [...candidates.map((c) => ({ name: c.name, path: c.path })), ...keep];
    });
  };

  const save = async () => {
    setSaveState({ saving: true, error: null });
    try {
      await saveProjectMembers(selected);
      // 树顶 / 元数据页 / 「全部工程」芯片数字都走 useTreeProjects 的 30s 缓存，
      // 不清就要等半分钟才见效（白名单与 SVN 后端读实时配置，无需失效）
      invalidateTreeProjects();
      // SVN 写操作的目标根判据也有一份 4s 缓存（svnTargets）：清单刚变，
      // 「移出后还能提交」的窗口不能靠它延续
      resetSvnTargetRoots();
      toast(selected.length > 0 ? `已导入 ${selected.length} 个工程` : "已清空导入清单", "success");
      closeImportDialog();
    } catch (e) {
      // 失败留在框里：清单没落盘，用户改个名字就能重试，不该被关在外面
      setSaveState({ saving: false, error: String(e) });
    } finally {
      // 只翻 pending，别把 catch 刚写下的 error 冲掉
      setSaveState((s) => ({ ...s, saving: false }));
    }
  };

  return {
    open,
    loading: loadState.pending,
    loadError: loadState.error,
    saving: saveState.saving,
    saveError: saveState.error,
    candidates: orderedCandidates,
    workspaceDir,
    selected,
    selectedKeys,
    dirty,
    reload,
    toggleCandidate,
    selectAll,
    removeMember,
    browse,
    save,
  };
}
