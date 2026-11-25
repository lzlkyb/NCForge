import { useCallback, useEffect, useMemo, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { onLocalSave } from "../../lib/localSaves";
import { onExternalJavaChanged } from "../../lib/externalJavaChanges";
import { initReviewMarks, syncReviewMarks } from "../../lib/reviewMarks";
import { getSvnWrite } from "../../lib/svnWrite";
import { svnStatus, svnInfo } from "../../lib/svn";
import { TreeSvnContext } from "./TreeSvnContext";
import { pathKey, svnCountParts, svnStatusCounts, treeSvnIndex } from "../../lib/treeSvn";
import { TOGGLE_CHANGES_EVENT } from "../../lib/treeFilter";

export function TreeSvnProvider({ root, children }: { root: string; children: ReactNode }) {
  const qc = useQueryClient();
  // 不传 root = 主工程（会话根）：svn_status 目前仍是单根扫描，
  // 按工程各问各的要等 F8/F9 与多根扫描一起上，否则 info 与 counts 会张冠李戴。
  const info = useQuery({ queryKey: ["svn-info", root], queryFn: () => svnInfo(), staleTime: 30_000, retry: false });
  // Shared with the review tool: no polling or separate scan per directory.
  const status = useQuery({ queryKey: ["svn-status", root], queryFn: () => svnStatus(), staleTime: 30_000, retry: false });
  useEffect(() => { initReviewMarks(); if (status.data) syncReviewMarks(status.data); }, [status.data]);
  const belongs = info.data && (pathKey(root) === pathKey(info.data.root) || pathKey(root).startsWith(pathKey(info.data.root) + "/"));
  useEffect(() => {
    if (!belongs) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const base = pathKey(root) + "/";
    const schedule = (paths: readonly string[]) => {
      if (!paths.some(path => pathKey(path).startsWith(base))) return;
      clearTimeout(timer);
      // Wait for the watcher to mark the affected SVN modules dirty before scanning.
      timer = setTimeout(() => {
        if (getSvnWrite(root)) return; // 写操作结束时已有一次状态刷新。
        void qc.invalidateQueries({ queryKey: ["svn-status", root] }, { cancelRefetch: false });
      }, 2200);
    };
    const stopSave = onLocalSave(path => schedule([path]));
    const stopExternal = onExternalJavaChanged(schedule);
    return () => { clearTimeout(timer); stopSave(); stopExternal(); };
  }, [belongs, qc, root]);
  const index = useMemo(() => treeSvnIndex(root, belongs ? status.data?.changes.groups.flatMap(g => g.items) ?? [] : []), [root, belongs, status.data]);
  const counts = useMemo(() => svnStatusCounts(index.files), [index.files]);
  const failed = info.isError || status.isError;
  const fetching = info.isFetching || status.isFetching;
  const errorText = failed ? String(info.error ?? status.error) : undefined;
  const refetchInfo = info.refetch, refetchStatus = status.refetch;
  const refresh = useCallback(() => {
    void refetchInfo();
    void refetchStatus();
    void qc.invalidateQueries({ queryKey: ["svn-file-commits", root] });
  }, [refetchInfo, refetchStatus, qc, root]);
  /**
   * `summary` 与整个 context value 都必须稳定。
   *
   * context 换了引用就会绕过 `TreeRow` 那批 `memo`，让展开着的成千行全部重渲染——
   * 而这里原本每渲染一次就造一个新对象 + 新元素，等于每次父组件抖动都白算一遍。
   *
   * 文案口径（2026-11-22）：一个数字 + 三种状态。扫描中保留上一次的数字，只加
   * 「扫描中」；失败给红点和「重试」；不在工作副本里就说清楚（刷新没有意义）。
   */
  const summary = useMemo(() => {
    if (failed) {
      return (
        <div className="wb-svn-summary" data-tone="bad">
          <span className="wb-svn-summary-main" title={errorText}>
            <span className="wb-status-dot" data-tone="bad" />SVN · 读取失败
          </span>
          <button type="button" disabled={fetching} onClick={refresh}>重试</button>
        </div>
      );
    }
    if (!belongs) {
      return (
        <div className="wb-svn-summary">
          <span className="wb-svn-summary-main" title="当前工程不在任何 SVN 工作副本内：这里没有可扫描的改动">
            SVN · 不在工作副本内
          </span>
        </div>
      );
    }
    const text = status.data ? svnCountParts(counts) : "SVN · 正在扫描…";
    const scope = status.data
      ? `扫描了 ${status.data.scanned} 个条目 · ${new Date(status.data.generatedAtMs).toLocaleTimeString()}`
      : undefined;
    return (
      <div className="wb-svn-summary">
        <span className="wb-svn-summary-main">
          {counts.total > 0 ? (
            <button type="button" className="wb-svn-chip" title={`${scope ?? ""}\n点一下只看有改动的文件，再点取消`}
              onClick={() => window.dispatchEvent(new Event(TOGGLE_CHANGES_EVENT))}>
              {text}
            </button>
          ) : (
            <span title={scope}>{text}</span>
          )}
          {fetching && status.data && <span className="wb-svn-scanning" title="正在重新扫描工作副本">· 扫描中</span>}
        </span>
        <button type="button" disabled={fetching} onClick={refresh}>刷新</button>
      </div>
    );
  }, [belongs, counts, errorText, failed, fetching, refresh, status.data]);
  const host = info.data?.host;
  const user = info.data?.user ?? null;
  const repositoryRoot = info.data?.repositoryRoot;
  const commitScope = useMemo(() => belongs && host !== undefined ? { root, repositoryRoot, host, user, client: qc } : undefined,
    [belongs, host, root, repositoryRoot, user, qc]);
  const value = useMemo(() => ({ ...index, summary, commitScope }), [index, summary, commitScope]);
  return <TreeSvnContext.Provider value={value}>{children}</TreeSvnContext.Provider>;
}
