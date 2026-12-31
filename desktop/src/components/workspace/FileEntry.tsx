import { lazy, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getSession, setSession, useWorkspaceSelector } from "../../lib/workspaceSession";
import { getWorkspace } from "../../lib/workspace";
import { getRecentRoots } from "../../lib/recentRoots";
import { useWorkspacePicker } from "../../hooks/useWorkspacePicker";
import { toast } from "../ui/toast";
import { EmptyProjectSlots } from "./EmptyProjectSlots";
import { WorkspaceSkeleton } from "./WorkspaceSkeleton";
import "../../workspace.css";
import "../../workspace-consolidation.css";

const FilesTab = lazy(() => import("../tabs/FilesTab").then((m) => ({ default: m.FilesTab })));

function Welcome() {
  const client = useQueryClient();
  const applyRoot = async (path: string) => {
    // 切换流程会引入模型清理逻辑，只在用户实际选择目录时加载。
    try {
      const { createRootSwitch } = await import("../../hooks/useProjectSwitch");
      return await createRootSwitch(client, root => setSession({ root }))(path);
    } catch (error) {
      const message = "无法打开工程：" + String(error);
      toast(message, "error");
      return message;
    }
  };
  useWorkspacePicker({ root: null, applyRoot });
  return <EmptyProjectSlots recents={getRecentRoots()} onOpen={applyRoot} output={null} servicesPanel={false} />;
}

export default function FileEntry({ activeTool = "files" }: { activeTool?: string }) {
  const root = useWorkspaceSelector(s => s.root);
  const service = useWorkspaceSelector(s => s.panelOpen && s.panelTab === "svc");
  // 用户关掉服务面板后保留会话及其未结束的操作，不切回轻量入口。
  const loaded = useRef(false);
  if (root || service) loaded.current = true;
  useEffect(() => {
    if (getSession().root !== undefined) return;
    // 迟到的启动请求不能覆盖用户刚选中的工程。
    void getWorkspace().catch(() => null).then(value => {
      if (getSession().root === undefined) setSession({ root: value });
    });
  }, []);
  if (loaded.current) return <FilesTab activeTool={activeTool} />;
  return root === undefined ? <WorkspaceSkeleton page="files" /> : <Welcome />;
}
