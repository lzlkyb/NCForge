import { useEffect, useMemo, useSyncExternalStore } from "react";
import { loadPackageRoots, type PackageRoots } from "../lib/packageTree";
import { workspaceEpoch } from "../lib/workspaceEpoch";

/**
 * 源码根（从 `.classpath` + `manifest.xml` 推导）的进程内缓存。
 *
 * 为什么必须缓存在模块级：包视图长什么样，完全由「哪些目录是源码根」决定——
 * 数据没到之前，同一棵树只能按普通目录铺开（= 文件视图的形态），到了之后再整体
 * 变形。缓存放模块级，重挂载（切页回来、HMR）时第一帧就能拿到，不会先画错一帧。
 *
 * 失效：换工作区（epoch 变化）整份丢弃；`.classpath` / `manifest.xml` 所在的目录
 * 出现在文件监听里时由 `useTreeLoad` 显式作废。
 */
interface RootsCache {
  epoch: number;
  values: Map<string, readonly string[]>;
  pending: Map<string, Promise<void>>;
  version: number;
}

let store: RootsCache = { epoch: -1, values: new Map(), pending: new Map(), version: 0 };
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const getVersion = () => store.version;
const emit = () => {
  store.version += 1;
  for (const listener of listeners) listener();
};

/** 换工作区就整份作废：同一个路径在不同工作区里可能是不同的工程。 */
function box(): RootsCache {
  const epoch = workspaceEpoch();
  // 只换内容，不动 version：这个函数会在渲染期被 `packageRootsOf` 调用，
  // 渲染中改快照会让 `useSyncExternalStore` 拿到不一致的值（React 会告警）。
  if (store.epoch !== epoch) store = { epoch, values: new Map(), pending: new Map(), version: store.version };
  return store;
}

function read(root: string, cache: RootsCache): Promise<void> {
  if (cache.values.has(root)) return Promise.resolve();
  const running = cache.pending.get(root);
  if (running) return running;
  const task = loadPackageRoots(root)
    .catch(() => [] as string[])
    .then(found => {
      cache.pending.delete(root);
      cache.values.set(root, found);
      emit();
    });
  cache.pending.set(root, task);
  return task;
}

/**
 * 等这些工程的源码根就绪。返回时 `packageRootsOf` 一定能拿到结果。
 *
 * 定位（`useTreeReveal`）必须等它：否则会在「还不知道源码根」的时候先按真实目录
 * 一层层展开，等索引到了整棵树再变形——那正是「先文件视图、再包视图」的观感。
 */
export function requestPackageRoots(roots: readonly string[]): Promise<void> {
  const cache = box();
  return Promise.all(roots.map(root => read(root, cache))).then(() => undefined);
}

/** 已经就绪的源码根；缺任何一个都返回 undefined（调用方据此判断「还没好」）。 */
export function packageRootsOf(roots: readonly string[]): PackageRoots | undefined {
  const cache = box();
  if (!roots.every(root => cache.values.has(root))) return undefined;
  return new Map(roots.map(root => [root, cache.values.get(root)!]));
}

/** `.classpath` / `manifest.xml` 可能变了：丢掉这几个工程的结果，下次渲染重读。 */
export function invalidatePackageRoots(roots: readonly string[]): void {
  const cache = box();
  let hit = false;
  for (const root of roots) hit = cache.values.delete(root) || hit;
  if (hit) emit();
}

/**
 * 包视图的源码根。`enabled=false`（文件视图）时不取数也不返回——
 * 文件视图里源码根只是普通目录，不需要知道包结构。
 */
export function usePackageRoots(roots: string[], enabled: boolean): PackageRoots | undefined {
  const signature = roots.join("|");
  const version = useSyncExternalStore(subscribe, getVersion);
  useEffect(() => {
    if (enabled) void requestPackageRoots(roots);
    // roots 用 signature 表达：调用方每次渲染都给新数组，按引用会比个不停
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, signature]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (enabled ? packageRootsOf(roots) : undefined), [enabled, signature, version]);
}
