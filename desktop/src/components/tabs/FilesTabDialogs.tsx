import { ConfirmDialog } from "../ui/ConfirmDialog";
import { GenerateDialog } from "../workspace/GenerateDialog";
import { RenameDialog } from "../workspace/RenameDialog";
import { BuildConfirm } from "../workspace/BuildConfirm";
import { baseName } from "../../lib/workspace";
import type { BuildMaintenance } from "../../hooks/useBuildMaintenance";

/**
 * 文件页的四个弹层：改名、生成代码、构建确认、关标签确认。
 *
 * 从 `FilesTab` 抽出来：页面接线已经贴着组件体量门禁，而弹层只是「把状态交给
 * 对话框组件」，和文件树 / 标签 / 编辑器的编排没有关系。
 *
 * v4 起没有「跨工程切换确认」了：点开任何显示工程里的文件都是同一条管道，
 * 不关标签、不切工作区、不弹框（「正在看哪个工程」看状态栏 owner chip）。
 */
export function FilesTabDialogs({
  activePath,
  closingPath,
  renameOpen,
  generateOpen,
  build,
  onCloseRename,
  onCloseGenerate,
  onCancelClose,
  onCloseTab,
}: {
  activePath: string | null;
  closingPath: string | null;
  renameOpen: boolean;
  generateOpen: boolean;
  build: BuildMaintenance;
  onCloseRename: () => void;
  onCloseGenerate: () => void;
  onCancelClose: () => void;
  onCloseTab: (path: string, force?: boolean) => void;
}) {
  return (
    <>
      <RenameDialog open={renameOpen} path={activePath} onClose={onCloseRename} />
      <GenerateDialog open={generateOpen} onClose={onCloseGenerate} />
      <BuildConfirm pending={build.pending} onCancel={build.cancel} onConfirm={build.confirm} />

      <ConfirmDialog
        open={closingPath !== null}
        title="放弃未保存的修改？"
        description={`${baseName(closingPath ?? "")} 有未保存的修改，关闭后将丢失。`}
        variant="destructive"
        confirmLabel="放弃并关闭"
        onCancel={onCancelClose}
        onConfirm={() => {
          if (closingPath) onCloseTab(closingPath, true);
          onCancelClose();
        }}
      />
    </>
  );
}
