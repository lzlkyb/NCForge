import { DockRegion } from "../workspace/WorkbenchDock";
import { useMemo, useRef, useState } from "react";
import "../../patch.css";
import { Icon } from "../ui/icon";
import { FreshnessBadge } from "../ui/FreshnessBadge";
import { toast } from "../ui/toast";
import { PatchList } from "../patch/PatchList";
import { PatchNotices } from "../patch/PatchNotices";
import { StageTree } from "../patch/StageTree";
import { ItemDetail } from "../patch/ItemDetail";
import { ChangesMd } from "../patch/PatchChangesMd";
import { PatchActions } from "../patch/PatchActions";
import { BuildBanner } from "../patch/BuildBanner";
import { openReleasePage } from "../../lib/releaseJump";
import { TableCheck } from "../patch/TableCheck";
import { OutRootField } from "../patch/OutRootField";
import { PatchHealth } from "../patch/PatchHealth";
import { ReleaseLayer, ReleaseRecentTab } from "../release/ReleaseLayer";
import { PatchTabButtons, type PatchTab } from "../patch/PatchTabButtons";
import { useReleaseConnector } from "../../hooks/useReleaseConnector";
import { usePatchScan } from "../../hooks/usePatchScan";
import { usePatchBuild } from "../../hooks/usePatchBuild";
import { usePatchValidation } from "../../hooks/usePatchValidation";
import { PatchDescription } from "../patch/PatchFormFields";
import { useCheckGuard } from "../../hooks/useCheckGuard";
import { usePatchDraftPersist } from "../../hooks/usePatchDraftPersist";
import { loadPatchDraft } from "../../lib/patchDraft";
import { useWorkspaceRoot } from "../../lib/workspaceSession";
import { buildStageTree } from "../../lib/patchTree";
import { groupPatchOutputs, hasOutputConflict } from "../../lib/patchOutputs";
import {
  PATCH_RESCAN_REQUIRED,
  forceOf,
  selectablePaths,
  type FilterKey,
  type PatchItem,
} from "../../lib/patch";
import { keyOf } from "../../lib/svn";

/** 左侧 SVN 改动与右侧 ZIP 落位共用一套勾选状态。 */
export function PatchWorkspace({ onNavigate, onBack }: { onNavigate: (tab: string) => void; onBack?: () => void }) {
  // 页面是保活的：切工程时它不会自己重挂载。按 root 换 key 强制重来一遍，
  // 草稿状态机才能整体落到新工作区（旧草稿由 hook 在卸载时补写）。
  const root = useWorkspaceRoot();
  return <PatchPanel key={root ?? ""} root={root} onNavigate={onNavigate} onBack={onBack} />;
}

function PatchPanel({ root, onNavigate, onBack }: { root: string | null; onNavigate: (tab: string) => void; onBack?: () => void }) {
  const [initial] = useState(() => loadPatchDraft(root));
  /** 手动改判层：path → hyext / 标准层。层判错的唯一自救手段（见 ItemDetail）。 */
  const [layers, setLayers] = useState<Map<string, "hy" | "std">>(() => new Map(initial?.layers ?? []));
  const force = useMemo(() => forceOf(layers), [layers]);
  const { defaults, changes, candidates, deleted, scan, refresh } = usePatchScan(force);
  const build = usePatchBuild(defaults.data?.outDir ?? null, force, initial);
  const release = useReleaseConnector();

  // null 跟随扫描默认勾选，已保存的空集合仍表示用户明确全不勾。
  const [picked, setPicked] = useState<Set<string> | null>(() =>
    initial?.picked ? new Set(initial.picked) : null,
  );
  const [keyword, setKeyword] = useState("");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<PatchTab>("stage");
  const details = useRef<HTMLDetailsElement>(null);
  const [rejectedScan, setRejectedScan] = useState<string | null>(null);

  const items: PatchItem[] = useMemo(() => scan.data?.items ?? [], [scan.data]);
  // 重扫可能把已勾项变成阻断，两侧都以当前可选集合为准。
  const pickedSet = useMemo(() => {
    if (!picked) return new Set(selectablePaths(items));
    const normalized = new Set([...picked].map(keyOf));
    return new Set(items.filter(item => !item.blocked && normalized.has(keyOf(item.path))).map(item => item.path));
  }, [picked, items]);

  /** 改判某一层的判定（再点一次 = 回到自动）。 */
  const setLayer = (path: string, next: "hy" | "std" | null) => {
    setLayers((prev) => {
      const m = new Map(prev);
      if (next === null) m.delete(path);
      else m.set(path, next);
      return m;
    });
  };

  /**
   * 绝对路径 → SVN 字母。扫描 DTO 里没有这个字段（它不属于补丁规则）。
   * 键必须走 `keyOf` 归一化：candidates 的 path 是 Java `File.getPath()` 原样
   * （Windows 反斜杠），而 PatchItem.path 已被 Rust `pv::norm` 改成正斜杠。
   */
  const letters = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of candidates) m.set(keyOf(c.path), c.letter);
    return m;
  }, [candidates]);

  const chosen = useMemo(() => items.filter((it) => pickedSet.has(it.path)), [items, pickedSet]);
  const chosenPaths = useMemo(() => chosen.map(item => item.path), [chosen]);
  const plan = scan.data?.outputPlan;
  const outputs = useMemo(() => groupPatchOutputs(plan?.outputs ?? [], items), [plan, items]);
  const conflicts = outputs.filter(group => hasOutputConflict(group, pickedSet)).length;
  const scanKey = JSON.stringify([scan.dataUpdatedAt, plan?.revision]);
  const stale = rejectedScan === scanKey;
  const scanning = scan.isFetching || changes.isFetching;
  const err = scan.error ?? changes.error ?? null;
  const buildBlock = scanning ? "正在更新落位"
    : stale ? PATCH_RESCAN_REQUIRED
    : err || (!plan && items.length) ? "无法复核落位，请重扫改动"
    : conflicts ? `还有 ${conflicts} 处落位冲突，请选择来源或跳过`
    : null;
  const validation = usePatchValidation(build.desc, build.dir, chosen.length);
  // 扫描版本变化时，同一路径中的表引用也可能改变。
  const { setCheck, armed, setArmed, tablesMissing } = useCheckGuard(
    JSON.stringify([plan?.revision, chosenPaths]),
  );
  const tree = useMemo(() => buildStageTree(chosen, build.sqls), [chosen, build.sqls]);
  const current = items.find((it) => it.path === selected) ?? null;

  // 只在「显示值还是后端原样给的」时候标注来源；用户一改，来源就变成 config，不用再解释
  const origin = useMemo(() => {
    const d = defaults.data;
    if (!d || d.outDir !== build.dir) return null;
    return { source: d.outDirSource, exists: d.outDirExists };
  }, [defaults.data, build.dir]);

  const toggle = (path: string) => {
    toggleGroup([path], !pickedSet.has(path));
  };
  const toggleGroup = (paths: string[], on: boolean) => {
    const next = new Set(pickedSet);
    for (const p of paths) {
      if (on) next.add(p);
      else next.delete(p);
    }
    setPicked(next);
  };
  const choose = (paths: string[], source: string | null) => {
    const next = new Set(pickedSet);
    for (const path of paths) next.delete(path);
    if (source !== null) next.add(source);
    setPicked(next);
  };

  usePatchDraftPersist(root, build.desc, build.draft, build.sqls, picked, layers);

  const buildNow = () => {
    if (!plan || buildBlock || !validation.validate()) return;
    if (tablesMissing > 0 && !armed) {
      setArmed(true);
      toast(`有 ${tablesMissing} 张表在库里找不到，再点一次仍然生成`, "warning");
      return;
    }
    setArmed(false);
    void build.doBuild(chosenPaths, { files: items.map(item => item.path), revision: plan.revision })
      .then(result => { if (result === "rescan") setRejectedScan(scanKey); });
  };

  return (
    <div className="pk-page">
      <DockRegion region="toolbar"><div className="pk-head">
        {onBack && <button type="button" className="pk-btn pk-back" aria-label="返回版本控制" title="返回版本控制" onClick={onBack}><Icon name="arrowLeft" size={16} /></button>}
        <h1>补丁打包</h1>
        <PatchHealth />

        <span className="pk-sp" />
        {(scan.data || scan.isError) && (
          <FreshnessBadge
            state={scan.isFetching ? "loading" : scan.isError ? "error" : "live"}
            at={scan.data ? scan.dataUpdatedAt : null}
            label="补丁扫描"
            staleAfterMs={120_000}
            onRefresh={refresh}
          />
        )}
        <button type="button" className="pk-btn" disabled={scanning} onClick={refresh}>
          <Icon name="refresh" size={16} className={scanning ? "animate-spin" : undefined} />
          {scanning ? "扫描中…" : "重扫改动"}
        </button>
      </div></DockRegion>

      <DockRegion region="document">
        <PatchNotices error={err} problems={scan.data?.problems ?? []} />
        {build.result && <BuildBanner result={build.result} onRelease={(path, launch) => openReleasePage(path, launch, build.result?.description)} />}
        <ReleaseLayer release={release} onShowRecent={() => setTab("recent")} />
        <div className="pk-form-scroll">
        <section className="pk-form-sheet">
          <h2>生成补丁包</h2>
          <p>勾选本地改动，填写说明，生成可发版的 ZIP 包。</p>
          <h3>选择文件 <small>已选 {chosen.length} 项</small></h3>
        <PatchList
          error={validation.errors.files}
          focusRef={validation.filesRef}
          items={items}
          deleted={deleted}
          letters={letters}
          scanning={scan.isFetching}
          picked={pickedSet}
          keyword={keyword}
          filter={filter}
          selected={selected}
          onKeyword={setKeyword}
          onFilter={setFilter}
          onToggle={toggle}
          onToggleGroup={toggleGroup}
          onSelect={path => {
            setSelected(path);
            setTab("stage");
            // 用户可以手动折叠，重复点同一文件时也要再次展开并露出详情。
            if (details.current) {
              details.current.open = true;
              details.current.scrollIntoView?.({ block: "nearest" });
            }
          }}
        />
        <PatchDescription value={build.desc} onChange={build.setDesc} error={validation.errors.desc} inputRef={validation.descRef}/>
        <details ref={details} className="pk-options" open={!!conflicts || stale || !!selected || tab !== "stage" || !!tablesMissing}>
          <summary>打包详情与检查 <span title={build.zipName}>{build.zipName}</span></summary>
          <OutRootField value={defaults.data?.outRoot ?? null} detected={scan.data?.outRoots ?? []} candidates={defaults.data?.outRootCandidates ?? []} />
          <div className="pk-right">
          <div className="pk-tabs">
            <PatchTabButtons tab={tab} onTab={setTab} tablesMissing={tablesMissing} showRecent={!!release.envs} />
          </div>

          {tab === "stage" ? (
            <div className="pk-stage">
              {!plan && items.length > 0 ? <StageTree nodes={tree} hint="暂无可预览的落位" /> : <StageTree
                groups={outputs} picked={pickedSet} sqls={build.sqls}
                disabled={scanning || stale || !!err || build.building}
                hint={err ? "扫描失败，请重扫改动" : scanning ? "正在扫描落位…" : "暂无可预览的落位"}
                onToggleGroup={toggleGroup} onChoose={choose}
              />}
              {stale && <div className="pk-detail pk-detail-empty" role="status">
                {PATCH_RESCAN_REQUIRED}
                <button type="button" className="pk-link" onClick={refresh} disabled={scanning}>重新扫描落位</button>
              </div>}
              {current ? (
                <ItemDetail
                  item={current}
                  override={layers.get(current.path) ?? null}
                  onForce={(v) => setLayer(current.path, v)}
                />
              ) : (
                <div className="pk-detail pk-detail-empty">
                  <Icon name="info" size={16} />
                  点击上方文件名，查看模块、产物与落位依据
                </div>
              )}
            </div>
          ) : tab === "recent" ? (
            <ReleaseRecentTab release={release} />
          ) : tab === "md" ? (
            <ChangesMd
              draft={build.draft}
              onChange={(f, v) => build.setDraft((d) => ({ ...d, [f]: v }))}
              items={chosen}
              sqls={build.sqls}
            />
          ) : (
            <TableCheck files={chosenPaths} onResult={setCheck} onNavigate={onNavigate} />
          )}
        </div>
        </details>
        </section>
        </div>
      <PatchActions
        dirError={validation.errors.dir}
        dirRef={validation.dirRef}
        onValidate={validation.validate}
        dir={build.dir}
        origin={origin}
        onSaveDir={build.saveOutDir}
        sqls={build.sqls}
        onSqls={build.setSqls}
        blockedCount={scan.data?.blockedCount ?? 0}
        deletedCount={deleted.length}
        building={build.building}
        progress={build.progress}
        onCancel={build.doCancel}
        count={chosen.length}
        zipName={build.zipName}
        canBuild={chosen.length > 0 && !!build.desc.trim() && !!build.dir}
        buildBlock={buildBlock}
        reviewTree={tree}
        reviewKey={JSON.stringify([scanKey, chosenPaths, build.sqls, build.dir, build.zipName])}
        onBuild={buildNow}
      /></DockRegion>
    </div>
  );
}
