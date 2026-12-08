import { useEffect, type RefObject } from "react";
import type { editor } from "monaco-editor";
import { codeDisplayOptionsOf, useEditorPrefs } from "../lib/editorPrefs";
import { subscribeFonts } from "../lib/fonts";

/** Update display options in place, retaining SQL models, undo history, selection and scroll. */
export function useSqlDisplayPrefs(ref: RefObject<editor.IStandaloneCodeEditor | null>, text = "", label = ""): void {
  const { fontSize, fontFamily, ligatures } = useEditorPrefs();
  useEffect(() => {
    const apply = () => ref.current?.updateOptions(codeDisplayOptionsOf({ fontSize, fontFamily, ligatures }));
    apply();
    return subscribeFonts(apply);
  }, [ref, fontSize, fontFamily, ligatures, text, label]);
}
