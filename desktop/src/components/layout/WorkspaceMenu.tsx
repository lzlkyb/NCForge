import { useEffect, useRef } from "react";
import { getRecentRoots } from "../../lib/recentRoots";
import { setSideOpen } from "../../lib/layoutStore";
import { baseName } from "../../lib/workspace";
import { requestWorkspacePicker } from "../../lib/workspacePicker";
import { useWorkspaceSelector } from "../../lib/workspaceSession";
import { Menu, MenuItem } from "../ui/Menu";
import { Icon } from "../ui/icon";

export function WorkspaceMenu() {
  const root = useWorkspaceSelector((s) => s.root);
  const previousRoot = useRef(root);
  const pendingChoice = useRef<{ path?: string } | null>(null);
  useEffect(() => {
    const before = previousRoot.current;
    previousRoot.current = root;
    const choice = pendingChoice.current;
    if (before === root || !choice || !root) return;
    const shown = root.replace(/[\\/]+$/, "").toLowerCase();
    const wanted = choice.path?.replace(/[\\/]+$/, "").toLowerCase();
    pendingChoice.current = null;
    if (wanted && shown !== wanted && !shown.startsWith(`${wanted}\\`) && !shown.startsWith(`${wanted}/`)) return;
    window.dispatchEvent(new CustomEvent("ncforge-navigate", { detail: "files" }));
  }, [root]);
  const choose = (path?: string) => {
    if (path && path.toLowerCase() === root?.toLowerCase()) return;
    pendingChoice.current = { path };
    requestWorkspacePicker(path);
    setSideOpen(true);
  };
  return <Menu align="left" width="w-80" portal
    trigger={(open, toggle) => <button type="button" className="wb-workspace-pick" aria-label="选择工作区" aria-haspopup="menu" aria-expanded={open}
      title={root || "选择工作区"} onClick={toggle}>
      <Icon name="folder" size={16} /><span>{root ? baseName(root) || root : "选择工作区"}</span><Icon name="chevronDown" size={16} />
    </button>}>
    {(close) => <>
      <MenuItem label="打开其他工作区…" icon="folder" onClick={() => { close(); choose(); }} />
      {getRecentRoots().length > 0 && <div className="wb-menu-caption">最近工作区</div>}
      {getRecentRoots().map((path) => <MenuItem key={path}
        active={path.toLowerCase() === root?.toLowerCase()}
        label={<span className="wb-workspace-option"><span>{baseName(path) || path}</span><small title={path}>{path}</small></span>}
        onClick={() => { close(); choose(path); }} />)}
    </>}
  </Menu>;
}
