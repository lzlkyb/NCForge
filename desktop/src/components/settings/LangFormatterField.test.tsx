// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LangFormatterField } from "./LangFormatterField";

const pickFile = vi.fn<(o: unknown) => Promise<string | null>>();
vi.mock("../../lib/filePicker", () => ({ pickFile: (o: unknown) => pickFile(o) }));
vi.mock("../../lib/errorToast", () => ({ errorToast: vi.fn() }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
const onSave = vi.fn<(path: string) => Promise<boolean>>();

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  onSave.mockReset();
  onSave.mockResolvedValue(true);
  pickFile.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const render = async (value: string | null, disabled = false) => {
  await act(async () => root.render(<LangFormatterField value={value} disabled={disabled} pending={false} onSave={onSave} />));
};
const buttons = () => Array.from(container.querySelectorAll("button"));
const click = async (label: string) => {
  const target = buttons().find((b) => b.textContent?.includes(label));
  if (!target) throw new Error(`找不到按钮：${label}`);
  await act(async () => target.click());
};

describe("团队格式化配置选择器", () => {
  it("未配置时只有选择入口，没有清除", async () => {
    await render(null);
    expect(buttons().map((b) => b.textContent)).toEqual(["选择…"]);
  });

  it("选到文件后把路径交给保存", async () => {
    pickFile.mockResolvedValue("D:/style/team-formatter.xml");
    await render(null);
    await click("选择…");
    expect(pickFile).toHaveBeenCalledOnce();
    expect(onSave).toHaveBeenCalledWith("D:/style/team-formatter.xml");
  });

  it("用户取消选择时不写配置", async () => {
    pickFile.mockResolvedValue(null);
    await render(null);
    await click("选择…");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("有配置时可以清除", async () => {
    await render("D:/style/team-formatter.xml");
    expect(buttons().map((b) => b.textContent)).toEqual(["选择…", "清除"]);
    await click("清除");
    expect(onSave).toHaveBeenCalledWith("");
  });

  it("禁用时不弹选择框", async () => {
    await render(null, true);
    await click("选择…");
    expect(pickFile).not.toHaveBeenCalled();
  });
});
