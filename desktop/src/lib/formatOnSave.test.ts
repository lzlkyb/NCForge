// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prepareBeforeSave, type SaveEditor } from "./formatOnSave";
import { DEFAULT_PREFS, setEditorPrefs } from "./editorPrefs";
import { organizeImports } from "./javaActions";

// 整理导入走 LSP（`javaActions.organizeImports`），单测里只要断言调用顺序
vi.mock("./javaActions", () => ({ organizeImports: vi.fn(async () => 1) }));

const organize = vi.mocked(organizeImports);

const fake = (language: string) => {
  const run = vi.fn(async () => {});
  const editor = {
    getModel: () => ({ getLanguageId: () => language }),
    getAction: (id: string) => (id === "editor.action.formatDocument" ? { run } : null),
  } as unknown as SaveEditor;
  return { editor, run };
};

beforeEach(() => {
  localStorage.clear();
  setEditorPrefs({ ...DEFAULT_PREFS });
  organize.mockClear();
});

describe("保存前整理链", () => {
  it("只开格式化：先格式化再保存（顺序不能反）", async () => {
    setEditorPrefs({ formatOnSave: true });
    const { editor, run } = fake("java");
    const save = vi.fn();
    await prepareBeforeSave(editor).then(save);
    expect(run).toHaveBeenCalledTimes(1);
    expect(organize).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("两个都开：整理导入先于格式化（顺序反了格式化白做）", async () => {
    setEditorPrefs({ formatOnSave: true, organizeImportsOnSave: true });
    const { editor, run } = fake("java");
    await prepareBeforeSave(editor);
    expect(organize).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(organize.mock.invocationCallOrder[0]).toBeLessThan(run.mock.invocationCallOrder[0]);
  });

  it("默认关：保存前不碰文件内容", async () => {
    const { editor, run } = fake("java");
    const save = vi.fn();
    await prepareBeforeSave(editor).then(save);
    expect(run).not.toHaveBeenCalled();
    expect(organize).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("非 Java 文件不整理也不格式化（XML / SQL 没有格式服务）", async () => {
    setEditorPrefs({ formatOnSave: true, organizeImportsOnSave: true });
    const { editor, run } = fake("xml");
    await prepareBeforeSave(editor);
    expect(run).not.toHaveBeenCalled();
    expect(organize).not.toHaveBeenCalled();
  });

  it("整理导入抛错不回滚格式化，也不阻断保存", async () => {
    setEditorPrefs({ formatOnSave: true, organizeImportsOnSave: true });
    organize.mockRejectedValueOnce(new Error("语言服务未就绪"));
    const { editor, run } = fake("java");
    const save = vi.fn();
    await prepareBeforeSave(editor).then(save);
    expect(run).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("格式化抛错不阻断保存：用户按了 Ctrl+S 就该落盘", async () => {
    setEditorPrefs({ formatOnSave: true });
    const run = vi.fn(async () => {
      throw new Error("语言服务未就绪");
    });
    const editor = {
      getModel: () => ({ getLanguageId: () => "java" }),
      getAction: () => ({ run }),
    } as unknown as SaveEditor;
    const save = vi.fn();
    await prepareBeforeSave(editor).then(save);
    expect(run).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("没有 model（编辑器刚卸载）也不抛错", async () => {
    setEditorPrefs({ formatOnSave: true });
    const editor = { getModel: () => null, getAction: () => null } as unknown as SaveEditor;
    await expect(prepareBeforeSave(editor)).resolves.toBeUndefined();
  });
});
