import { Icon, type IconName } from "../ui/icon";
import { Button } from "../ui/button";
import { getKeymap, paletteKeysLabel, prettyChord, type PaletteMode } from "../../lib/keymap";
import { getBindingOverride } from "../../lib/keybindings";
import { fileFormat } from "../../lib/fileFormats";
import { WorkspaceGlyph } from "./WorkspaceGlyph";
import { openPalette } from "../../lib/paletteStore";
import { getRecent } from "../../lib/recentFiles";
import { baseName, dirName } from "../../lib/workspace";

/**
 * 没有打开任何文件时的编辑器空页：最近打开的文件 + 快捷键。
 * 以前只有一句「从左侧文件树打开一个文件」——不说还有别的路。
 */
export function EmptyEditor({ root, onOpen }: { root: string; onOpen: (path: string) => void }) {
  const keymap = getKeymap();
  const recent = getRecent(root).slice(0, 5);
  const rel = (p: string) => dirName(p).slice(root.length).replace(/^[\\/]+/, "");
  const actions: [string, PaletteMode, IconName][] = [
    ["全工程搜索", "search", "search"],
    ["转到类型", "type", "code"],
    ["命令面板", "cmd", "terminal"],
  ];
  return (
    <div className="wb-editor-empty">
      <div className="wb-empty-box">
        <div className="wb-empty-head">
          <div className="wb-empty-project">
            <h2>{baseName(root)}</h2>
            <p className="wb-empty-sub" title={root}>{root}</p>
          </div>
          <Button type="button" className="wb-empty-go" onClick={() => openPalette("file")}>
            <Icon name="search" size={16} />
            转到文件 <kbd>{paletteKeysLabel("file", keymap)}</kbd>
          </Button>
        </div>
        <div className="wb-empty-layout">
          <section className="wb-empty-section" aria-label="最近打开的文件">
            <h3 className="wb-empty-h">最近打开</h3>
            {recent.map((p) => {
              const kind = fileFormat(p);
              return (
                <button key={p} type="button" className="wb-empty-row wb-empty-file" onClick={() => onOpen(p)} title={p}>
                  <WorkspaceGlyph name={kind.icon} tone={kind.tone} />
                  <span className="wb-empty-file-meta">
                    <span className="wb-empty-name">{baseName(p)}</span>
                    <span className="wb-empty-mu">{rel(p) || "工作区根目录"}</span>
                  </span>
                </button>
              );
            })}
            {recent.length === 0 && <p className="wb-empty-note">暂无最近文件。从左侧资源树打开文件，或使用“转到文件”。</p>}
          </section>
          <section className="wb-empty-section" aria-label="编辑器快捷键">
            <h3 className="wb-empty-h">常用操作</h3>
            {actions.map(([label, mode, icon]) => (
              <button key={mode} type="button" className="wb-empty-row wb-empty-key" onClick={() => openPalette(mode)}>
                <Icon name={icon} size={16} />{label}<kbd>{paletteKeysLabel(mode, keymap)}</kbd>
              </button>
            ))}
            <p className="wb-empty-row wb-empty-key wb-layout-hint">切换侧栏 / 底部面板
              <kbd>{prettyChord(getBindingOverride("layout.side") ?? "ctrl+b")} / {prettyChord(getBindingOverride("layout.panel") ?? "ctrl+j")}</kbd>
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
