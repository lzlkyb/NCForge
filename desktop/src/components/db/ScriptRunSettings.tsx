import { useEffect, useState } from "react";
import "../../db-script-run.css";
import { Icon } from "../ui/icon";
import { Modal } from "../ui/Modal";
import { connOf, type SqlTab } from "../../lib/dbStore";
import {
  COMMIT_CHOICES, DEFAULT_SCRIPT_POLICY, loadScriptPolicy, saveScriptPolicy, type ScriptPolicy,
} from "../../lib/scriptRunOptions";
import type { ScriptOnError } from "../../lib/dbStore";
import type { ScriptResultMode } from "../../lib/scriptRun";

/**
 * 脚本执行设置：出错怎么办、什么时候提交、结果长什么样。
 *
 * 两条入口共用这一份实现：回执页里就地展开（不新开弹窗、不遮编辑器），
 * 以及工具条「脚本执行设置」——第一次执行前也要能改，不能非跑一次才见得着。
 * 三条默认值都等于改造前的行为；按连接记住上次的选择，生产库上「跳过并继续」回落成「停止」。
 */
export function ScriptRunSettings({ tab, running, defaultOpen }: { tab: SqlTab; running: boolean; defaultOpen?: boolean }) {
  const env = connOf(tab.connId)?.env;
  const [policy, setPolicy] = useState<ScriptPolicy>(() => loadScriptPolicy(tab.connId, env));
  const [open, setOpen] = useState(!!defaultOpen);
  useEffect(() => setPolicy(loadScriptPolicy(tab.connId, env)), [tab.connId, env]);
  const apply = (patch: Partial<ScriptPolicy>) => {
    const next = { ...policy, ...patch };
    setPolicy(next);
    saveScriptPolicy(tab.connId, next, env);
  };
  // 本次已经按开跑时的策略在跑：改设置只对下一次生效，说清楚，别让人以为改了就变了。
  const note = running ? "本次执行已按开跑时的策略在跑，改动从下一次执行开始生效。" : undefined;
  return <details className="dbsr-set" open={open} onToggle={(event) => {
    const el = event.currentTarget as HTMLDetailsElement;
    if (el.open !== open) setOpen(el.open);
  }}>
    <summary title="出错时怎么办、什么时候提交">
      <Icon name="settings" size={16} />
      脚本执行设置
    </summary>
    <div className="dbsr-set-body">
      <fieldset disabled={running}>
        <legend>出错时</legend>
        {(["stop", "rollback", "ignore"] as ScriptOnError[]).map((value) => <label key={value} className="dbsr-radio">
          <input type="radio" name={`onError-${tab.id}`} checked={policy.onError === value}
            onChange={() => apply({ onError: value })} />
          <span>
            {value === "stop" ? "停止" : value === "rollback" ? "停止并回滚到脚本开始" : "跳过并继续"}
            <em>{value === "stop" ? "已执行的改动留在事务里，由你决定提交还是回滚（默认）"
              : value === "rollback" ? "撤掉本次脚本已执行的部分；DDL 无法撤销，会先告知"
                : "失败的逐条记进失败表，最后一起给你"}</em>
          </span>
        </label>)}
      </fieldset>
      <fieldset disabled={running}>
        <legend>提交</legend>
        <div className="dbsr-chips">
          {COMMIT_CHOICES.map((n) => <button key={n} type="button" aria-pressed={policy.commitEvery === n}
            className="dbsr-chip" onClick={() => apply({ commitEvery: n })}>
            {n === 0 ? "脚本结束" : `每 ${n} 条`}
          </button>)}
        </div>
        <p className="dbsr-hint">整段一个事务，跑完在事务条点提交。逐条提交实测慢 3.6ms/条，不建议。</p>
      </fieldset>
      <fieldset disabled={running}>
        <legend>结果</legend>
        <div className="dbsr-chips">
          {(["auto", "each"] as ScriptResultMode[]).map((value) => <button key={value} type="button"
            aria-pressed={policy.result === value} className="dbsr-chip"
            onClick={() => apply({ result: value })}>
            {value === "auto" ? "脚本回执" : "每条一个"}
          </button>)}
        </div>
        <p className="dbsr-hint">超过 10 条时默认汇总成一张回执；≤10 条仍是每条一个结果，跟以前一样。</p>
      </fieldset>
      {note && <p className="dbsr-hint" role="status">{note}</p>}
      {policy.onError === "ignore" && env === "prod" && <p className="dbsr-hint bad">
        生产库上不记忆「跳过并继续」，每次都会回落成「停止」。
      </p>}
      <div className="dbsr-set-foot">
        <span>默认值：{DEFAULT_SCRIPT_POLICY.onError === policy.onError && DEFAULT_SCRIPT_POLICY.commitEvery === policy.commitEvery && DEFAULT_SCRIPT_POLICY.result === policy.result ? "全部为默认" : "已按上次选择"}</span>
        <button type="button" className="dbx-lk" onClick={() => apply(DEFAULT_SCRIPT_POLICY)}>恢复默认</button>
      </div>
    </div>
  </details>;
}

/**
 * 工具条入口：第一次执行前也要能改策略——回执页只有跑过之后才存在。
 *
 * 用现成的 `Modal`，不新造弹层机制；跑的过程中打开时整块禁用（本次已按开跑时的
 * 策略在跑，改不了）。
 */
export function ScriptSettingsDialog({ tab, running, onClose }: { tab: SqlTab; running: boolean; onClose: () => void }) {
  return <Modal open onClose={onClose} className="modal-surface dbx-dlg sm" ariaLabel="脚本执行设置" zIndex={1050}>
    <div className="hd"><Icon name="settings" size={16} />脚本执行设置</div>
    <div className="bd one">
      <ScriptRunSettings tab={tab} running={running} defaultOpen />
    </div>
    <div className="ft">
      <span className="dbx-sp" />
      <button type="button" className="dbx-btn pri" data-autofocus onClick={onClose}>完成</button>
    </div>
  </Modal>;
}
