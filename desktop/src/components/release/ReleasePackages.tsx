import { useState } from "react";
import type { ReleaseDraft } from "../../hooks/useReleaseDraft";
import type { ReleaseEnv, ReleaseRow } from "../../lib/release";
import { baseName } from "../../lib/workspace";
import { Icon } from "../ui/icon";
import { Button } from "../ui/button";

const fields = [
  ["questionid", "问题单号"],
  ["tester", "测试人"],
  ["note", "备注"],
] as const;
function PackageRow({
  row,
  envs,
  edit,
  replace,
  remove,
}: {
  row: ReleaseRow;
  envs: ReleaseEnv[];
  edit: (patch: Partial<ReleaseRow>) => void;
  replace: () => void;
  remove: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const name = baseName(row.path);
  return (
    <div className="rw-file">
      <div className="rw-line">
        <div className="rw-box">
          <Icon name="package" size={20} />
        </div>
        <div className="rw-fn">
          <b className="rw-clip" title={row.path}>
            {name}
          </b>
          <small>
            {row.questionid && "问题单号 " + row.questionid}
            <button className="rw-link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              补充信息
              <Icon name={expanded ? "chevronDown" : "chevronRight"} />
            </button>
          </small>
        </div>
        {!!envs.length && (
          <label className="rw-dest">
            部署到
            <select
              aria-label={"部署到 · " + name}
              value={row.envId ?? ""}
              onChange={(e) => edit({ envId: e.target.value || null })}
            >
              <option value="">所有环境</option>
              {row.envId && !envs.some((e) => e.id === row.envId) && (
                <option value={row.envId} disabled>
                  环境已删除
                </option>
              )}
              {envs.map((e) => (
                <option value={e.id} key={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <Button variant="ghost" size="sm" onClick={replace}>
          替换
        </Button>
        <Button variant="ghost" size="icon" aria-label={"移除 " + name} onClick={remove}>
          <Icon name="close" />
        </Button>
      </div>
      {expanded && (
        <div className="rw-inputs">
          {fields.map(([key, label]) => (
            <label key={key}>
              {label}
              <input value={row[key]} onChange={(e) => edit({ [key]: e.target.value })} />
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

export function ReleasePackages({ draft, envs, hover }: { draft: ReleaseDraft; envs: ReleaseEnv[]; hover: boolean }) {
  const { rows, patch, pick, reset } = draft;
  const edit = (i: number, change: Partial<ReleaseRow>) =>
    patch({ rows: rows.map((row, k) => (k === i ? { ...row, ...change } : row)) });
  const many = rows.length > 1;
  return (
    <>
      <div className="rw-line">
        <h3>补丁包{many && "（" + rows.length + "）"}</h3>
        <button className="rw-link" onClick={() => void pick()}>
          <Icon name="plus" />
          添加补丁包
        </button>
      </div>
      <div className={"rw-files" + (hover ? " drag" : "")}>
        {rows.map((row, i) => (
          <PackageRow
            key={row.path}
            row={row}
            envs={many ? envs : []}
            edit={(p) => edit(i, p)}
            replace={() => void pick(i)}
            remove={() => (many ? patch({ rows: rows.filter((_, k) => i !== k) }) : reset())}
          />
        ))}
      </div>
    </>
  );
}

export function ReleaseTargets({ draft, envs }: { draft: ReleaseDraft; envs: ReleaseEnv[] }) {
  const { rows, targets, patch } = draft;
  const many = rows.length > 1;
  const warn = targets.length > 1;
  return (
    <>
      <h3>{many ? "本次部署环境" : "部署到哪个环境？"}</h3>
      {!many && (
        <div className="rw-choices">
          {[{ name: "所有环境", id: null }, ...envs].map((e) => (
            <button key={e.id ?? ""} aria-pressed={rows[0].envId === e.id} onClick={() => patch({ rows: [{ ...rows[0], envId: e.id }] })}>
              <i />
              {e.name}
            </button>
          ))}
        </div>
      )}
      {(warn || (many && targets.length > 0)) && (
        <div className={"rw-targets" + (warn ? " warn" : "")}>
          <Icon name={warn ? "alertTriangle" : "check"} />
          <span>
            将提交到 {targets.map((e) => e.name).join("、")}
            {warn && "，请核对发版范围。"}
          </span>
        </div>
      )}
    </>
  );
}
