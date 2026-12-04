import type { MetaDocument } from "../../hooks/useMetaDocuments";
import { draftChanged } from "../../lib/metaDraft";
import { Icon } from "../ui/icon";
import { useRef } from "react";
import { SelectionIndicator } from "../ui/SelectionIndicator";

export function MetaDocumentTabs({ documents, active, locked, counts, onSelect, onClose }: {
  documents: MetaDocument[]; active: string; locked: boolean;
  /** 当前文档的校验汇总：塞进活动页签，省掉标题工具行里的一块。 */
  counts?: { error: number; warn: number; info: number };
  onSelect: (doc: MetaDocument) => void; onClose: (key: string) => void;
}) {
  const strip = useRef<HTMLElement>(null);
  return <nav ref={strip} className="meta-document-tabs" aria-label="打开的元数据文档">
    <SelectionIndicator container={strip} value={`${active}:${documents.map(doc => doc.key).join("|")}`} selector='.meta-document-tab.is-active' variant="tab" />
    {documents.map((doc) => <div key={doc.key} className={`meta-document-tab ${doc.key === active ? "is-active" : ""}`}>
      <button type="button" disabled={locked} onClick={() => onSelect(doc)} aria-current={doc.key === active ? "page" : undefined} title={doc.entry.path}>
        <Icon name="metaFile" size={16} /><span>{doc.entry.displayName || doc.entry.name}</span>
        {/* 解析失败的组件与老 bmf 没有显示名，此时主标签已经是文件名，再挂一次就成了「X X」。 */}
        {doc.entry.displayName && doc.entry.displayName !== doc.entry.name && <span className="meta-tab-file">{doc.entry.name}</span>}
        {doc.draft.steps.length > 0 && <span className="meta-tab-n" title={`${doc.draft.steps.length} 步待保存`}>{doc.draft.steps.length}</span>}
        {doc.key === active && counts && (counts.error > 0 || counts.warn > 0) && <span className="meta-tab-sev" title={`${counts.error} 错误 · ${counts.warn} 警告 · ${counts.info} 提示`}>
          {counts.error > 0 && <b className="sev-error">{counts.error}</b>}{counts.warn > 0 && <b className="sev-warn">{counts.warn}</b>}
        </span>}
        {(draftChanged(doc.draft) || (locked && doc.key === active)) && <span className="meta-draft-dot" aria-label={draftChanged(doc.draft) ? "待保存" : "编辑中"} />}
      </button>
      <button type="button" disabled={locked} className="meta-document-close" aria-label={`关闭 ${doc.entry.name}`} onClick={() => onClose(doc.key)}><Icon name="close" size={16} /></button>
    </div>)}
  </nav>;
}
