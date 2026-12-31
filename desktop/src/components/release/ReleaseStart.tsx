import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { openPatchPage } from "../../lib/svnSession";

function Art() {
  return (
    <svg className="rw-art" width="148" height="91" viewBox="0 0 148 91" fill="none" aria-hidden="true">
      <ellipse cx="74" cy="78" rx="46" ry="6" fill="currentColor" opacity=".075" />
      <g stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
        <path d="M23 29h8m-4-4v8M116 14h6m-3-3v6M119 58h9m-4.5-4.5v9M16 62h4m-2-2v4" opacity=".46" />
        <path d="M44 30 73 16 102 30 102 64 73 79 44 64Z" fill="hsl(var(--card))" />
        <path d="M44 30 73 45 73 79 44 64Z" fill="currentColor" fillOpacity=".10" />
        <path d="M73 45 102 30 102 64 73 79Z" fill="currentColor" fillOpacity=".23" />
        <path d="M55 25 84 39 84 51 91 47 91 36 62 21Z" fill="currentColor" fillOpacity=".35" strokeWidth="1.3" />
        <path d="M51 58l10 5m-10 0 5 2.5" strokeWidth="2" />
        <circle cx="99" cy="28" r="16" stroke="hsl(var(--card))" strokeWidth="3.5" fill="hsl(var(--primary-solid))" />
        <path d="M99 35V21m-6 6 6-6 6 6" stroke="hsl(var(--primary-solid-foreground))" strokeWidth="2.3" />
      </g>
    </svg>
  );
}
export function Steps({ at, issue }: { at: number; issue: boolean }) {
  return (
    <div className="rw-steps">
      {["选择补丁包", "确认环境", "提交发版"].map((label, i) => (
        <div className={issue && i === 2 ? "issue" : i < at ? "done" : i === at ? "active" : ""} key={label}>
          <span>{issue && i === 2 ? "!" : i < at ? <Icon name="check" size={16} /> : i + 1}</span>
          {label}
        </div>
      ))}
    </div>
  );
}

export function ReleaseStart({ hover, picking, pick, chooseTests }: { hover: boolean; picking: boolean; pick: () => void; chooseTests?: () => void }) {
  return (
    <div className={"rw-drop" + (hover ? " drag" : "")}>
      <Art />
      <h2>{hover ? "松开鼠标添加补丁包" : "将补丁包拖到这里"}</h2>
      <p>支持 ZIP 格式，可一次添加多个补丁包</p>
      <div className="rw-actions">
        {chooseTests && <Button size="lg" disabled={picking} onClick={chooseTests}><Icon name="history" />从测试发版记录选择</Button>}
        <Button size="lg" variant={chooseTests ? "outline" : "default"} onClick={pick} disabled={picking}>
          <Icon name="folder" />
          {chooseTests ? "选择本地补丁包" : "选择补丁包"}
        </Button>
      </div>
      <small>
        还没有补丁包？
        <button className="rw-link" onClick={openPatchPage}>
          去打包
          <Icon name="arrowRight" />
        </button>
      </small>
    </div>
  );
}
