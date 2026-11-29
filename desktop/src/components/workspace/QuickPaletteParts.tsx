import { useState, type ReactNode } from "react";
import { getKeymap, PALETTE_MODES, paletteKeysLabel, type PaletteMode } from "../../lib/keymap";
import type { Range } from "../../lib/fuzzy";

const SCOPE_LABELS: Partial<Record<PaletteMode, string>> = { file: "综合", search: "完整搜索", symbol: "文件符号" };

export function PaletteScopes({ mode, onChoose }: { mode: PaletteMode; onChoose: (mode: PaletteMode) => void }) {
  const [focusMode, setFocusMode] = useState(mode);
  const [keymap] = useState(getKeymap);
  return <div className="qp-scopes" role="toolbar" aria-label="搜索方式" onKeyDown={event => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const buttons = [...event.currentTarget.querySelectorAll("button")];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(index + step + buttons.length) % buttons.length]?.focus();
  }}>
    {PALETTE_MODES.map(({ mode: value, label }) => {
      const text = SCOPE_LABELS[value] ?? label;
      return <button key={value} type="button" tabIndex={focusMode === value ? 0 : -1}
        aria-pressed={value === mode} title={`${text}（${paletteKeysLabel(value, keymap)}）`}
        onFocus={() => setFocusMode(value)} onClick={() => onChoose(value)}>{text}</button>;
    })}
  </div>;
}

/** 把命中区间用 <mark> 圈出来。 */
export function Marked({ text, ranges }: { text: string; ranges?: Range[] }) {
  if (!ranges?.length) return <>{text}</>;
  const out: ReactNode[] = [];
  let at = 0;
  ranges.forEach(([a, b], i) => {
    if (a > at) out.push(text.slice(at, a));
    out.push(<mark key={i}>{text.slice(a, b)}</mark>);
    at = b;
  });
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}
