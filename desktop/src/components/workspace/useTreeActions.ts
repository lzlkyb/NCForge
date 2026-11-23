import { useTreeDelete } from "./useTreeDelete";
import { useTreeEdit } from "./useTreeEdit";
import { useTreeMenu } from "../../hooks/useTreeMenu";
import { useTreeNewJava } from "../../hooks/useTreeNewJava";
import type { NewEntryKind } from "../../lib/workspace";
import type { ProblemMark } from "../../lib/problemMarks";
import type { TreeDirState } from "../../lib/workspaceSession";

/**
 * 文件树的写操作集合：新建 / 改名 / 删除 / 右键菜单 / 新建 Java 类型。
 *
 * 从 `FileTree` 抽出来（组件体量门禁）：这几件事共用同一批依赖（工作区根、
 * 目录缓存、选中项、包索引失效），但彼此不互相调用。放在一起后 `FileTree`
 * 只剩下「把它们的返回值铺到界面上」，不再夹着五段各自的回调装配。
 */
export function useTreeActions({
  root,
  dirs,
  load,
  expand,
  depthOf,
  selected,
  setSelected,
  isEditable,
  openPaths,
  problemPaths,
  onOpen,
  onCompileModule,
  onCleanModule,
  onRebuildModule,
  onCreated,
  onRenamed,
  onDeleted,
  onEntryCreated,
}: {
  root: string;
  dirs: Record<string, TreeDirState>;
  load: (path: string) => Promise<void>;
  expand: (path: string) => void;
  depthOf: (path: string) => number;
  /** 当前选中项：从选中项新建，没有就建到工作区根下。 */
  selected: { path: string; isDir: boolean } | null;
  setSelected: (value: { path: string; isDir: boolean } | null) => void;
  isEditable: (path: string) => boolean;
  openPaths: string[];
  problemPaths: ReadonlyMap<string, ProblemMark>;
  onOpen: (path: string, pos?: { line: number; column: number }) => void;
  onCompileModule: (path: string) => void;
  onCleanModule?: (path: string, module: string) => void;
  onRebuildModule?: (path: string, module: string) => void;
  onCreated: (path: string) => void;
  onRenamed: (oldPath: string, newPath: string) => void;
  onDeleted: (paths: string[]) => void;
  /** 写成功后的附带动作（包视图里让索引失效）。 */
  onEntryCreated?: (path: string) => void;
}) {
  const edit = useTreeEdit({ root, dirs, load, expand, depthOf, onCreated, onRenamed, onEntryCreated, setSelected });
  const remove = useTreeDelete({ root, load, onDeleted, openPaths, setSelected });
  const newJava = useTreeNewJava({ root, load, expand, setSelected, onCreated, onEntryCreated });
  const { beginCreate } = edit;
  const menu = useTreeMenu({
    root,
    marks: problemPaths,
    isEditable,
    onOpen,
    onCompileModule,
    onCleanModule,
    onRebuildModule,
    beginCreate,
    onNewJavaType: newJava.openNewJava,
    beginRename: edit.beginRename,
    askDelete: remove.askDelete,
    load,
    setSelected,
  });
  const startCreate = (kind: NewEntryKind) =>
    beginCreate(selected && isEditable(selected.path) ? selected : { path: root, isDir: true }, kind);
  return { ...edit, ...remove, ...newJava, ...menu, startCreate };
}
