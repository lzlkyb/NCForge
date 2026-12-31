import type { ReactNode } from "react";
import { useFileSlot } from "./useFileSlot";
import { useWorkbenchDock } from "./WorkbenchDock";
import { OperationStatus } from "../ui/OperationStatus";
import { NoWorkspace } from "./NoWorkspace";

/** 尚未打开工程时的槽位内容（树一列提示 + 中间打开引导 + 状态栏）。 */
export function EmptyProjectSlots({
  recents,
  onOpen,
  output,
  servicesPanel,
}: {
  recents: string[];
  /** 失败时返回原因，由引导页贴在按钮下方。 */
  onOpen: (path: string) => Promise<string | null>;
  output: ReactNode;
  servicesPanel: boolean;
}) {
  const slot = useFileSlot();
  const activeTool = useWorkbenchDock()?.activeTool;
  return (
    <>
      {slot("tree", <div className="wb-no-project">尚未打开工程</div>)}
      {slot("editor", <NoWorkspace recents={recents} onOpen={onOpen} />)}
      {slot("status", (
        <footer className="wb-status">
          <span className="wb-status-path wb-no-project">尚未打开工程</span>
          <span className="wb-status-sp" /><OperationStatus compact/>
        </footer>
      ))}
      {slot("output", servicesPanel && (!activeTool || activeTool === "files") ? output : null)}
    </>
  );
}
