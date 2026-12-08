import { useEffect, useState, useSyncExternalStore } from "react";
import { collectDisplayDiagnostics } from "../../lib/displayDiagnostics";
import { DISPLAY_REFERENCE_VERSION, DISPLAY_SAMPLES, DISPLAY_WEIGHTS } from "../../lib/displayReference";
import { codeFontFamily, getFontRevision, subscribeFonts, uiFontFamily } from "../../lib/fonts";
import { Button } from "../ui/button";
import { Modal } from "../ui/Modal";
import "./display-reference.css";

type Snapshot = Awaited<ReturnType<typeof collectDisplayDiagnostics>>;
const fontStatus: Record<string, string> = { loaded: "加载成功", missing: "未匹配到内置字体", error: "加载失败" };

export function DisplayReferenceDialog({ open, onClose, onExport }: {
  open: boolean; onClose: () => void; onExport: () => void;
}) {
  const fontRevision = useSyncExternalStore(subscribeFonts, getFontRevision);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setSnapshot(null);
    void collectDisplayDiagnostics().then(result => { if (active) setSnapshot(result); });
    return () => { active = false; };
  }, [open, revision, fontRevision]);
  const captured = snapshot && "fonts" in snapshot ? snapshot : null;
  return <Modal open={open} onClose={onClose} animation="fade" ariaLabel="文字清晰度对照" className="modal-surface display-reference">
    <header><h2>文字清晰度对照</h2><p>在两台电脑打开本页，使用相同主题、密度与远程桌面缩放，对照下列固定文字。</p></header>
    <div className="display-reference-body">
      <p className="display-reference-note">样本 v{DISPLAY_REFERENCE_VERSION} · 固定 13px · 原始尺寸。这里只显示对照字体，不修改软件字体设置。</p>
      {([['内置界面字体', uiFontFamily()], ['内置代码字体', codeFontFamily()],
        ['系统界面字体（对照）', '"Segoe UI", "Microsoft YaHei UI", sans-serif']] as const).map(([label, family]) =>
        <section key={label} aria-label={label} className="display-reference-group">
          <h3>{label}</h3>
          <div className="display-reference-specimens">{DISPLAY_WEIGHTS.map(weight => <div className="display-reference-row" key={weight}>
            <span className="display-reference-weight">{weight}</span>
            <div className="display-reference-text" style={{ fontFamily: family, fontWeight: weight }}>
              <p>{DISPLAY_SAMPLES.chinese}</p><p>{DISPLAY_SAMPLES.latin}</p>
            </div>
          </div>)}</div>
        </section>)}
      <section aria-label="当前采样信息" className="display-reference-group" aria-busy={!snapshot}>
        <h3>当前采样信息</h3>
        <div role="status" aria-live="polite">
          {!snapshot ? <p>正在检查内置字体与缩放…</p> : !captured ? <p>当前环境无法完成采样；可导出诊断包继续排查。</p> : <>
            <p>设备像素比 {captured.devicePixelRatio} · 视口缩放 {captured.viewport.scale ?? "未知"} · {captured.viewport.width} × {captured.viewport.height}</p>
            {captured.fonts.probe.status === "timeout" ? <p>字体检查超时，可重新采样或导出诊断包。</p> : captured.fonts.probe.status === "unsupported" ? <p>当前环境不支持字体加载检查。</p> : captured.fonts.probe.probes.map(probe =>
              <p key={probe.family}>{probe.family}：{fontStatus[probe.status] ?? "未知"}</p>)}
          </>}
        </div>
        <p className="display-reference-note">加载成功只代表固定样本匹配到字体，不能证明最终抗锯齿或远程画面一致。系统对照行也可能使用系统回退字体。</p>
      </section>
    </div>
    <footer><Button variant="outline" onClick={onClose}>关闭</Button><Button variant="outline" disabled={!snapshot} onClick={() => setRevision(value => value + 1)}>重新采样</Button><Button onClick={onExport}>导出诊断包</Button></footer>
  </Modal>;
}
