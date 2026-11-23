import { Icon } from "../ui/icon";
import { MenuItem } from "../ui/Menu";
import {
  toggleCompactPackages,
  usePackageView,
  toggleNcStructure,
  useCompactPackages,
  useNcStructure,
  toggleSvnAuthor,
  useSvnAuthor,
  setRevealMode,
  useRevealMode,
  type RevealMode,
} from "../../lib/treeViewPrefs";
import { toggleDirectSwitch, useDirectSwitch } from "../../lib/projectSwitchPref";
import { useNcComponents } from "../../hooks/useNcComponents";

const REVEAL_OPTIONS: { mode: RevealMode; label: string }[] = [
  { mode: "off", label: "关闭（不跟随）" },
  { mode: "select", label: "只选中，不滚动" },
  { mode: "selectScroll", label: "选中并滚动" },
];

/**
 * 文件树的低频视图选项；自动定位的高频开关在树标题栏，三档档位在这里。
 * 「压缩中间包」默认开：单链目录合成一行（对标 IDEA Compact Middle Packages / Eclipse Flat）。
 *
 * 「跨工程直接切换」默认**关**：跨工程打开会关掉全部标签、重启 jdt.ls，首次要点确认。
 * 与其他设置收在同一菜单，勾选状态明确展示这个隐式行为。
 *
 * 「NC 结构视图」默认**关**，且有两处不可用：
 * - 工程没在 `manifest.xml` 登记业务组件：它靠那张表判断哪些模块该摊平，点了也不会有变化；
 * - **包视图**：包视图已经把源码根平铺到工程根（`bill/src/public` 本来就是一行），
 *   `src` 这一层根本不存在，摊平无从谈起。
 * 都做置灰 + 说明，不做「点了没反应」。
 */
export function TreeViewOptions({ root, onClose }: { root?: string; onClose: () => void }) {
  const compact = useCompactPackages();
  const direct = useDirectSwitch();
  const packageView = usePackageView();
  const nc = useNcStructure();
  const svnAuthor = useSvnAuthor();
  const revealMode = useRevealMode();
  // 只看当前工作区这一份：别的工程有没有登记，不影响这里能不能用
  const { bcNames } = useNcComponents(root ? [root] : [], false);
  const ncReady = bcNames.size > 0;
  return (
    <>
      {packageView && <MenuItem label="显示 SVN 提交信息" checked={svnAuthor} trailing={svnAuthor ? <Icon name="check" size={16} /> : undefined}
        onClick={() => { toggleSvnAuthor(); onClose(); }} />}
      <MenuItem label="压缩中间包" checked={compact} trailing={compact ? <Icon name="check" size={16} /> : undefined}
        onClick={() => { toggleCompactPackages(); onClose(); }} />
      <MenuItem label="NC 结构视图" checked={nc && !packageView} disabled={!ncReady || packageView}
        trailing={nc && !packageView ? <Icon name="check" size={16} /> : undefined}
        onClick={() => { toggleNcStructure(); onClose(); }} />
      {packageView
        ? <p className="wb-tree-menu-note">包视图已把源码根平铺到工程根，不用再摊平 src</p>
        : !ncReady && <p className="wb-tree-menu-note">当前工程未登记 NC 业务组件</p>}
      <p className="wb-menu-caption">打开文件时自动定位</p>
      {REVEAL_OPTIONS.map(({ mode, label }) => (
        <MenuItem key={mode} label={label} checked={revealMode === mode}
          trailing={revealMode === mode ? <Icon name="check" size={16} /> : undefined}
          onClick={() => { setRevealMode(mode); onClose(); }} />
      ))}
      <p className="wb-tree-menu-note">「只选中」同步位置但不抢滚动；关闭后仍可在标签右键「在文件树中显示」。</p>
      <MenuItem label="跨工程直接切换" checked={direct} trailing={direct ? <Icon name="check" size={16} /> : undefined}
        onClick={() => { toggleDirectSwitch(); onClose(); }} />
      <p className="wb-tree-menu-note">跨工程切换会关闭当前标签并重建代码索引。</p>
    </>
  );
}
