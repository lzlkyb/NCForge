import { Modal } from "../ui/Modal";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { useWorkspaceSelector } from "../../lib/workspaceSession";
import { closeImportDialog, memberKey } from "../../lib/projectImport";
import { useImportProjects } from "./useImportProjects";
import "./import-projects.css";

/**
 * 「导入工程」弹框（v2 起点；2026-11-27 改口径：**默认全量、可排除**）。
 *
 * 🔴 口径变更：v2 原本是「用户主动导入、零自动」，用户实际反馈「左侧树永远只有一行」
 * ——因为没人会想到去设置页点导入。现在与 Eclipse 对齐：工作区目录下所有含 `.project`
 * 的工程**默认全部显示**（后端 `workspace_projects::merge` 在清单为 `None` 时自动全扫），
 * 这个弹框的职责从「挑要哪些」变成「取消不要哪些」。
 *
 * 三块内容（方案 §2.2）：
 * 1. **候选区**：`workspace_candidates` 扫工作区目录里含 `.project` 的直接子目录；
 *    清单未编辑过时全部预选（全选 / 全不选一键切换）。
 * 2. **「浏览…」**：系统文件夹选择器，选任意目录做**链接导入**（允许工作区外，
 *    配置里记绝对路径）。链接导入的工程不在候选区，只出现在已导入列表里。
 * 3. **已导入列表**：当前 `project_members`（整表替换保存）。空态时主工程行
 *    锁定标「主工程」——那只是兜底显示语义，不是身份徽标（v2 无「当前工程」）。
 *
 * 保存是**全量替换**（`save_project_members`）：弹框里看到的清单就是落盘的清单，
 * 没有「增量补丁」这种第二语义。移除某个工程时若它还有打开的标签，toast 明示
 * 「移除后将不能保存」——白名单（`allowed_project_roots`）收紧后那些文件只读。
 *
 * 状态编排在 `useImportProjects`（2026-11-25 拆出：组件体量红线），这里只留 JSX。
 */
export function ImportProjectsDialog() {
  const primary = useWorkspaceSelector((s) => s.root);
  const {
    open,
    loading,
    loadError,
    saving,
    saveError,
    candidates,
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
  } = useImportProjects();

  return (
    <Modal
      open={open}
      onClose={closeImportDialog}
      className="imp-dialog modal-surface"
      ariaLabel="导入工程"
    >
      <div className="imp-panel">
        <div className="imp-head">
          <Icon name="folderPlus" size={16} />
          <h2>导入工程</h2>
          <span className="imp-hint">工作区里的工程默认全部显示；取消勾选的不出现在资源树（不碰磁盘）</span>
        </div>

        {loading ? (
          <div className="imp-body">
            <div className="imp-empty">正在读取候选工程…</div>
          </div>
        ) : loadError ? (
          <div className="imp-body">
            <div className="imp-empty">读取失败：{loadError}</div>
            <div>
              <Button size="sm" variant="outline" onClick={reload}>重试</Button>
            </div>
          </div>
        ) : (
          <div className="imp-body">
            <div className="imp-section">
              <div className="imp-caption">
                候选工程
                {workspaceDir && <code>（{workspaceDir}）</code>}
              </div>
              {candidates.length === 0 ? (
                <div className="imp-empty">工作区目录里没有找到工程（含 .project 的目录）。用「浏览…」可以链接任意目录。</div>
              ) : (
                candidates.map((c) => {
                  const imported = selectedKeys.has(memberKey(c.path));
                  return (
                    <button
                      key={memberKey(c.path)}
                      type="button"
                      className="imp-row"
                      data-imported={imported || undefined}
                      aria-pressed={imported}
                      onClick={() => toggleCandidate(c)}
                    >
                      <Icon name={imported ? "check" : "plus"} size={16} />
                      <span className="imp-row-name">{c.name}</span>
                      <span className="imp-row-path" title={c.path}>{c.path}</span>
                      {imported && <span className="imp-row-check"><Icon name="check" size={16} /></span>}
                    </button>
                  );
                })
              )}
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" className="h-7" onClick={() => void browse()}>
                  <Icon name="folderPlus" size={16} /> 浏览…
                </Button>
                {candidates.length > 0 && (
                  <>
                    <Button size="sm" variant="link" className="h-7" onClick={() => selectAll(true)}>
                      全选
                    </Button>
                    <Button size="sm" variant="link" className="h-7" onClick={() => selectAll(false)}>
                      全不选
                    </Button>
                  </>
                )}
              </div>
            </div>

            <div className="imp-section">
              <div className="imp-caption">已导入 {selected.length} 个工程</div>
              {selected.length === 0 ? (
                <>
                  <div className="imp-row" data-locked="true">
                    <Icon name="check" size={16} />
                    <span className="imp-row-name">{primary ? primary.split(/[\\/]+/).filter(Boolean).pop() ?? primary : "主工程"}</span>
                    <span className="imp-row-path" title={primary ?? ""}>{primary ?? ""}</span>
                    <span className="imp-row-tag">主工程</span>
                  </div>
                  <div className="imp-empty">未导入任何工程：资源树只显示主工程这一行（兜底，不是身份）。导入后各工程完全同构。</div>
                </>
              ) : (
                selected.map((m) => (
                  <div key={memberKey(m.path)} className="imp-row">
                    <Icon name="check" size={16} />
                    <span className="imp-row-name">{m.name}</span>
                    <span className="imp-row-path" title={m.path}>{m.path}</span>
                    <button
                      type="button"
                      className="imp-row-x"
                      aria-label={`移除 ${m.name}`}
                      title="移除导入（不碰磁盘）"
                      onClick={() => removeMember(m)}
                    >
                      <Icon name="close" size={16} />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        <div className="imp-foot">
          {saveError && <span className="imp-error">保存失败：{saveError}</span>}
          <span className="imp-sp" />
          <Button size="sm" variant="outline" onClick={closeImportDialog} disabled={saving}>
            取消
          </Button>
          <Button size="sm" disabled={!dirty || saving} isLoading={saving} loadingText="保存中…" onClick={() => void save()}>
            导入 {selected.length} 个工程
          </Button>
        </div>
      </div>
    </Modal>
  );
}
