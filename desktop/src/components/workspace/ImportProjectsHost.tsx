import { lazy, Suspense, useEffect, useState } from "react";
import { useImportDialog } from "../../lib/projectImport";

const ImportProjectsDialog = lazy(() =>
  import("./ImportProjectsDialog").then((m) => ({ default: m.ImportProjectsDialog })),
);

/**
 * 「导入工程」弹框宿主：首次打开才加载弹框代码（它还带着 import-projects.css
 * 与配置读取），之后保持挂载——关掉时 Modal 要播退场动画，立刻卸载会「啪」地消失。
 *
 * 与 `LinkedDialogHost` 同一模式：入口在文件树深处（树顶「更多」菜单），
 * 挂载点在 App 最外层，元数据 / 设置页之后复用同一弹框时不必再挂一份。
 */
export function ImportProjectsHost() {
  const { open } = useImportDialog();
  const [everOpened, setEverOpened] = useState(false);

  useEffect(() => {
    if (open) setEverOpened(true);
  }, [open]);

  if (!everOpened) return null;
  return (
    <Suspense fallback={null}>
      <ImportProjectsDialog />
    </Suspense>
  );
}
