import { useEffect, useState } from "react";
import { getModel } from "../lib/editorStore";
import { currentDocumentOutline, OUTLINE_READY } from "../lib/documentOutlineModel";
import { upmFile } from "../lib/upm";
import { upmSymbols } from "../lib/upmOutline";
import type { FlatSymbol } from "../lib/symbols";

const empty: FlatSymbol[] = [];

export function useLocalOutline(path: string | null, mtimeMs?: number): FlatSymbol[] {
  const [data, setData] = useState<{ path: string; symbols: FlatSymbol[] }>();
  useEffect(() => {
    if (!path) return;
    let disposed = false;
    const update = () => {
      const model = getModel(path);
      if (/\.upm$/i.test(path)) {
        // upm 走后端结构化解析（真源 nc_upm::parse），传当前模型文本含未保存修改。
        // 异步回包同样要过陈旧守卫：编辑后的旧结果不能盖掉新内容。
        const version = model?.getVersionId();
        const text = model?.getValue();
        void upmFile(path, text).then(file => {
          if (!disposed && getModel(path) === model && (model == null || model.getVersionId() === version)) {
            setData({ path, symbols: upmSymbols(file, text ?? "") });
          }
        }).catch(() => {
          if (!disposed && getModel(path) === model) setData({ path, symbols: [] });
        });
        return;
      }
      // Breadcrumb, outline and sticky scope share the same versioned parse.
      setData({ path, symbols: currentDocumentOutline(path) });
    };
    const ready = (event: Event) => { if ((event as CustomEvent<string>).detail === path) update(); };
    window.addEventListener(OUTLINE_READY, ready);
    update();
    let timer = 0;
    const subscription = getModel(path)?.onDidChangeContent(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(update, 180);
    });
    return () => { disposed = true; window.removeEventListener(OUTLINE_READY, ready); window.clearTimeout(timer); subscription?.dispose(); };
  }, [path, mtimeMs]);
  return data?.path === path && path !== null ? data.symbols : empty;
}
