import type { ConnRuntime } from "./dbStore";

/** 补全用的表引用。只关心名字与种类，具体的列信息另有字段缓存。 */
export interface TableRef {
  name: string;
  kind: string;
}

const EMPTY: readonly TableRef[] = [];
const fallback = new WeakMap<object, readonly TableRef[]>();

/**
 * 补全要用的表清单，**返回的引用必须是稳定的**。
 *
 * 🔴 原写法 `rt?.tables ?? Object.keys(rt?.schema?.tables ?? {}).map(...)` 在
 * `rt.tables` 还没读回来时（连上库的头几秒、以及 schema 兜底路径）**每次都新建
 * 一个数组**。调用方 `sqlAssistProvider` 拿这个数组当 WeakMap 键缓存整份表目录，
 * 键每次不同 ⇒ 缓存永远 miss ⇒ 每敲一个字符都把几千张表重新建一遍目录。
 *
 * 🔴 兜底清单按 `rt.schema` 的**快照对象**缓存：store 重新加载 schema 时会换成新
 * 对象，缓存自然失效；改用 schema 名字做键则会在切换连接后串味（同名 schema 不同库）。
 */
export function tableListOf(rt: ConnRuntime | null): readonly TableRef[] {
  if (!rt) return EMPTY;
  if (rt.tables) return rt.tables;
  const schema = rt.schema;
  if (!schema?.tables) return EMPTY;
  const hit = fallback.get(schema);
  if (hit) return hit;
  const list = Object.keys(schema.tables).map((name) => ({ name, kind: "TABLE" }));
  fallback.set(schema, list);
  return list;
}
