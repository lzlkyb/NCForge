import { baseName } from "../../lib/workspace";
import { useOperations } from "../../lib/operations";
import { setPackageView, toggleRevealOnOpen, usePackageView, useRevealMode } from "../../lib/treeViewPrefs";
import { TreeViewOptions } from "./TreeViewOptions";
import { Icon } from "../ui/icon";
import { Menu, MenuItem } from "../ui/Menu";
import { treeFilterFor, useTreeFilter } from "../../lib/treeFilter";
import "../../reading-tools.css";

/**
 * 工程切换与全文搜索使用顶栏统一入口。
 */
export function TreeHeader({
  root,
  projectCount = 1,
  compiledCount = 0,
  canCollapse,
  onCollapseAll,
  onCreateFile,
  onCreateDir,
}: {
  root: string;
  /** 树顶工程行数（工作区口径，Eclipse Package Explorer）。>1 时在标题下说明范围。 */
  projectCount?: number;
  /** 参与编译的工程数（依赖闭包里能解析出根的条目数）。0 = 闭包没读出来，不摆这段。 */
  compiledCount?: number;
  canCollapse: boolean;
  onCollapseAll: () => void;
  onCreateFile: () => void;
  onCreateDir: () => void;
}) {
  const packageView = usePackageView();
  const revealMode = useRevealMode();
  const reveal = revealMode !== "off";
  const tasks = useOperations();
  const switching = tasks.some((o) => o.key === "workspace.switch" && !o.endedAt);
  const filter = useTreeFilter(root);
  const revealTitle = revealMode === "off"
    ? "自动定位已关闭，点击开启：打开文件时在资源树中展开并选中"
    : revealMode === "select"
      ? "自动定位已开启：只选中、不滚动；点击关闭，三档在「视图设置」里"
      : "自动定位已开启：打开文件时展开并定位、滚动到可见位置；点击关闭，三档在「视图设置」里";

  return (
    <>
      <div className="wb-pane-title wb-code-tree-title">
        <div className="wb-code-tree-heading">
          <span className="wb-code-tree-name" title={root}>
            <span className="wb-code-tree-full">{packageView ? "包资源管理器" : "资源管理器"}</span>
            <span className="wb-code-tree-short">资源</span>
          </span>
          <div className="wb-tree-view-switch" role="group" aria-label="资源树视图">
            <button type="button" aria-label="文件视图" aria-pressed={!packageView}
              title="文件视图：按磁盘目录展开（与资源管理器一致）"
              onClick={() => setPackageView(false)}>文件</button>
            <button type="button" aria-label="包视图" aria-pressed={packageView}
              title="包视图：源码根下按包组织，包名可平铺显示"
              onClick={() => setPackageView(true)}>包</button>
          </div>
        </div>
        <div className="wb-pane-acts">
          <button type="button" className="wb-icon-btn" aria-label="全部折叠" title="全部折叠"
            disabled={switching || !canCollapse} onClick={onCollapseAll}><Icon name="collapseAll" size={16} /></button>
          <button type="button" className="wb-icon-btn" aria-label="自动定位" aria-pressed={reveal}
            title={revealTitle}
            onClick={toggleRevealOnOpen}><Icon name="target" size={16} /></button>
          <button type="button" className="wb-icon-btn" aria-label="过滤资源树入口" title="过滤文件名和包名" aria-expanded={filter.open} aria-pressed={!!filter.text}
            onClick={() => treeFilterFor(root).set({ open: !filter.open, ...(!filter.open ? {} : { text: "" }) })}><Icon name="filter" size={16} /></button>
          <Menu portal width="w-72" trigger={(open, toggle) => <button type="button" className="wb-icon-btn" aria-label="更多资源操作" title="资源树设置与新建" disabled={switching} aria-haspopup="menu" aria-expanded={open} onClick={toggle}><Icon name="more" size={16} /></button>}>
            {close => <>
              <MenuItem label="新建文件" icon="filePlus" onClick={() => { close(); onCreateFile(); }} />
              <MenuItem label="新建文件夹" icon="folderPlus" onClick={() => { close(); onCreateDir(); }} />
              <div className="wb-menu-separator" role="separator" />
              <p className="wb-menu-caption">视图设置</p>
              <TreeViewOptions root={root} onClose={close} />
            </>}
          </Menu>
        </div>
      </div>
      {projectCount > 1 && (
        <div className="wb-tree-scope">
          编译 / SVN 范围 <b>{baseName(root) || root}</b> · 共 {projectCount} 个工程
          {compiledCount > 0 && <> · {compiledCount} 个参与编译</>}
        </div>
      )}
    </>
  );
}
