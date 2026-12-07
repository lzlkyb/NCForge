import { baseName, dirName, filePathKey, joinPath, listDir, readFile, type DirItem } from "./workspace";
import { loadNcComponents } from "./ncManifest";
import { isUnderPath } from "./treeProjects";
import { visibleChildren, type HoistOpts, type TreeChild } from "./ncStructure";

export type PackageRoots = ReadonlyMap<string, readonly string[]>;
export interface PackageDir { relative: string; isPackage: boolean }
export type PackageIndex = PackageDir[] | null;
export type PackageIndexes = ReadonlyMap<string, PackageIndex>;
const indexedPath = (source: string, entry: PackageDir) => joinPath(source, entry.relative.replace(/\//g, "\\"));
export const isJavaSourceRoot = (path: string) => baseName(path).toLowerCase() !== "resources";

// Roots and package arrays are immutable snapshots. Weak keys let closed workspaces be collected.
// Build once per snapshot: walking path ancestors must not rescan hundreds of roots for EVERY row.
interface RootLookup {
  sources: Map<string, string>;
  owners: Map<string, readonly [string, readonly string[]]>;
  groupSources: Map<readonly string[], Map<string, string>>;
  containers: Map<readonly string[], Set<string>>;
}
const rootLookups = new WeakMap<PackageRoots, RootLookup>();
const lookupKey = (path: string) => filePathKey(path).replace(/\/+$/, "");
function ancestorValue<T>(values: ReadonlyMap<string, T>, path: string): T | undefined {
  let at = lookupKey(path);
  while (at) {
    const value = values.get(at);
    if (value !== undefined) return value;
    const slash = at.lastIndexOf("/");
    if (slash < 0) break;
    at = at.slice(0, slash);
  }
  return undefined;
}
function rootLookup(roots: PackageRoots) {
  let lookup = rootLookups.get(roots);
  if (lookup) return lookup;
  lookup = { sources: new Map(), owners: new Map(), groupSources: new Map(), containers: new Map() };
  for (const [project, group] of roots) {
    if (!lookup.owners.has(lookupKey(project))) lookup.owners.set(lookupKey(project), [project, group]);
    const sources = new Map<string, string>();
    const containers = new Set<string>();
    for (const source of group) {
      if (isJavaSourceRoot(source) && !lookup.sources.has(lookupKey(source))) lookup.sources.set(lookupKey(source), source);
      if (isJavaSourceRoot(source)) sources.set(lookupKey(source), source);
      let at = lookupKey(source);
      while (at) {
        containers.add(at);
        const slash = at.lastIndexOf("/");
        if (slash < 0) break;
        at = at.slice(0, slash);
      }
    }
    lookup.groupSources.set(group, sources);
    lookup.containers.set(group, containers);
  }
  rootLookups.set(roots, lookup);
  return lookup;
}

export function sourceForPath(roots: PackageRoots | undefined, path: string): string | undefined {
  return roots && ancestorValue(rootLookup(roots).sources, path);
}

const projections = new WeakMap<NonNullable<PackageIndex>, Map<string, { children: TreeChild[]; paths: Map<string, string>; packages: Set<string> }>>();
function packageProjection(source: string, index: NonNullable<PackageIndex>) {
  let bySource = projections.get(index);
  if (!bySource) { bySource = new Map(); projections.set(index, bySource); }
  let projection = bySource.get(source);
  if (projection) return projection;
  const paths = new Map<string, string>();
  const packages = new Set<string>();
  const children: TreeChild[] = index.map(entry => {
    const path = indexedPath(source, entry);
    paths.set(lookupKey(path), path);
    if (entry.isPackage) packages.add(lookupKey(path));
    return {
      dir: dirName(path), item: { name: baseName(path), isDir: true, size: 0 },
      label: entry.relative.replace(/[\\/]/g, entry.isPackage ? "." : "/"),
      kind: entry.isPackage ? "package" : "folder",
    };
  });
  projection = { children, paths, packages };
  bySource.set(source, projection);
  return projection;
}

export function packageLocation(source: string, index: PackageIndex, path: string): string | undefined {
  return index ? ancestorValue(packageProjection(source, index).paths, path) : undefined;
}

const roles = ["public", "private", "client", "test", "resources"];
const order = (path: string) => (roles.indexOf(baseName(path).toLowerCase()) + 6) % 6;
const key = (s: string) => s.toLowerCase();

function relativeParts(path: string): string[] | null {
  if (/^[\\/]|:/.test(path)) return null; // Eclipse /Project entries are dependencies.
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length && parts.every(p => p !== "." && p !== "..") ? parts : null;
}

/** Read metadata and directory parents only. Source contents are loaded when a row opens. */
export async function loadPackageRoots(root: string): Promise<string[]> {
  const [cp, components] = await Promise.all([
    readFile(joinPath(root, ".classpath")).then(f => f.text).catch(() => ""),
    loadNcComponents(root),
  ]);
  const xml = new DOMParser().parseFromString(cp, "application/xml");
  const paths = [...xml.querySelectorAll('classpath > classpathentry[kind="src"]')].map(n => n.getAttribute("path") ?? "");
  for (const c of components) {
    if (!c.name || /[\\/]/.test(c.name)) continue;
    paths.push(...c.roots.map(r => `${c.name}/${r}`), `${c.name}/resources`);
    for (const role of roles.slice(0, 4)) paths.push(`${c.name}/src/${role}`);
  }
  const listings = new Map<string, Promise<DirItem[]>>();
  const resolve = async (relative: string) => {
    const parts = relativeParts(relative);
    if (!parts) return null;
    let current = root;
    for (const part of parts) {
      let listing = listings.get(current);
      if (!listing) { listing = listDir(current).catch(() => []); listings.set(current, listing); }
      const dir = (await listing).find(i => i.isDir && key(i.name) === key(part));
      if (!dir) return null;
      current = joinPath(current, dir.name);
    }
    return current;
  };
  const found = new Set<string>();
  for (let i = 0; i < paths.length; i += 4) {
    for (const path of await Promise.all(paths.slice(i, i + 4).map(resolve))) if (path) found.add(path);
  }
  // Nested declarations remain reachable inside the outer root rather than being duplicated.
  return [...found].filter(path => ![...found].some(other => other !== path && isUnderPath(path, other)))
    .sort((a, b) => dirName(a).replace(/\\src$/i, "").localeCompare(dirName(b).replace(/\\src$/i, ""))
      || order(a) - order(b)
      || a.localeCompare(b));
}

/**
 * 某一层要显示的子项。三条规则：
 *
 * 1. **工程根把整棵树的源码根平铺到这一层**（`pu/src/public`、`pu/resources` …）。
 *    这正是「按包显示」与「按文件显示」肉眼可见的区别：不然工程根只是模块目录，
 *    要和文件视图一样点三层才看得到包。
 * 2. 源码根本身按包索引摊平：显示包（完整包名同级）与直接文件。
 * 3. 包目录里只显示直接文件——更深的包已经在源码根那一层并列显示过了。
 *
 * 平铺的代价是中间层不再作为子行出现（`pu/src` 被过滤），否则就会变成空壳：
 * 子项被搬走、自己又不是补回的那一层——那正是之前 `<模块>/src` 展开为空的根因。
 */
export function packageChildren(dir: string, items: DirItem[], opts: HoistOpts, roots?: PackageRoots, indexes?: PackageIndexes): TreeChild[] {
  const children = visibleChildren(dir, items, opts);
  if (!roots) return children;
  const source = sourceForPath(roots, dir);
  if (source && indexes) {
    const index = indexes.get(source);
    // 索引还没到（`undefined`）：这一层先不铺开。
    //
    // 按文件形态铺开会得到 `com → aier → erp` 的嵌套目录，索引到了再整体变成平铺的
    // 包——用户看到的就是「先按文件视图加载、然后变成包视图」。宁可空一拍（`TreeRows`
    // 会显示「正在整理包列表…」），也不要画一棵形状错误的树。
    // `null` = 扫描失败，那是另一种情况：回落真实目录，由 `TreeRows` 给错误行与重试。
    if (index === undefined) return [];
    if (index !== null && dir === source) {
      const packages = packageProjection(source, index).children;
      return [...packages, ...children.filter(child => !child.item.isDir)];
    }
    if (index && packageProjection(source, index).packages.has(lookupKey(dir))) {
      return children.filter(child => !child.item.isDir);
    }
  }
  // 归属这个目录的工程（根互相嵌套时取最长的那个）
  const owner = ancestorValue(rootLookup(roots).owners, dir);
  const group = owner?.[1] ?? [];
  if (!group.length) return children;
  const containers = rootLookup(roots).containers.get(group)!;
  /**
   * 包视图只显示「源码根 → 包」这条主线。
   *
   * 凡是**自身就是源码根**、或**里面含有源码根**的目录都不再占行：它们的子项已经在工程根
   * 平铺过了。留着只会变成空壳（`pu` / `pu/src` 展开什么都没有），比不显示更糟。
   * 非源码目录（`classes`、`META-INF`）仍保留——那些东西切文件视图看更合适，但没理由藏掉。
   */
  const kept = children.filter(child => {
    if (!child.item.isDir) return true;
    const full = joinPath(child.dir, child.item.name);
    return !containers.has(lookupKey(full));
  });
  if (!owner || key(owner[0]) !== key(dir)) return kept;
  const base = dir.length + 1;
  return [
    ...group.map(path => ({
      // `dir` 必须是**真实父目录**：渲染与键盘导航都用 `joinPath(dir, item.name)`
      // 还原路径，填工程根会把它还原成 `工程根\src`（丢掉 `pu\src` 这一段）。
      dir: dirName(path),
      item: { name: baseName(path), isDir: true, size: 0 },
      // 显示名带上从工程根起算的路径（`pu/src/public`）：平铺后「哪个模块的哪个角色」
      // 只能靠这串字认出来，只留 `public` 会有一屏几十个同名行。
      label: path.slice(base).replace(/\\/g, "/"),
      kind: "source" as const,
    })),
    ...kept,
  ];
}

export function packageCompact(roots: PackageRoots | undefined, path: string, indexes?: PackageIndexes): boolean {
  const source = sourceForPath(roots, path);
  if (source && indexes?.get(source)) return false;
  const owner = roots && ancestorValue(rootLookup(roots).owners, path);
  return !owner?.[1].length || ancestorValue(rootLookup(roots!).groupSources.get(owner[1])!, dirName(path)) !== undefined;
}

/**
 * 包视图把「源码根 → 包」压成一层：编辑行的缩进要按**显示层级**算，
 * 真实层级里多出来的包路径段不占行。
 *
 * 两种折减：源码根自己被平铺在工程根下（显示层级恒为 1）；源码根内部被摊平的
 * 包路径段（`a/b` 显示成一行 `a.b`）。
 */
export function packageDepthOffset(roots: PackageRoots | undefined, path: string, indexes?: PackageIndexes): number {
  if (!roots) return 0;
  const relDepth = (base: string, under: string) => under.slice(base.length).split(/[\\/]/).filter(Boolean).length;
  for (const [project, group] of roots) for (const root of group) {
    if (key(path) === key(root)) return 1 - relDepth(project, root);
    if (!isUnderPath(path, root)) continue;
    const projected = packageLocation(root, indexes?.get(root) ?? null, path);
    return projected ? 1 - relDepth(root, projected) : 0;
  }
  return 0;
}
