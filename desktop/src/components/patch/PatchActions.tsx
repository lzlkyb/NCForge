import { useEffect, useRef, useState, type Ref } from "react";
import { Icon } from "../ui/icon";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { failureText } from "../../lib/friendlyError";
import type { TreeNode } from "../../lib/patchTree";
import { SqlAdder } from "./PatchFormFields";
import { StageTree } from "./StageTree";

/** 像绝对路径就行——真正的落盘校验在后端 `patch_set_out_dir`。 */
function looksAbsolute(v: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(v) || v.startsWith("/");
}

/**
 * 底部动作条：输出目录 / 挂 SQL / 阻断提示 / 生成按钮。
 *
 * 从 PatchWorkspace 抽出来是为了守住 300 行门禁——这条不是装饰：动作条里有自己的
 * 输入态（SQL 路径的编辑中状态），留在页面里会和页面的勾选态挤在一个组件，
 * 「哪个 state 归谁」就说不清了。
 */
export function PatchActions({
  dir,
  origin,
  onSaveDir,
  sqls,
  onSqls,
  blockedCount,
  deletedCount,
  building,
  progress,
  onCancel,
  count,
  zipName,
  canBuild,
  onBuild,
  onValidate,
  dirError,
  dirRef,
  buildBlock,
  reviewTree,
  reviewKey,
}: {
  dir: string;
  /** 当前路径是哪来的。只在「还没被人改过」时有值；null = 不解释。 */
  origin: { source: string; exists: boolean } | null;
  onSaveDir: (v: string) => Promise<void>;
  sqls: string[];
  onSqls: (next: string[]) => void;
  blockedCount: number;
  deletedCount: number;
  building: boolean;
  /** 出包进度：`done/total` 条目。刚点下去还没收到第一页时为 null。 */
  progress: { done: number; total: number } | null;
  onCancel: () => void;
  count: number;
  /** 出包后的文件名（由描述 + 日期算出），确认框里给用户对一遍。 */
  zipName: string;
  canBuild: boolean;
  onBuild: () => void;
  onValidate?: () => boolean;
  dirError?: string;
  dirRef?: Ref<HTMLInputElement>;
  buildBlock?: string | null;
  reviewTree?: TreeNode[];
  reviewKey?: string;
}) {
  // 输出目录用受控草稿：失焦只校验格式，落盘必须显式保存。
  // 以前 onBlur 直接调 onSaveDir——误敲一个路径、点到别处，配置就被改写、
  // 磁盘还多出一个目录，无确认无撤销。
  const [draft, setDraft] = useState(dir);
  const [confirmation, setConfirmation] = useState<{ key: string | undefined } | null>(null);
  const [savingDir, setSavingDir] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const savingDirRef = useRef(false);
  useEffect(() => setDraft(dir), [dir]);
  const dirty = draft.trim() !== dir;
  const error = saveError ?? dirError;
  const buildReason = buildBlock ?? (dirty ? "输出目录未保存，请先保存或撤销" : !dir ? "请选择输出目录" : count === 0 ? "请选择出包文件" : !canBuild ? "请填写改动描述后生成" : null);
  const reviewChanged = confirmation !== null && confirmation.key !== reviewKey;
  const confirmBlocked = !!buildBlock || reviewChanged || building || dirty;
  const guard = useRef({ reviewKey, confirmBlocked });
  guard.current = { reviewKey, confirmBlocked };

  const commitDir = () => {
    if (savingDirRef.current || building) return;
    const v = draft.trim();
    if (!v || !looksAbsolute(v)) {
      setSaveError("请输入绝对路径，例如 D:\\NC技术\\待上线补丁");
      inputRef.current?.focus();
      return;
    }
    if (v === dir) return;
    setSaveError(null);
    savingDirRef.current = true; setSavingDir(true);
    void onSaveDir(v).catch((x) => setSaveError(failureText("保存输出目录", x))).finally(() => { savingDirRef.current = false; setSavingDir(false); });
  };

  return (
    <div className="pk-actions">
      <div className="pk-action-meta">
      <div className="pk-action-meta pk-output-summary"><div className="pk-output-field"><div className="pk-out">
        <span>输出目录</span>
        <input
          aria-label="补丁输出目录"
          ref={node => { inputRef.current = node; if (typeof dirRef === "function") dirRef(node); else if (dirRef) (dirRef as { current: HTMLInputElement | null }).current = node; }}
          aria-invalid={!!error || undefined}
          aria-describedby={error ? "patch-dir-error" : undefined}
          value={draft}
          disabled={savingDir || building}
          placeholder="D:\\NC技术\\待上线补丁"
          spellCheck={false}
          onChange={(e) => { setDraft(e.target.value); setSaveError(null); }}
          onBlur={(e) => {
            const v = e.target.value.trim();
            if (v && !looksAbsolute(v)) setSaveError("请输入绝对路径，例如 D:\\NC技术\\待上线补丁");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) commitDir();
            if (e.key === "Escape" && !savingDir) { setDraft(dir); setSaveError(null); }
          }}
        />
        {dirty && (
          <>
            <button type="button" className="pk-link" disabled={savingDir || building} aria-busy={savingDir} onClick={commitDir}>
              {savingDir ? <><Icon name="spinner" size={16} className="animate-spin" />保存中</> : "保存"}
            </button>
            <button type="button" className="pk-link" disabled={savingDir || building} onClick={() => { setDraft(dir); setSaveError(null); }}>
              撤销
            </button>
          </>
        )}
        <OriginBadge origin={origin} />
      </div>{error && <p className="pk-field-error" id="patch-dir-error" role="alert">{error}</p>}</div>

      <div className="pk-sql" data-filled={sqls.length > 0 || undefined}>
        <Icon name="database" size={16} />
        {sqls.length === 0 ? (
          <span>没挂 SQL</span>
        ) : (
          sqls.map((s) => (
            <span key={s} className="pk-sql-item" title={s}>
              <span className="pk-sql-name">{s.split(/[\\/]/).pop()}</span>
              <button
                type="button"
                title="移除"
                onClick={() => onSqls(sqls.filter((p) => p !== s))}
              >
                <Icon name="close" size={16} />
              </button>
            </span>
          ))
        )}
        <SqlAdder onAdd={(p) => onSqls(sqls.includes(p) ? sqls : [...sqls, p])} />
      </div>

      </div><span className="pk-sp" />

      {blockedCount > 0 && (
        <span className="pk-pill" data-tone="bad">
          <Icon name="alert" size={16} />
          {blockedCount} 个阻断
        </span>
      )}
      {deletedCount > 0 && (
        <span className="pk-pill" data-tone="warn">
          <Icon name="alertTriangle" size={16} />
          {deletedCount} 个删除文件不进包
        </span>
      )}
      {building && (
        <>
          <span className="pk-live" role="status">
            {progress ? `正在写入 ${progress.done}/${progress.total} 个条目…` : "正在准备出包…"}
          </span>
          <button type="button" className="pk-link" onClick={onCancel}>
            取消出包
          </button>
        </>
      )}
      {dirty && draft.trim() && (
        <span className="pk-pill" data-tone="warn" title="输入框里是新的路径，但还没落盘：现在出包仍会打到旧目录">
          <Icon name="alertTriangle" size={16} />
          输出目录未保存
        </span>
      )}
      {!building && buildReason && <span className="pk-pill" data-tone="warn" role="status">{buildReason}</span>}
      </div><button
        type="button"
        className="pk-btn pk-btn-primary"
        // 草稿脏时必须挡住出包：输入框里明写着新路径，包却落到旧目录，事后很难发现。
        // 落盘是显式动作（见上面 commitDir 的注释），所以这里不替用户自动保存。
        disabled={building || savingDir || (!canBuild && !onValidate) || dirty || !!buildBlock}
        title={buildReason ?? undefined}
        onClick={() => { if (!onValidate || onValidate()) setConfirmation({ key: reviewKey }); }}
      >
        <Icon name="package" size={16} />
        {building ? "出包中…" : `生成补丁包（${count} 项）`}
      </button>
      <ConfirmDialog
        open={confirmation !== null}
        title={reviewTree ? "复核补丁清单" : "确认出包"}
        confirmLabel={`生成 ${count} 项`}
        confirmDisabled={confirmBlocked}
        description={
          <>
            会把这 <b>{count}</b> 个文件打进 <b>{zipName}</b>，落到 <code>{dir}</code>。
            同名包会先备份，出包后可以通过「回滚到出包前」恢复。
          </>
        }
        onCancel={() => setConfirmation(null)}
        onConfirm={() => {
          setConfirmation(null);
          // 确认框退场期间也可能收到新的扫描结果。
          if (!guard.current.confirmBlocked && guard.current.reviewKey === confirmation?.key) onBuild();
        }}
      >
        {reviewChanged || buildBlock ? <p role="status">{buildBlock ?? "清单已更新，请返回复核"}</p>
          : reviewTree && <div className="pk-review-tree"><StageTree nodes={reviewTree} hint="没有入包文件" /></div>}
      </ConfirmDialog>
    </div>
  );
}

/**
 * 输出目录的来源徽标。
 *
 * `config`（用户自己设的）与 `none`（空着，placeholder 已经说明问题）都不显示——
 * 只在「这个路径是程序猜的」时候解释，因为那才是用户需要对一下的地方。
 */
function OriginBadge({ origin }: { origin: { source: string; exists: boolean } | null }) {
  if (!origin || origin.source === "config" || origin.source === "none") return null;
  if (origin.source === "suggest") {
    return (
      <span
        className="pk-origin"
        data-tone="warn"
        title="工作台按工作副本位置猜的路径，现在还不存在。生成时会创建它；不想放这里就改成别的目录。"
      >
        <Icon name="alertTriangle" size={16} />
        建议目录 · 还不存在
      </span>
    );
  }
  return (
    <span className="pk-origin" title="这个路径是在工作副本附近自动找到的，不是手填的">
      自动找到
    </span>
  );
}
