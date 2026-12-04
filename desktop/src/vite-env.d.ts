/// <reference types="vite/client" />

declare module "virtual:project-license" { const text: string; export default text; }

declare module "monaco-editor/esm/vs/basic-languages/xml/xml.js" {
  export const conf: import("monaco-editor").languages.LanguageConfiguration;
  export const language: import("monaco-editor").languages.IMonarchLanguage;
}

/**
 * 只在单测里用：`chordMonacoKey.test.ts` 借这个纯常量模块拿到**真实**的 KeyCode 枚举，
 * 避免为了一条键码断言在 jsdom 里加载整个 Monaco。运行时仍走 `monacoSetup` 的公开导出。
 */
declare module "monaco-editor/esm/vs/editor/common/standalone/standaloneEnums" {
  export const KeyCode: Record<string, number>;
}
