import type { BmfEntry } from "./bmf";
import { originLabel, type LinkedProject } from "./linkedProjects";
import { projectForPath } from "./treeProjects";
import { baseName, filePathKey } from "./workspace";

/**
 * 元数据左栏的分组（v4 多工程，设计稿 §7）。
 *
 * 分组键从「来源 / 模块」换成「**所属工程**」：后端索引范围已经和工作区清单对齐
 * （`bmf_cmds::roots()` 走 `workspace_projects::merge`），前端再按 `.classpath`
 * 闭包分一次组就会出现「树上 8 个工程、元数据 1 组」的对不上号。
 *
 * 纯函数：输入 entries + 工程清单 + 当前范围根，输出有序分组。排序、徽标、未知
 * 归属的兜底都在这里，组件只负责渲染（MetaTree 体量小，但分组 + 排序 + 徽标
 * 三条逻辑混进去容易破 300 行门禁）。
 */

/** 徽标档位：描边/底色在 index.css 的 `.wb-project-badge[data-tone]`（与工程行共用）。 */
export type MetaGroupTone = "ws" | "nocp" | "off";

export interface MetaGroupBadge {
  text: string;
  tone?: MetaGroupTone;
}

export interface MetaProjectGroup {
  /** 稳定键：工程根（未命中时用范围根或空串）。折叠态按它记。 */
  key: string;
  name: string;
  /** 工程根；null = 清单里没这一项（未知归属的兜底组）。 */
  path: string | null;
  /** 是不是编译 / SVN / 元数据范围工程：只有它带「范围」徽标。 */
  scope: boolean;
  badge: MetaGroupBadge | null;
  entries: BmfEntry[];
}

/**
 * 分组徽标：与工程行的 `badgeOf` **不是同一套规则**。
 *
 * 工程行那边「范围工程不带徽标」（同 Eclipse，普通工程行没有任何修饰）；
 * 元数据这边反过来——范围工程要带「范围」，否则四组摆在一起看不出哪组是当前
 * 范围，而元数据的新建 / 发布都只认范围工程。
 */
export function metaGroupBadge(p: LinkedProject | undefined, scope: boolean): MetaGroupBadge | null {
  if (scope) return { text: "范围" };
  if (!p) return null;
  if (p.disabled) return { text: "已停用", tone: "off" };
  if (!p.hasClasspath) return { text: "无 .classpath", tone: "nocp" };
  return { text: originLabel(p.origin), tone: p.origin === "workspace" ? "ws" : undefined };
}

/** 「当前工程」兜底组的名：清单里有就用清单里的名字，否则取目录名。 */
function scopeGroupName(root: string | null, projects: LinkedProject[]): string {
  if (!root) return "工作区";
  const hit = projects.find((p) => p.root && filePathKey(p.root) === filePathKey(root));
  return hit?.name ?? baseName(root) ?? root;
}

/**
 * 按所属工程分组，顺序 = 范围工程第一，其余跟 `projects` 的顺序（主工程强制第一，
 * 之后按目录名）——和树顶行同一套排列，用户在两处看到的工程次序一致。
 *
 * 「0」的工程**照显示**（设计稿 §7）：不假装有数据，也不把空工程藏起来——
 * `db` 那组摆着 0，用户才知道「它不是没扫到，是真没有」。
 *
 * 未知归属（jar 内 / 库文件）落进**范围工程组**：那些条目本来就属于当前工程，
 * 单独开一个「未知」组只会让人以为丢了数据。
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

  // ① 清单里的工程各占一组（含 0 条目的）
  for (const p of projects) {
    if (!p.root) continue;
    const key = filePathKey(p.root);
    ensure(key, () => ({
      key,
      name: p.name,
      path: p.root,
      scope: key === rootKey,
      badge: metaGroupBadge(p, key === rootKey),
      entries: [],
    }));
  }
  // ② 范围兜底组：清单里没有范围工程（读失败 / 还在加载）时也得有个地方放条目。
  //    按需创建——加载中那一瞬不该闪一个空组出来。
  const scopeGroup = () =>
    ensure(rootKey ?? "", () => ({
      key: rootKey ?? "",
      name: scopeGroupName(root, projects),
      path: root,
      scope: true,
      badge: metaGroupBadge(undefined, true),
      entries: [],
    }));

  for (const entry of entries) {
    const owner = projectForPath(entry.path, projects);
    const hit = owner?.root ? index.get(filePathKey(owner.root)) : undefined;
    (hit ?? scopeGroup()).entries.push(entry);
  }

  const scope = groups.find((g) => g.scope);
  const rest = groups.filter((g) => !g.scope);
  return [...(scope ? [scope] : []), ...rest].map((g) => ({
    ...g,
    entries: [...g.entries].sort((a, b) => a.name.localeCompare(b.name)),
  }));
}
