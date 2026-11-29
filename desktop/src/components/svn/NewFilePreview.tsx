import { useEffect, useRef, useState } from "react";
import { codeDisplayOptionsOf, getEditorPrefs } from "../../lib/editorPrefs";
import { initMonaco } from "../../lib/monacoSetup";
import { formatBytes } from "../../lib/svn";
import { svnDiffLanguage } from "../../lib/svnDiffLanguage";
import { baseName, type FilePreview } from "../../lib/workspace";

function SourcePreview({ path, text }: { path: string; text: string }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host.current) return;
    // The preview owns its model so switching files cannot affect open editor tabs.
    const editor = initMonaco().editor.create(host.current, {
      value: text,
      language: svnDiffLanguage(path, text),
      ...codeDisplayOptionsOf(getEditorPrefs()),
      theme: "nc-forge",
      readOnly: true,
      domReadOnly: true,
      ariaLabel: "新增文件内容",
      automaticLayout: true,
      lineNumbers: "on",
      links: false,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      stickyScroll: { enabled: false },
      "semanticHighlighting.enabled": true,
    });
    // Monaco disposes the model it creates from value/language along with this editor.
    return () => editor.dispose();
  }, [path, text]);
  return <div ref={host} className="vc-new-source" />;
}

export function NewFilePreview({ path, preview, onRetry, retrying }: {
  path: string;
  preview: FilePreview;
  onRetry: () => void;
  retrying: boolean;
}) {
  const [imageError, setImageError] = useState(false);
  if (preview.kind === "text") {
    const { text, encoding, size } = preview.content;
    const lines = text ? text.split(/\r\n|\n|\r/).length - Number(/[\r\n]$/.test(text)) : 0;
    return <>
      <div className="vc-bar">{lines} 行新增 · {encoding} · {formatBytes(size)}</div>
      {text ? <SourcePreview path={path} text={text} /> : <div className="vc-empty">空文件</div>}
    </>;
  }
  if (preview.kind === "image") {
    return <>
      <div className="vc-bar">{preview.mime.split("/")[1].toUpperCase()} 图片 · {formatBytes(preview.size)}</div>
      {imageError ? <div className="vc-alert" data-tone="warn" role="alert">
        无法解码图片
        <button type="button" className="vc-btn vc-btn-sm" disabled={retrying} onClick={onRetry}>重试</button>
      </div> : <div className="vc-new-image">
        <img src={`data:${preview.mime};base64,${preview.data}`} alt={baseName(path)} onError={() => setImageError(true)} />
      </div>}
    </>;
  }
  const extension = /\.([^.\\/]+)$/.exec(path)?.[1].toUpperCase();
  return <>
    <div className="vc-bar">{extension ? `${extension} 文件` : "文件"} · {formatBytes(preview.size)}</div>
    <div className="vc-empty">{preview.kind === "tooLarge"
      ? `文件超过 ${formatBytes(preview.limit)} 预览上限`
      : "二进制文件暂不支持内嵌预览"}</div>
  </>;
}
