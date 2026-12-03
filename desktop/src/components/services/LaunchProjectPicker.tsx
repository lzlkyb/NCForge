import { useQuery } from "@tanstack/react-query";
import { linkedProjects } from "../../lib/linkedProjects";
import { resolvableProjects, workspaceProjects } from "../../lib/treeProjects";
import { projectLabelOf } from "../../lib/launchConfigs";

/**
 * 「这一把以哪个工程启动」——Eclipse 启动配置里那个 **Project** 字段。
 *
 * 为什么必须有它：`server_start` / `client_start` 以前硬取会话根，而会话根
 * （本机 = `newar`）的 `.classpath` 一条工程引用都没有 ⇒ 依赖闭包恒等于它自己，
 * `pm` / `EyePortal` 的类永远在 classpath 外。选成 `EyePortal` 闭包才是三行。
 *
 * 三条判据都来自读 `.launch` 原文：
 * 1. `Project` 是显式单选，没有「不选」这一档 ⇒ 默认项显示 `（当前工程）newar`，
 *    背后仍是 `null`（跟随会话根），行为和以前一样、说法对得上；
 * 2. **名字不可信**：`newar_JStarterpx` 的 `PROJECT_ATTR` 其实是 `EyePortal`。
 *    所以这里只认目录与路径，绝不按配置名推工程；
 * 3. 服务端与客户端各自独立选（`pm_Server` 与 `EyePortal_JStarter` 并存）。
 *
 * 依赖工程在预览里是只读的：在这里取消勾选等于改 `.classpath` 语义，
 * 覆盖表才是那个旋钮。
 */
export function LaunchProjectPicker({
  label,
  value,
  sessionRoot,
  onChange,
}: {
  /** 行首标签（服务抽屉与客户端抽屉各一份）。 */
  label: string;
  /** 显式指定的工程根；`null` = 跟随会话根。 */
  value: string | null;
  sessionRoot: string | null | undefined;
  onChange: (root: string | null) => void;
}) {
  const candidates = useQuery({
    queryKey: ["launch-project-candidates", sessionRoot],
    // 口径与文件树、白名单同一份（`workspace_projects::merge`：闭包 + 导入清单 +
    // 主工程兜底），不自己扫目录——扫目录会把没导入的工程也列出来，选了又被后端拒
    queryFn: async () => resolvableProjects(await workspaceProjects().catch(() => [])),
    staleTime: 30_000,
    retry: false,
  });
  const effective = value ?? sessionRoot ?? null;
  const graph = useQuery({
    queryKey: ["launch-project-closure", effective],
    queryFn: () => linkedProjects(effective ?? undefined),
    enabled: !!effective,
    staleTime: 15_000,
    retry: false,
  });

  const current = projectLabelOf(sessionRoot) ?? "未选择工程";
  // 路径比对必须归一：后端给的是 `C:\work\aier\newar`，而 `.classpath` 里可能写成
  // `c:/work/aier/newar/`。不归一就会出现「下拉里多出一个和默认项同名的工程」。
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const list = (candidates.data ?? []).filter(
    (p) => p.root && norm(p.root) !== norm(sessionRoot ?? ""),
  );
  const closure = (graph.data?.projects ?? []).filter((p) => p.root);
  const inClosure = new Set(closure.map((p) => norm(p.root!)));
  // 静默丢类正是上一轮 19 个 ClassNotFoundException 的成因：本次闭包不含哪些工程，说出来。
  // 闭包第一条恒是主工程自己，所以直接用 inClosure 判即可。
  const excluded = (candidates.data ?? []).filter(
    (p) => p.root && !inClosure.has(norm(p.root)),
  );
  const noClasspath = (graph.data?.notes ?? []).filter((n) => n.includes(".classpath"));

  return (
    <div className="py-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="shrink-0 text-muted-foreground">{label}</span>
        <select
          className="h-[var(--h-control)] min-w-0 max-w-[240px] flex-1 rounded-[var(--r-control)] border border-border bg-transparent px-2 text-xs text-foreground"
          value={value ?? ""}
          onChange={(event) => onChange(event.target.value || null)}
          aria-label={`${label}启动工程`}
        >
          <option value="">（当前工程）{current}</option>
          {list.map((p) => (
            <option key={p.root!} value={p.root!}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      {value && (
        <p className="pt-1 text-xs text-muted-foreground">
          启动的是 {projectLabelOf(value)} 的类路径；配置存在工作区的 .ncforge 里，与选哪个工程无关。
        </p>
      )}
      {closure.length > 0 && (
        <p className="pt-1 text-xs text-muted-foreground" title="顺序来自 .classpath 的 exported 传递">
          依赖闭包 {closure.map((p) => p.name).join(" → ")}（{closure.length} 个工程，
          {closure.reduce((n, p) => n + p.classDirs.length, 0)} 个输出目录）
        </p>
      )}
      {excluded.length > 0 && (
        <p className="pt-1 text-xs text-warning-ink">
          本次闭包不含：{[...new Set(excluded.map((p) => p.name))].join("、")}
          。一条启动只能挂一条依赖闭包，要它们的类请改选那个工程。
        </p>
      )}
      {noClasspath.length > 0 && (
        <p className="pt-1 text-xs text-muted-foreground">{noClasspath.join("；")}</p>
      )}
    </div>
  );
}
