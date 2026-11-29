import { useTreeProjects } from "../../hooks/useTreeProjects";
import { projectBadgeOf } from "../../lib/linkedProjects";
import { openImportDialog } from "../../lib/projectImport";
import { useWorkspaceSelector } from "../../lib/workspaceSession";
import { Button } from "../ui/button";
import { Card } from "../ui/card";
import { Icon } from "../ui/icon";
import { SettingsRow } from "../ui/SettingsRow";
import "./workspace-projects.css";

/**
 * 「工作区工程」管理卡（v2：用户主动导入、零自动）。
 *
 * 设置页与元数据页共用这一个入口，开的都是同一个导入弹框——增删语义只有一份
 * （弹框内整表替换，`save_project_members`），卡本身只回答「现在清单里有什么、
 * 按什么顺序显示」：
 * - 行序 = 用户导入顺序（`project_members` 清单序），后导入的追加在后；
 * - 徽标与文件树工程行、元数据分组头共用 `projectBadgeOf`，不另造一套；
 * - 磁盘上找不到的工程（`root: null`）树顶同样不显示，这里过滤掉保持一致。
 *
 * v2 无「当前工程」身份：卡里没有任何一项是「当前」——编译 / SVN / 元数据按
 * 操作对象所属工程走，显示集合里每个工程同等可用。
 */
export function WorkspaceProjectsCard({ variant = "card" }: { variant?: "card" | "strip" }) {
  const root = useWorkspaceSelector((s) => s.root) ?? null;
  const { workspaceProjects, loading, error } = useTreeProjects(root);
  const rows = workspaceProjects.filter((p) => p.root);
  const count = rows.length;

  // 元数据页窄条：左栏地方金贵，只给「几个 + 入口」，清单在弹框里看。
  if (variant === "strip") {
    return (
      <div className="wsp-strip" role="group" aria-label="工作区工程">
        <Icon name="folderPlus" size={16} className="text-muted-foreground" />
        <span className="wsp-strip-label">工作区工程</span>
        <span className="wsp-strip-count">{loading && !count ? "…" : count}</span>
        <button type="button" className="wsp-strip-manage" onClick={openImportDialog}>管理…</button>
      </div>
    );
  }

  return (
    <Card className="flex flex-col gap-1 p-2">
      <SettingsRow
        id="workspace-projects"
        label="导入的工程"
        sub="资源树、搜索与元数据只显示这里的工程；顺序即显示顺序，后导入的追加在后。"
        info="只有清单里的工程是工作区成员：目录里有 .project 但没导入 = 不显示。移除只是删清单项，不碰磁盘。「管理」里可导入工作区候选或浏览任意目录；主工程是兜底行，不是身份。"
        valueText={`${count} 个工程`}
        keywords={["工程", "导入", "工作区", "项目", "多工程", "移除", "workspace", "project", "import"]}
        layout="stack"
        control={<>
          <div className="wsp-head">
            <span className="wsp-count">{loading && !count ? "…" : `${count} 个工程`}</span>
            <Button size="sm" variant="outline" onClick={openImportDialog}>
              <Icon name="folderPlus" size={16} />管理…
            </Button>
          </div>
          {error
            ? <p className="wsp-error" role="alert">工程清单读取失败，打开「管理」可重试。</p>
            : rows.length
              ? <ul className="wsp-list">
                  {rows.map((p) => {
                    const badge = projectBadgeOf(p);
                    return (
                      <li key={p.root ?? p.name} className="wsp-row">
                        <span className="wsp-row-name">{p.name}</span>
                        <span className="wsp-row-path" title={p.root ?? ""}>{p.root}</span>
                        <span className="wb-project-badge" data-tone={badge.tone}>{badge.text}</span>
                      </li>
                    );
                  })}
                </ul>
              : <p className="wsp-empty">{loading ? "正在读取工程清单…" : "清单里还没有工程，点「管理」导入。"}</p>}
        </>}
      />
    </Card>
  );
}
