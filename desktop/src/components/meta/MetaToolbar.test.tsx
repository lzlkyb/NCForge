// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MetaToolbar } from "./MetaToolbar";
import { newMetaEditorState } from "../../lib/metaEditor";
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it("合并工具行只留编辑直达，生成/导入在工具菜单里且受草稿与编辑锁约束", async () => {
  const host = document.createElement("div"), root = createRoot(host), onState = vi.fn(); document.body.append(host);
  const render = (dirty: boolean, locked: boolean) => act(async () => root.render(<MetaToolbar state={newMetaEditorState()} mode="linked" dirty={dirty} locked={locked} resourceDrawer={false} inspectorDrawer={false} resourceOpen={false} inspectorOpen={false} focused={false} onFocus={vi.fn()} onState={onState} onResources={vi.fn()} onInspector={vi.fn()} />));
  const taskButtons = () => [...host.querySelectorAll<HTMLButtonElement>('[aria-label="元数据任务"] button')];
  const toolButton = () => [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("工具"))!;
  const menuItems = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemcheckbox"]')];
  try {
    await render(false, false);
    expect(taskButtons().map(b => b.textContent)).toEqual(["编辑"]);
    await act(async () => taskButtons()[0].click());
    expect(onState).toHaveBeenCalledWith({ view: "detail" });

    // 低频任务没有消失：菜单里仍能看到，且脏草稿时保持禁用。
    await act(async () => toolButton().click());
    expect(menuItems().some(i => i.textContent?.includes("生成中心"))).toBe(true);
    expect(menuItems().find(i => i.textContent?.includes("生成中心"))?.disabled).toBe(false);
    await act(async () => toolButton().click());

    await render(true, false);
    expect(taskButtons()[0].disabled).toBe(false);
    await act(async () => toolButton().click());
    expect(menuItems().find(i => i.textContent?.includes("生成中心"))?.disabled).toBe(true);
    expect(menuItems().find(i => i.textContent?.includes("导入导出"))?.disabled).toBe(true);
    await act(async () => toolButton().click());

    await render(false, true);
    expect(taskButtons()[0].disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
