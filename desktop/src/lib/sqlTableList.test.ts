import { describe, expect, it } from "vitest";
import { tableListOf } from "./sqlTableList";
import type { ConnRuntime } from "./dbStore";

const rt = (patch: Partial<ConnRuntime>): ConnRuntime => ({ status: "connected", ...patch }) as ConnRuntime;

describe("补全用的表清单", () => {
  it("rt.tables 就绪时直接用，不做第二次拷贝", () => {
    const tables = [
      { name: "BD_MATERIAL", kind: "TABLE" as const },
      { name: "V_STOCK", kind: "VIEW" as const },
    ];
    const list = tableListOf(rt({ tables }));
    expect(list).toBe(tables);
  });

  it("兜底清单的引用必须稳定——否则外层表目录缓存永远 miss", () => {
    // 🔴 这条钉的就是曾经的性能坑：同一份 schema 快照连续取两次，必须拿到**同一个数组**。
    // 每次新建数组会让 WeakMap 键每次都变，几千张表的目录因此每敲一个字都重建一遍。
    const schema = { fetchedAt: 1, tables: { BD_MATERIAL: [], V_STOCK: [] } };
    const a = tableListOf(rt({ schema }));
    const b = tableListOf(rt({ schema }));
    expect(a).toBe(b);
    expect(a.map((t) => t.name).sort()).toEqual(["BD_MATERIAL", "V_STOCK"]);
  });

  it("schema 换了新快照就重新生成（改了表结构要能看见）", () => {
    const before = { fetchedAt: 1, tables: { A: [] } };
    const after = { fetchedAt: 2, tables: { A: [], B: [] } };
    expect(tableListOf(rt({ schema: before })).map((t) => t.name)).toEqual(["A"]);
    expect(tableListOf(rt({ schema: after })).map((t) => t.name).sort()).toEqual(["A", "B"]);
  });

  it("同一份快照下 rt.tables 出现后立刻改用真清单", () => {
    const schema = { fetchedAt: 1, tables: { A: [] } };
    const tables = [{ name: "A", kind: "TABLE" as const }];
    expect(tableListOf(rt({ schema }))).not.toBe(tables);
    expect(tableListOf(rt({ schema, tables }))).toBe(tables);
  });

  it("没有连接 / 没有 schema 时返回同一个空数组，不制造新对象", () => {
    expect(tableListOf(null)).toBe(tableListOf(rt({})));
    expect(tableListOf(null).length).toBe(0);
  });
});
