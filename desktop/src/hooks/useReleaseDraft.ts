import { useCallback, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  releaseSubmit,
  releasePickZips,
  releaseTargets,
  releaseErrorText,
  type ReleaseEnv,
  type ReleaseEnvResult,
  type ReleaseEnvs,
  type ReleaseRow,
} from "../lib/release";
import { addPackages, draftMemo, retryRows } from "../lib/releaseDraft";
import { pickFile } from "../lib/filePicker";
import { dirName } from "../lib/workspace";
import { RELEASE_RECENT_KEY } from "./useReleaseRecent";
import { historyKey } from "../lib/launch";
import { RELEASE_ENVS_KEY } from "./useReleaseEnvs";

interface Draft {
  rows: ReleaseRow[];
  memo: string | null;
  serial: boolean | null;
  restart: boolean;
}
const empty: Draft = { rows: [], memo: null, restart: false, serial: null };

interface Submission {
  targets: ReleaseEnv[];
  results: ReleaseEnvResult[];
}

function targetProblem(rows: ReleaseRow[], targets: ReleaseEnv[], previous: Submission | null) {
  if (rows.some((row) => row.envId !== null && !targets.some((t) => t.id === row.envId))) {
    return previous ? "重试的环境已删除，请新建发版。" : "所选环境已删除，请重新选择部署环境。";
  }
  // 设置里编辑环境会保留 id，重试不能把旧补丁发到另一台服务器。
  if (previous && targets.some((t) => previous.targets.find((old) => old.id === t.id)?.url !== t.url)) {
    return "服务器地址已变更，请新建发版并核对目标环境。";
  }
  return targets.some((t) => !t.hasSecret) ? "请先在发版环境设置中填写目标环境的个人密钥。" : "";
}

export function useReleaseDraft(config: ReleaseEnvs) {
  const [draft, setDraft] = useState(empty);
  const [submission, setSubmission] = useState<Submission | null>(null);
  const results = submission?.results ?? null;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const client = useQueryClient();
  const { rows, restart } = draft;
  const memo = draft.memo ?? draftMemo(rows);
  const serial = draft.serial ?? config.serial;
  const sending = results ? retryRows(rows, results) : rows;
  const targets = releaseTargets(config.envs, sending);
  const problem = targetProblem(sending, targets, submission);
  const patch = (change: Partial<Draft>) => {
    setError("");
    setDraft((prev) => ({ ...prev, ...change }));
  };
  const reset = useCallback((path?: string, description?: string) => {
    setError("");
    setSubmission(null);
    setDraft({ ...empty, memo: description?.trim() || null, rows: path ? addPackages([], [path]) : [] });
  }, []);
  const add = (paths: string[], replace?: number) => {
    if (!paths.length) return;
    try {
      patch({ rows: addPackages(rows, paths, replace) });
    } catch (e) {
      setError(releaseErrorText(e));
    }
  };
  const pick = async (replace?: number) => {
    setPicking(true);
    try {
      const directory = rows.length ? dirName(rows[replace ?? 0].path) : null;
      if (replace === undefined) add(await releasePickZips(directory));
      else {
        const path = await pickFile({ title: "替换补丁包", extensions: ["zip"], defaultPath: directory ?? undefined });
        if (path) add([path], replace);
      }
    } catch (e) {
      setError(releaseErrorText(e));
    } finally {
      setPicking(false);
    }
  };
  const submit = async () => {
    if (busy || picking || problem || !targets.length) return;
    setBusy(true);
    setError("");
    try {
      const replies = await releaseSubmit(memo, restart, serial, sending);
      setSubmission({
        targets: submission?.targets ?? targets,
        results: results ? results.map((r) => replies.find((next) => next.envId === r.envId) ?? r) : replies,
      });
      void client.invalidateQueries({ queryKey: historyKey });
      void client.invalidateQueries({ queryKey: RELEASE_RECENT_KEY });
      void client.invalidateQueries({ queryKey: RELEASE_ENVS_KEY });
    } catch (e) {
      setError(releaseErrorText(e));
    } finally {
      setBusy(false);
    }
  };
  return {
    rows,
    memo,
    serial,
    restart,
    targets,
    sending,
    results,
    busy,
    picking,
    error,
    problem,
    patch,
    reset,
    pick,
    add,
    submit,
  };
}
export type ReleaseDraft = ReturnType<typeof useReleaseDraft>;
