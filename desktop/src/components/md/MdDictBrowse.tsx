import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { connectionKey } from "../../lib/dbResultContext";
import { dbPanelId, dbTabId } from "../../lib/dbPendingSessions";
import { useDbSelector, type DictTab } from "../../lib/dbStore";
import { DB_TABLE } from "../../lib/iconTone";
import { mdErrorText } from "../../lib/mdDict";
import {
  LOOKUP_KEYWORD_LIMIT, captureLookupTable, lookupTable, lookupTables, offlineMatches,
  type DictMode, type MdLookupTable,
} from "../../lib/mdDictBrowse";
import { useViewActive } from "../../lib/viewActivity";
import { Icon } from "../ui/icon";
import { Spinner } from "../ui/Spinner";
import { DockRegion } from "../workspace/WorkbenchDock";
import { MdDictBrowseDetails } from "./MdDictBrowseDetails";

const EMPTY_SNAPSHOT: MdLookupTable[] = [];
const LOOKUP_DELAY_MS = 200;

export function MdDictBrowse({ tab, mode, modeBar }: { tab: DictTab; mode: DictMode; modeBar: ReactNode }) {
  const connection = useDbSelector((s) => s.conns.find((item) => item.id === tab.connId) ?? null);
  const runtime = useDbSelector((s) => s.rt[tab.connId ?? ""]);
  const active = useViewActive();
  const client = useQueryClient();
  const id = connection?.id ?? null;
  const identity = connectionKey(connection);
  const schema = runtime?.currentSchema ?? runtime?.info?.schema ?? null;
  const connected = runtime?.status === "connected" && id !== null;
  const offline = mode === "offline";
  const [online, setOnline] = useState({ keyword: "", selected: null as { name: string; scope: string } | null });
  const [snapshotFilter, setSnapshotFilter] = useState({ keyword: "", selected: null as string | null });
  const [lookupKeyword, setLookupKeyword] = useState("");
  const keyword = online.keyword.trim();
  const scope = JSON.stringify([id, identity, schema]);
  const waiting = keyword !== lookupKeyword;
  const lookupEnabled = active && mode === "lookup" && connected && !waiting;
  const snapshotKey = useMemo(() => ["md-lookup-snapshot", tab.id, id, identity], [tab.id, id, identity]);

  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => setLookupKeyword(keyword), LOOKUP_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [waiting, keyword]);

  const index = useInfiniteQuery({
    queryKey: ["md-lookup-index", scope, lookupKeyword],
    enabled: lookupEnabled,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => lookupTables(id!, schema, lookupKeyword, pageParam),
    getNextPageParam: (page) => page.nextOffset ?? undefined,
    staleTime: 15_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const onlineRows = useMemo(() => {
    if (!lookupEnabled) return [];
    const rows = index.data?.pages.flatMap((page) => page.tables) ?? [];
    return [...new Map(rows.map((row) => [row.name, row] as const)).values()];
  }, [lookupEnabled, index.data]);
  const onlinePick = online.selected?.scope === scope ? online.selected.name : null;
  const onlineName = lookupEnabled ? onlinePick ?? onlineRows[0]?.name : undefined;
  const detail = useQuery({
    queryKey: ["md-lookup-table", scope, onlineName],
    enabled: lookupEnabled && onlineName !== undefined,
    queryFn: () => lookupTable(id!, schema, onlineName!),
    staleTime: 15_000,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const { data: snapshot } = useQuery({
    queryKey: snapshotKey,
    queryFn: () => EMPTY_SNAPSHOT,
    initialData: EMPTY_SNAPSHOT,
    enabled: false,
    gcTime: 30 * 60 * 1000,
  });
  const liveTable = lookupEnabled ? detail.data : undefined;
  useEffect(() => {
    if (liveTable) {
      client.setQueryData<MdLookupTable[]>(snapshotKey, (tables) =>
        captureLookupTable(tables ?? EMPTY_SNAPSHOT, liveTable));
    }
  }, [client, snapshotKey, liveTable]);

  if (mode === "document") return null;

  const savedTables = liveTable ? captureLookupTable(snapshot, liveTable) : snapshot;
  const snapshotKeyword = snapshotFilter.keyword.trim().toLowerCase();
  const offlineRows = offline ? snapshot.filter((table) => offlineMatches(table, snapshotKeyword)) : [];
  const offlineTable = offlineRows.find((table) =>
    table.name === (snapshotFilter.selected ?? onlinePick)) ?? offlineRows[offlineRows.length - 1];
  const table = offline ? offlineTable : liveTable;
  const rows = offline ? offlineRows : onlineRows;
  const selected = offline ? offlineTable?.name : onlineName;
  const status = offline
    ? snapshot.length === 0
      ? "在线打开表后，可在这里查看离线快照。"
      : rows.length === 0 ? "没有匹配的对象或字段，试试其他关键词。" : null
    : !connected
      ? "请先在数据库页连接一个已保存的数据库，再打开这个连接的数据字典。"
      : rows.length === 0 && !waiting && index.isSuccess ? "没有匹配的表，试试其他关键词。" : null;
  const busy = !offline && connected && (waiting || index.isPending && index.isFetching);
  const select = (name: string) => {
    const listed = rows.some((row) => row.name === name);
    if (offline) {
      setSnapshotFilter({ keyword: listed ? snapshotFilter.keyword : "", selected: name });
    } else {
      const next = listed ? online.keyword : name;
      setOnline({ keyword: next, selected: { name, scope } });
      if (!listed) setLookupKeyword(next.trim());
    }
  };

  return (
    <>
      <DockRegion region="sidebar">
        <div className="md-pick md-browse-side">
          <label className="md-browse-search">
            <Icon name="search" size={16} />
            <input
              className="dbx-inp"
              aria-label={offline ? "搜索离线对象或字段" : "查表名、中文名、元数据或类名"}
              placeholder={offline ? "搜索对象或字段" : "表名 / 中文名 / 类名"}
              spellCheck={false}
              maxLength={LOOKUP_KEYWORD_LIMIT}
              value={offline ? snapshotFilter.keyword : online.keyword}
              onChange={(event) => {
                const value = event.currentTarget.value;
                if (offline) setSnapshotFilter({ keyword: value, selected: null });
                else setOnline({ keyword: value, selected: null });
              }}
            />
          </label>
          <span className="md-hint" role="status">
            对象 · {rows.length}{offline && snapshot.length > 0 ? " / " + snapshot.length : ""}
          </span>
          <div className="md-browse-results" aria-busy={busy}>
            {rows.map((row) => (
              <button className="dbx-btn ghost md-browse-object" key={row.name} type="button"
                aria-current={row.name === selected || undefined} data-on={row.name === selected || undefined}
                onClick={() => select(row.name)}>
                <Icon name={DB_TABLE.icon} size={16} tone={DB_TABLE.tone} />
                <span>{row.name}{row.displayName && <small>{row.displayName}</small>}</span>
              </button>
            ))}
            {busy && <div className="md-fill" role="status"><Spinner size={16} /><p>正在查询表…</p></div>}
            {!offline && lookupEnabled && index.isError ? (
              <LookupProblem text={mdErrorText(index.error)} retry={() => {
                if (index.isFetchNextPageError) void index.fetchNextPage();
                else void index.refetch();
              }} />
            ) : status && <p className="md-browse-hint">{status}</p>}
            {!offline && lookupEnabled && !index.isError && index.hasNextPage && (
              <button className="dbx-btn ghost" type="button" disabled={index.isFetchingNextPage}
                onClick={() => void index.fetchNextPage()}>
                {index.isFetchingNextPage ? "正在加载…" : "加载更多"}
              </button>
            )}
            {!offline && lookupEnabled && index.data?.pages[index.data.pages.length - 1]?.truncated && (
              <p className="md-browse-hint">已达到查询上限，请缩小关键词范围。</p>
            )}
          </div>
        </div>
      </DockRegion>
      <DockRegion region="document">
        <div className="md-page" role="tabpanel" id={dbPanelId(tab.id)} aria-labelledby={dbTabId(tab.id)}>
          {modeBar}
          {table ? (
            <MdDictBrowseDetails key={JSON.stringify([scope, table.schema, table.name])} table={table}
              tabId={tab.id} connId={id} source={connection?.name ?? ""} offline={offline}
              archive={savedTables} onSelect={select} />
          ) : !offline && lookupEnabled && detail.isError ? (
            <LookupProblem text={mdErrorText(detail.error)} retry={() => void detail.refetch()} />
          ) : (
            <div className="md-fill" role="status">
              {!offline && (busy || detail.isFetching) && <Spinner size={16} />}
              <p>{!offline && detail.isFetching ? "正在读取字段和引用关系…" : status ??
                (offline ? "选择要查看的离线对象。" : "选择对象后可查看字段与引用关系。")}</p>
            </div>
          )}
        </div>
      </DockRegion>
    </>
  );
}

function LookupProblem({ text, retry }: { text: string; retry: () => void }) {
  return (
    <div className="md-fill" data-tone="bad" role="alert">
      <Icon name="alertTriangle" size={16} />
      <p>{text}</p>
      <button className="dbx-btn" type="button" onClick={retry}>重试</button>
    </div>
  );
}
