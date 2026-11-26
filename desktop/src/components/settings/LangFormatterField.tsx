import { useState } from "react";
import { Button } from "../ui/button";
import { pickFile } from "../../lib/filePicker";
import { errorToast } from "../../lib/errorToast";

/**
 * Eclipse formatter XML 的选择器。
 *
 * 不让用户手打路径：Windows 路径里的反斜杠与空格在输入框里太容易错，而且错的
 * 时候 jdt.ls 只是静默用默认风格，没有任何报错。
 */
export function LangFormatterField({ value, disabled, pending, onSave }: {
  value: string | null;
  disabled: boolean;
  pending: boolean;
  onSave: (path: string) => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  const blocked = disabled || pending || busy;

  const choose = async () => {
    if (blocked) return;
    setBusy(true);
    try {
      const path = await pickFile({ title: "选择 Eclipse 格式化配置", extensions: ["xml"] });
      if (path) await onSave(path);
    } catch (e) {
      errorToast("选择格式化配置", e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-memory-controls">
      <Button variant="outline" size="sm" isLoading={busy || pending} loadingText="读取中…" disabled={blocked} onClick={() => void choose()}>
        选择…
      </Button>
      {value && (
        <Button variant="ghost" size="sm" disabled={blocked} onClick={() => void onSave("")}>
          清除
        </Button>
      )}
    </div>
  );
}
