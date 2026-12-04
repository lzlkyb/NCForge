// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { PatchActions } from "./PatchActions";
import { SqlAdder } from "./PatchFormFields";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const setInput = (input: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const props = {
  dir: "D:/out", origin: null, onSaveDir: vi.fn(async () => {}), sqls: [], onSqls: vi.fn(), blockedCount: 0,
  deletedCount: 0, building: false, progress: null, onCancel: vi.fn(), count: 1, zipName: "test.zip", canBuild: true, onBuild: vi.fn(),
};
it("输出路径格式错误、保存失败都留在字段旁，编辑或撤销清除", async () => {
  const host = document.createElement("div"), root = createRoot(host); document.body.append(host);
  const save = vi.fn().mockRejectedValue(new Error("Permission denied"));
  try {
    await act(async () => root.render(<PatchActions {...props} onSaveDir={save}/>));
    const input = host.querySelector<HTMLInputElement>('[aria-label="补丁输出目录"]')!;
    const button = (label: string) => [...host.querySelectorAll("button")].find(b => b.textContent === label)!;
    await act(async () => setInput(input, "relative/out"));
    await act(async () => { input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("绝对路径");
    await act(async () => button("保存").click());
    expect(save).not.toHaveBeenCalled(); expect(document.activeElement).toBe(input);
    await act(async () => setInput(input, "D:/new"));
    expect(input.hasAttribute("aria-invalid")).toBe(false);
    await act(async () => button("保存").click());
    expect(save).toHaveBeenCalledWith("D:/new");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("保存输出目录");
    expect(input.value).toBe("D:/new");
    await act(async () => button("撤销").click());
    expect(input.value).toBe("D:/out"); expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); }
});
it("缺少表单输入时先校验和定位，通过后才打开出包确认", async () => {
  const host = document.createElement("div"), root = createRoot(host); document.body.append(host);
  const validate = vi.fn(() => false), build = vi.fn();
  try {
    await act(async () => root.render(<PatchActions {...props} canBuild={false} onValidate={validate} onBuild={build}/>));
    const generate = host.querySelector<HTMLButtonElement>(".pk-btn-primary")!;
    expect(generate.disabled).toBe(false);
    await act(async () => generate.click());
    expect(validate).toHaveBeenCalledOnce(); expect(build).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    validate.mockReturnValue(true);
    await act(async () => root.render(<PatchActions {...props} onValidate={validate} onBuild={build}/>));
    await act(async () => generate.click());
    expect(document.body.textContent).toContain("确认出包"); expect(build).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); host.remove(); }
});
it("SQL 无效路径可原地修正，不丢输入；有效后只添加一次", async () => {
  const host = document.createElement("div"), root = createRoot(host); document.body.append(host);
  const add = vi.fn();
  try {
    await act(async () => root.render(<SqlAdder onAdd={add}/>));
    await act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
    const input = host.querySelector<HTMLInputElement>("input")!;
    const confirm = () => [...host.querySelectorAll("button")].find(b => b.textContent === "确定")!;
    await act(async () => setInput(input, "ddl.sql"));
    await act(async () => confirm().click());
    expect(add).not.toHaveBeenCalled(); expect(input.value).toBe("ddl.sql");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("绝对路径");
    expect(document.activeElement).toBe(input);
    await act(async () => setInput(input, "D:/nc/ddl.sql"));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await act(async () => confirm().click());
    expect(add).toHaveBeenCalledExactlyOnceWith("D:/nc/ddl.sql"); expect(host.querySelector("input")).toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); }
});
