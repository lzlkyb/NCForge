/**
 * 「这一行必须渲染出来」的跨层请求。
 *
 * 大目录会切掉窗口外的行（见 `useTreeRowWindow`），于是 `getElementById(rowId)`
 * 在键盘导航 / 自动定位跳到屏幕外时找不到元素，而滚动、闪烁、`scrollIntoView`
 * 全都依赖那个元素存在。所以先在这里登记意图，对应层的窗口把自己扩到包含它。
 *
 * 单槽而非队列：一次跳转只有一个目标，后到的目标覆盖先到的（连按 End/Home 就是这个语义）。
 */
type Sub = () => void;
const subs = new Set<Sub>();
let target: string | null = null;
let at = 0;
/**
 * 请求的自愈时限。目标行可能根本不在这棵树里（被筛选挡住、路径属于别的工程），
 * 那样没有任何一层会认领它；不清掉的话每次滚动都要在所有层里做一次 O(行数) 查找。
 */
const STALE_MS = 1000;

export function requestTreeRow(path: string): void {
  target = path;
  at = Date.now();
  for (const fn of subs) {
    // 一层算错（DOM 已卸载、容器还没布局）不该把别的层和调用方一起带走：
    // 定位/键盘的重试链在调用栈上，抛出去会让「行确实不存在」的提示永远不出现。
    try {
      fn();
    } catch {
      /* 交给下一次 scroll / resize 自愈 */
    }
  }
}

export function peekTreeRow(): string | null {
  if (target && Date.now() - at > STALE_MS) target = null;
  return target;
}

/** 窗口已经把它渲染出来之后清掉，避免下一次滚动被这次请求钉住。 */
export function clearTreeRow(path: string): void {
  if (target === path) target = null;
}

export function subscribeTreeRow(fn: Sub): () => void {
  subs.add(fn);
  return () => {
    subs.delete(fn);
  };
}
