// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { Icon, type IconTone } from "./icon";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** 挂一个节点渲染出真实 DOM，断言完卸载。 */
function render(node: React.ReactNode): { host: HTMLElement; dispose: () => void } {
  const host = document.createElement("div");
  const root = createRoot(host);
  document.body.append(host);
  act(() => root.render(node));
  return {
    host,
    dispose: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}

it("不传 tone 时不带 data-tone：842 处既有调用维持单色（染色必须显式）", () => {
  const { host, dispose } = render(<Icon name="database" />);
  try {
    expect(host.querySelector("svg")?.hasAttribute("data-tone")).toBe(false);
  } finally {
    dispose();
  }
});

it("传 tone 时把档位写进 data-tone，交给 index.css 的 --icon-* 取色", () => {
  const tones: IconTone[] = ["blue", "sky", "teal", "green", "amber", "violet", "rose", "slate"];
  const { host, dispose } = render(
    <>
      {tones.map((t) => <Icon key={t} name="table" tone={t} />)}
    </>,
  );
  try {
    const got = [...host.querySelectorAll("svg")].map((s) => s.getAttribute("data-tone"));
    expect(got).toEqual(tones);
  } finally {
    dispose();
  }
});

it("新补的数据库对象字形都在 icon 表里，写错名字编译期就该报错", () => {
  // 这些名字同时被 lib/iconTone.ts 引用；这里钉住「路径存在且能画出 path」，
  // 防止将来有人删了字形而 iconTone 还在引用（`paths[name]` 为 undefined 会静默空白）。
  const names = ["table", "procedure", "function", "trigger", "sequence", "synonym"] as const;
  const { host, dispose } = render(<>{names.map((n) => <Icon key={n} name={n} />)}</>);
  try {
    const paths = [...host.querySelectorAll("svg > path")];
    expect(paths).toHaveLength(names.length);
    for (const p of paths) expect(p.getAttribute("d")).toBeTruthy();
  } finally {
    dispose();
  }
});
