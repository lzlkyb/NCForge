import { SearchTab } from "../tabs/SearchTab";
import { useTreeProjects } from "../../hooks/useTreeProjects";
import { useWorkspaceSelector } from "../../lib/workspaceSession";
import { requestSearchOpen } from "../../lib/searchOpenRequest";

export function PaletteWorkspaceSearch({ onExecute }: { onExecute: () => void }) {
  const root = useWorkspaceSelector(session => session.root);
  // 工作区清单（Eclipse Package Explorer 口径）：v4 起「全部工程」范围与树顶
  // 显示的是同一批工程——newar 的 .classpath 闭包里只有它自己，用闭包会让
  // 芯片写着 8 个、实际只搜 1 个。闭包口径留给「工程关联」页与「参与编译」计数。
  const { workspaceProjects } = useTreeProjects(root ?? null);
  return <SearchTab embedded projects={workspaceProjects}
    onOpenLibraryFile={hit => { onExecute(); requestSearchOpen({ kind: "library", hit }); }}
    onOpenFile={(path, line, column) => { onExecute(); requestSearchOpen({ kind: "file", path, line, column }); }}
    onOpenJarClass={(jar, className) => { onExecute(); requestSearchOpen({ kind: "jar", jar, className, line: 1, source: false }); }}
    onOpenSrcNote={(jar, className, line) => { onExecute(); requestSearchOpen({ kind: "jar", jar, className, line, source: true }); }} />;
}
