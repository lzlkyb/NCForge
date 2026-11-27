/// <reference types="vite/client" />

declare module "virtual:project-license" { const text: string; export default text; }

declare module "monaco-editor/esm/vs/basic-languages/xml/xml.js" {
  export const conf: import("monaco-editor").languages.LanguageConfiguration;
  export const language: import("monaco-editor").languages.IMonarchLanguage;
}
