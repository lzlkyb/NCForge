import { useLayoutEffect, useRef, type RefObject } from "react";
import { treeRowId } from "../../lib/treeNav";

/**
 * 切换「文件 / 包」视图后保住当前位置。
 *
 * 两个视图是同一棵树换组织方式：当前文件在另一个视图里通常还在，只是层数变了
 * （源码根不再越级、包是平铺的）。不处理的话，切换像「刷新了一下」——文件滚出
 * 视野，且没有任何反馈。
 *
 * 规则：选中行在新视图里仍然存在 → 保持选中并把它带进视野；不存在 → 恢复该视图
 * 上次的滚动位置。切换**不触发自动定位**（那条路会抢滚动）。
 */
export function useTreeViewRestore(
  listRef: RefObject<HTMLElement | null>,
  packageView: boolean,
  selectedPath: string | null,
) {
  const saved = useRef({ files: 0, packages: 0 });
  const previous = useRef(packageView);

  useLayoutEffect(() => {
    if (previous.current === packageView) return;
    previous.current = packageView;
    const list = listRef.current;
    if (!list) return;
    const row = selectedPath ? document.getElementById(treeRowId(selectedPath)) : null;
    if (row) row.scrollIntoView({ block: "nearest" });
    else list.scrollTop = saved.current[packageView ? "packages" : "files"];
  }, [packageView, selectedPath, listRef]);

  // 滚动位置随时记：切换那一刻再读，DOM 已经是新视图的内容了。
  return () => {
    const list = listRef.current;
    if (list) saved.current[packageView ? "packages" : "files"] = list.scrollTop;
  };
}
