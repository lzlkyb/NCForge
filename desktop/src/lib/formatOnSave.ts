/**
 * 保存前的整理链：整理导入 → 格式化。
 *
 * 只做「保存这一刻」的整理，不接管编辑器的格式化快捷键：用户按 Ctrl+S 的语义是
 * 「把现在看到的存下去」，如果先整理，磁盘上的内容就必须是整理后的那一份——
 * 反过来（先存再整理）会留下一个「未保存」的假象，下一次保存又回到原文。
 *
 * **顺序不能反**：整理导入会重写 import 块，先格式化等于把旧 import 块排一遍版再被推翻。
 *
 * 任何一步失败都不阻断保存：语言服务没就绪、语法错误都可能让它抛错，用户按了 Ctrl+S
 * 就该落盘，不能因为整理没成而让这次保存无声消失。
 */
import { getEditorPrefs } from "./editorPrefs";
import { organizeImports } from "./javaActions";

/** 只取用到的方法，测试可以注入假对象，不拉起整个 Monaco。 */
export interface SaveEditor {
  getModel(): { getLanguageId(): string } | null;
  getAction(id: string): { run(): Promise<void> } | null;
}

export async function prepareBeforeSave(editor: SaveEditor): Promise<void | "failed"> {
  const prefs = getEditorPrefs();
  const model = editor.getModel();
  if (!model || model.getLanguageId() !== "java") return;
  // 两步都开时也别短路：整理失败不影响格式化，格式化失败也不该把整理回滚
  if (prefs.organizeImportsOnSave) {
    try {
      // organizeImports 要的是真 Monaco model；这里只用到它的 versionId/isDisposed，
      // 结构对得上就够，cast 是为了不让本模块把整个 Monaco 类型拉进测试
      await organizeImports(model as unknown as Parameters<typeof organizeImports>[0]);
    } catch { /* 语言服务未就绪：保留原文，继续往下走 */ }
  }
  if (prefs.formatOnSave) {
    try {
      await editor.getAction("editor.action.formatDocument")?.run();
    } catch {
      // 语言服务未就绪 / 文档有语法错误：保留原文，保存照常进行
      return "failed";
    }
  }
}
