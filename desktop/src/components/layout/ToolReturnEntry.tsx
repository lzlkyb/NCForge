import { useWorkspaceSelector } from "../../lib/workspaceSession";
import { returnFromService, toolReturnLabel, useToolReturn } from "../../lib/toolReturn";
import { Icon } from "../ui/icon";

export function ToolReturnEntry() {
  const flow = useToolReturn();
  const serviceVisible = useWorkspaceSelector(s => s.panelOpen && s.panelTab === "svc");
  if (flow.activeTool !== "logs" && flow.logExcursion) return <button type="button" className="ux-btn wb-tool-return" title="返回日志排查" aria-label="返回日志排查"
    onClick={() => window.dispatchEvent(new CustomEvent("ncforge-navigate", { detail: "logs" }))}><Icon name="arrowLeft" size={16} /><span>返回日志排查</span></button>;
  if (flow.activeTool === "files" && serviceVisible && flow.service) {
    const label = `返回${toolReturnLabel(flow.service)}`;
    return <button type="button" className="ux-btn wb-tool-return" title={label} aria-label={label}
      onClick={returnFromService}><Icon name="arrowLeft" size={16} /><span>{label}</span></button>;
  }
  return null;
}
