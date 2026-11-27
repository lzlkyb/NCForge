import { useOperations } from "../../lib/operations";
import { setPackageView, toggleRevealOnOpen, usePackageView, useRevealMode } from "../../lib/treeViewPrefs";
import { TreeViewOptions } from "./TreeViewOptions";
import { Icon } from "../ui/icon";
import { Menu, MenuItem } from "../ui/Menu";
import { treeFilterFor, useTreeFilter } from "../../lib/treeFilter";
import { openImportDialog } from "../../lib/projectImport";
import "../../reading-tools.css";

/**
 * 工程切换与全文搜索使用顶栏统一入口。
 */
export function TreeHeader({
  root,
  projectCount = 1,
  canCollapse,
  onCollapseAll,
  onCreateFile,
  onCreateDir,
}: {
  root: string;
  /**
   * 树顶工程行数（工作区口径 = 显示集合）。v2 无「当前工程」身份：说明行恒显
   * （含 1 个工程），声称集合里每个工程都可编译 / 可看 SVN。
   */
  projectCount?: number;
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
          <button type="button" className="wb-icon-btn" aria-label="导入或管理工程" title="导入 / 管理工程：同工作区的工程可一并显示"
            disabled={switching} onClick={() => openImportDialog()}><Icon name="folderPlus" size={16} /></button>
          <Menu portal width="w-72" trigger={(open, toggle) => <button type="button" className="wb-icon-btn" aria-label="更多资源操作" title="资源树设置与新建" disabled={switching} aria-haspopup="menu" aria-expanded={open} onClick={toggle}><Icon name="more" size={16} /></button>}>
            {close => <>
              <MenuItem label="新建文件" icon="filePlus" onClick={() => { close(); onCreateFile(); }} />
              <MenuItem label="新建文件夹" icon="folderPlus" onClick={() => { close(); onCreateDir(); }} />
              <div className="wb-menu-separator" role="separator" />
              {/* v2：用户主动导入、零自动——候选只是提示，点进来的才进清单 */}
              <MenuItem label="导入工程…" icon="folderPlus" onClick={() => { close(); openImportDialog(); }} />
              <div className="wb-menu-separator" role="separator" />
              <p className="wb-menu-caption">视图设置</p>
              <TreeViewOptions root={root} onClose={close} />
            </>}
          </Menu>
        </div>
      </div>
      {/* v2：没有任何工程拥有「当前」身份——编译按焦点文件所属工程走，SVN 按各工程
          各自 wc 走，显示集合里每个工程都同等可用。
          只有一个工程时明说「怎么变成多个」：这是用户最容易卡住的地方
          （入口在右上角文件夹图标，不是文件树里右键）。 */}
      <div className="wb-tree-scope">
        {projectCount > 1
          ? `共 ${projectCount} 个工程 · 均可编译 / 查看 SVN`
          : "只显示 1 个工程 · 点右上角文件夹图标可显示同工作区的其它工程"}
      </div>
    </>
  );
}
