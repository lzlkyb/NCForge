import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { baseName } from "../../lib/workspace";
import { SCOPES, type ReleaseRow } from "../../lib/release";

/** 提交对话框里的补丁包表。第一行是刚出的包，不能移除。 */
export function ReleaseRowsTable({ rows, busy, onChange, onRemove, onAdd }: {
  rows: ReleaseRow[];
  busy: boolean;
  onChange: (index: number, patch: Partial<ReleaseRow>) => void;
  onRemove: (index: number) => void;
  onAdd: () => void;
}) {
  return <div className="rl-field">
    <span>补丁包（{rows.length}）</span>
    <table className="rl-table">
      <colgroup><col /><col style={{ width: 116 }} /><col style={{ width: 92 }} /><col style={{ width: 84 }} /><col style={{ width: 130 }} /><col style={{ width: 32 }} /></colgroup>
      <thead><tr><th>文件</th><th>范围</th><th>问题清单号</th><th>测试人</th><th>备注</th><th /></tr></thead>
      <tbody>{rows.map((row, i) => <tr key={row.path}>
        <td className="rl-file" title={row.path}>{baseName(row.path)}</td>
        <td><select className="rl-control" aria-label="部署范围" value={row.scope} disabled={busy}
          onChange={(e) => onChange(i, { scope: Number(e.target.value) })}>
          {SCOPES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select></td>
        <td><input className="rl-control" aria-label="问题清单号" value={row.questionid} disabled={busy} spellCheck={false}
          onChange={(e) => onChange(i, { questionid: e.target.value })} /></td>
        <td><input className="rl-control" aria-label="测试人" value={row.tester} disabled={busy}
          onChange={(e) => onChange(i, { tester: e.target.value })} /></td>
        <td><input className="rl-control" aria-label="备注" value={row.note} disabled={busy}
          onChange={(e) => onChange(i, { note: e.target.value })} /></td>
        <td>{i > 0 && <Button variant="ghost" size="icon" aria-label={`移除 ${baseName(row.path)}`} disabled={busy} onClick={() => onRemove(i)}>
          <Icon name="trash" size={16} />
        </Button>}</td>
      </tr>)}</tbody>
    </table>
    <div className="rl-add">
      <button type="button" className="pk-link" disabled={busy} onClick={onAdd}><Icon name="plus" size={16} />添加已有补丁包…</button>
      <span className="rl-hint">默认带刚出的这一包；可从输出目录再选几个 zip</span>
    </div>
  </div>;
}
