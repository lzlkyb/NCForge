import type { BmfEntry } from "./bmf";
import { projectBadgeOf, type LinkedProject, type ProjectBadge } from "./linkedProjects";
import { projectForPath } from "./treeProjects";
import { baseName, filePathKey } from "./workspace";

/**
 * 元数据左栏的分组（v2 多工程，方案 §2.2 / F6）。
 *
 * 分组键从「来源 / 模块」换成「**所属工程**」：后端索引范围已经和工作区清单对齐
 * （`bmf_cmds::roots()` 走 `workspace_projects::merge`），前端再按 `.classpath`
 * 闭包分一次组就会出现「树上 8 个工程、元数据 1 组」的对不上号。
 *
 * 纯函数：输入 entries + 工程清单 + 工作区根，输出有序分组。排序、徽标、未知
 * 归属的兜底都在这里，组件只负责渲染（MetaTree 体量小，但分组 + 排序 + 徽标
 * 三条逻辑混进去容易破 300 行门禁）。
 *
 * v2：**没有「范围工程」**——组序 = 传入的工程清单序（= 后端 merge 序 = 树顶行序，
 * 用户在两处看到的工程次序一致）；徽标与树顶工程行共用 `projectBadgeOf`
 * （两档：无 .classpath / 来路）。🔴 树顶与元数据两处必须共用同一个徽标函数——
 * 两边各写一份必然分叉（v4 踩过）。
 */

export interface MetaProjectGroup {
  /** 稳定键：工程根（未命中时用工作区根或空串）。折叠态按它记。 */
  key: string;
  name: string;
  /** 工程根；null = 清单里没这一项（未知归属的兜底组）。 */
  path: string | null;
  badge: ProjectBadge | null;
  entries: BmfEntry[];
}

/** 工作区根兜底组的名：清单里有就用清单里的名字，否则取目录名。 */
function rootGroupName(root: string | null, projects: LinkedProject[]): string {
  if (!root) return "工作区";
  const hit = projects.find((p) => p.root && filePathKey(p.root) === filePathKey(root));
  return hit?.name ?? baseName(root) ?? root;
}

/**
 * 按所属工程分组，顺序 = `projects` 的顺序（= 后端 merge 序 = 树顶行序）。
 *
 * 「0」的工程**照显示**（设计稿 §7）：不假装有数据，也不把空工程藏起来——
 * `db` 那组摆着 0，用户才知道「它不是没扫到，是真没有」。
 *
 * 未知归属（jar 内 / 库文件，或清单还没读出来）落进**工作区根兜底组**：v2 没有
 * 「范围」身份，它只是这些条目在加载 / 读失败那一瞬的落脚点，按需创建、不带徽标、
 * 不抢排序——单独开一个「未知」组只会让人以为丢了数据。
 */
export function metaProjectGroups(
  entries: BmfEntry[],
  projects: LinkedProject[],
  root: string | null,
): MetaProjectGroup[] {
  const rootKey = root ? filePathKey(root) : null;
  const groups: MetaProjectGroup[] = [];
  const index = new Map<string, MetaProjectGroup>();
  const ensure = (key: string, make: () => MetaProjectGroup): MetaProjectGroup => {
    const hit = index.get(key);
    if (hit) return hit;
    const made = make();
    index.set(key, made);
    groups.push(made);
    return made;
  };

  // ① 清单里的工程各占一组（含 0 条目的），顺序即清单序
  for (const p of projects) {
    if (!p.root) continue;
    const key = filePathKey(p.root);
    ensure(key, () => ({
      key,
      name: p.name,
      path: p.root,
      badge: projectBadgeOf(p),
      entries: [],
    }));
  }
  // ② 工作区根兜底组：清单里没有这个根（读失败 / 还在加载）时也得有个地方放条目。
  //    按需创建——加载中那一瞬不该闪一个空组出来。
  const rootGroup = () =>
    ensure(rootKey ?? "", () => ({
      key: rootKey ?? "",
      name: rootGroupName(root, projects),
      path: root,
      badge: null,
      entries: [],
    }));

  for (const entry of entries) {
    const owner = projectForPath(entry.path, projects);
    const hit = owner?.root ? index.get(filePathKey(owner.root)) : undefined;
    (hit ?? rootGroup()).entries.push(entry);
  }

  return groups.map((g) => ({
    ...g,
    entries: [...g.entries].sort((a, b) => a.name.localeCompare(b.name)),
  }));
}
