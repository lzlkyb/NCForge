import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Icon } from "../ui/icon";
import { InlineNotice } from "../ui/notice";
import { ContextMenu } from "../workspace/ContextMenu";
import { releaseErrorText } from "../../lib/release";
import { childPath, clickSelect, formatSize, formatTime, type Listing } from "../../lib/ftp";
import type { Side } from "../../hooks/usePaneDrag";

export type PaneCommand = "transfer" | "open" | "refresh" | "mkdir" | "mkdirEnter" | "rename" | "delete";

const ROW = "ftp-entry grid grid-cols-[minmax(0,1fr)_80px_128px] items-center gap-2 px-3";

/**
 * 一栏文件列表（本地或远程）。只管展示、选择、快捷键和右键菜单；真正的操作交给 `onCommand`，
 * 由上层带着两栏各自的当前目录去做。操作用的目录一律是列表返回的 `listing.path`。
 */
export function FilePane({ side, title, path, listing, error, loading, selected, dropHint, errorAction, quick,
  onSelect, onOpen, onCommand, onDragStart, wasDrag }: {
  side: Side;
  title: ReactNode;
  /** 要去的目录（输入框里显示的）。 */
  path: string;
  listing: Listing | undefined;
  error: unknown;
  loading: boolean;
  selected: string[];
  /** 拖拽悬停在这一栏上时的提示，如「松开上传 2 项到 /patch」。 */
  dropHint: string | null;
  errorAction?: ReactNode;
  /** 路径框后面的快速跳转按钮（默认目录、今天）。 */
  quick?: ReactNode;
  onSelect: (names: string[]) => void;
  onOpen: (path: string) => void;
  onCommand: (cmd: PaneCommand) => void;
  onDragStart: (e: PointerEvent, count: number) => void;
  wasDrag: () => boolean;
}) {
  const remote = side === "remote";
  const [typed, setTyped] = useState(path);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  // 已选中的行上按下不立即改选择（可能是要拖走多项），松开且没拖动时才只选这一行
  const pending = useRef<string | null>(null);
  useEffect(() => setTyped(listing?.path ?? path), [listing?.path, path]);

  const entries = listing?.entries ?? [];
  const names = entries.map((e) => e.name);
  const parent = listing?.parent ?? null;
  const open = (name: string) => listing && onOpen(childPath(side, listing.path, name));
  const one = selected.length === 1 ? entries.find((e) => e.name === selected[0]) : undefined;
  const run = (cmd: PaneCommand) => { setMenu(null); onCommand(cmd); };

  const down = (e: PointerEvent, i: number) => {
    if (e.button !== 0) return;
    const name = names[i];
    const mods = { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey };
    pending.current = null;
    if (mods.ctrl || mods.shift) {
      onSelect(clickSelect(names, selected, i, anchor, mods));
      if (!mods.shift) setAnchor(i);
      return;
    }
    if (selected.includes(name)) pending.current = name;
    else { onSelect([name]); setAnchor(i); }
    onDragStart(e, selected.includes(name) ? selected.length : 1);
  };
  const click = (i: number) => {
    if (pending.current === names[i] && !wasDrag()) { onSelect([names[i]]); setAnchor(i); }
    pending.current = null;
  };
  const context = (e: MouseEvent, name?: string) => {
    e.preventDefault();
    e.stopPropagation();
    if (name === undefined) onSelect([]);
    else if (!selected.includes(name)) onSelect([name]);
    setMenu({ x: e.clientX, y: e.clientY });
  };
  const key = (e: KeyboardEvent) => {
    // 菜单是 portal，但 React 事件仍冒泡到这里；菜单开着时按键归菜单
    if (menu || e.target instanceof HTMLInputElement) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const act = (fn: () => void) => { e.preventDefault(); fn(); };
    if (e.key === "F5") act(() => onCommand("refresh"));
    else if (e.key === "F2" && one) act(() => onCommand("rename"));
    else if (e.key === "Delete" && selected.length) act(() => onCommand("delete"));
    // 焦点在工具栏按钮上时 Enter 是点按钮，不是进文件夹
    else if (e.key === "Enter" && one?.isDir && e.target === e.currentTarget) act(() => open(one.name));
    else if (e.key === "Backspace" && parent !== null) act(() => onOpen(parent));
    else if (ctrl && e.key.toLowerCase() === "a") act(() => onSelect(names));
  };

  const count = selected.length ? `${selected.length} 项` : undefined;
  return <div data-pane={side} tabIndex={0} onKeyDown={key} onContextMenu={(e) => context(e)}
    aria-label={remote ? "远程目录" : "本地目录"} className="ftp-pane" data-over={dropHint ? true : undefined}>
    <div className="flex min-h-6 items-center gap-2 px-3 pt-2 text-xs text-muted-foreground">{title}</div>
    <div className="flex items-center gap-1 border-b px-2 py-1.5">
      <Button variant="ghost" size="icon" aria-label="上级目录" disabled={parent === null} onClick={() => parent !== null && onOpen(parent)}>
        <Icon name="arrowUp" size={16} /></Button>
      <Input className="h-8 flex-1 font-mono text-xs" aria-label="路径" value={typed} spellCheck={false}
        placeholder={remote ? "/" : "此电脑"} onChange={(e) => setTyped(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") onOpen(typed.trim()); }} />
      {quick}
      <Button variant="ghost" size="icon" aria-label="刷新" onClick={() => onCommand("refresh")}><Icon name="refresh" size={16} /></Button>
    </div>
    <div className={`${ROW} border-b py-1.5 text-xs text-muted-foreground`}><span>名称</span><span className="text-right">大小</span><span>修改时间</span></div>
    <div className="h-[44vh] min-h-[220px] select-none overflow-y-auto text-sm" onClick={(e) => { if (e.target === e.currentTarget) onSelect([]); }}>
      {error ? <div className="flex flex-col gap-2 p-3"><InlineNotice variant="error">{releaseErrorText(error)}</InlineNotice>{errorAction}</div>
        : !listing ? <p className="p-3 text-xs text-muted-foreground">{loading ? "读取中…" : ""}</p>
        : <>
          {parent !== null && <div className={`${ROW} py-1.5 text-muted-foreground`} onDoubleClick={() => onOpen(parent)}>
            <span className="inline-flex items-center gap-2"><Icon name="folder" size={16} />..</span></div>}
          {entries.map((e, i) => <div key={e.name} data-name={e.name} role="row" aria-selected={selected.includes(e.name)}
            className={`${ROW} cursor-default py-1.5 ${selected.includes(e.name) ? "bg-primary/10" : "hover:bg-muted/60"}`}
            onPointerDown={(ev) => down(ev, i)} onClick={() => click(i)} onContextMenu={(ev) => context(ev, e.name)}
            onDoubleClick={() => e.isDir && open(e.name)}>
            <span className="inline-flex min-w-0 items-center gap-2">
              <Icon name={e.isDir ? "folder" : "file"} size={16} className={`shrink-0 ${e.isDir ? "text-primary" : "text-muted-foreground"}`} />
              <span className="truncate" title={e.name}>{e.name}</span></span>
            <span className="text-right text-xs text-muted-foreground">{e.isDir ? "" : formatSize(e.size)}</span>
            <span className="text-xs text-muted-foreground">{formatTime(e.modified)}</span>
          </div>)}
          {!entries.length && <p className="p-3 text-xs text-muted-foreground">（空文件夹）</p>}
        </>}
    </div>
    {dropHint && <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-md bg-primary px-3 py-1 text-xs text-primary-foreground shadow">{dropHint}</div>}
    {menu && <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={[
      remote
        ? { icon: "download", label: "下载到本地目录", hint: count, disabled: !selected.length, onSelect: () => run("transfer") }
        : { icon: "upload", label: "上传到远程目录", hint: count, disabled: !selected.length, onSelect: () => run("transfer") },
      ...(remote ? [] : [{ icon: "folder" as const, label: "打开", disabled: !listing?.path, onSelect: () => run("open") }]),
      { icon: "refresh", label: "刷新", hint: "F5", onSelect: () => run("refresh") },
      // 本地栏在「此电脑」（盘符列表）里不能建目录
      { icon: "plus", label: "创建目录", disabled: !listing?.path, onSelect: () => run("mkdir") },
      { icon: "plus", label: "创建目录并进入", disabled: !listing?.path, onSelect: () => run("mkdirEnter") },
      { icon: "pencil", label: "重命名", hint: selected.length > 1 ? "只能单选" : "F2", disabled: !one, separator: true, onSelect: () => run("rename") },
      { icon: "trash", label: remote ? "删除" : "删除（移到回收站）", hint: "Del", danger: true, disabled: !selected.length, onSelect: () => run("delete") },
    ]} />}
  </div>;
}
