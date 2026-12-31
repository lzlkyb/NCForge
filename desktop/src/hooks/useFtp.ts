import { useEffect, useState } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  ftpList, ftpLocalHome, ftpLocalList, ftpTransfers, isFinished, onTransfers, remoteHome, ftpServers,
  type Transfer, type FtpServer,
} from "../lib/ftp";

export const SERVERS_KEY = ["ftp-servers"] as const;
export const TRANSFERS_KEY = ["ftp-transfers"] as const;
export const LOCAL_KEY = ["ftp-local"] as const;
export const remoteKey = (serverId: string) => ["ftp-remote", serverId] as const;

export function useFtpServers() {
  return useQuery({ queryKey: SERVERS_KEY, queryFn: ftpServers, staleTime: Infinity });
}

export function useLocalList(path: string | null) {
  return useQuery({ queryKey: [...LOCAL_KEY, path], queryFn: () => ftpLocalList(path ?? ""), enabled: path !== null, retry: false });
}

/** 远程目录不跟着窗口获焦自动刷新：每切回来一次就连一次服务器。 */
export function useRemoteList(serverId: string, path: string) {
  return useQuery({ queryKey: [...remoteKey(serverId), path], queryFn: () => ftpList(serverId, path), retry: false, refetchOnWindowFocus: false });
}

// 两栏的当前目录按环境存在组件外：切到别的页面再回来还在原来的目录。本地目录跨重启记住。
const localKey = (serverId: string) => `ncforge.ftp.localDir.${serverId}`;
const remoteDirs = new Map<string, string>();

/** 本地默认目录，没设就是用户目录。 */
export const localHome = (server: FtpServer) => (server.localDir ? Promise.resolve(server.localDir) : ftpLocalHome());

export function useLocalPath(server: FtpServer): [string | null, (p: string) => void] {
  const [path, setPath] = useState<string | null>(() => localStorage.getItem(localKey(server.id)));
  useEffect(() => { if (path === null) void localHome(server).then(setPath); }, [path, server]);
  return [path, (p) => { localStorage.setItem(localKey(server.id), p); setPath(p); }];
}

export function useRemotePath(server: FtpServer): [string, (p: string) => void] {
  const [path, setPath] = useState(() => remoteDirs.get(server.id) ?? remoteHome(server));
  return [path, (p) => { remoteDirs.set(server.id, p); setPath(p); }];
}

/** 环境改过（主机、默认目录等）：丢掉两栏记住的目录和缓存的列表，下次打开从新的默认目录重新列。 */
export function forgetDirs(qc: QueryClient, serverId: string) {
  localStorage.removeItem(localKey(serverId));
  remoteDirs.delete(serverId);
  qc.removeQueries({ queryKey: remoteKey(serverId) });
}

/** 传输队列由后端持有：首次取快照，之后只听事件（见 useFtpEvents），不轮询。 */
export function useTransfers(): Transfer[] {
  return useQuery({ queryKey: TRANSFERS_KEY, queryFn: ftpTransfers, refetchOnWindowFocus: false, refetchOnMount: "always" }).data ?? [];
}

/** 应用层只挂一次：切到别的页面时进度也不能丢。一项传完就刷新目标那一栏。 */
export function useFtpEvents() {
  const qc = useQueryClient();
  useEffect(() => {
    const off = onTransfers((items) => {
      const before = qc.getQueryData<Transfer[]>(TRANSFERS_KEY) ?? [];
      const wasDone = new Set(before.filter(isFinished).map((t) => t.id));
      for (const t of items.filter((t) => isFinished(t) && !wasDone.has(t.id))) {
        void qc.invalidateQueries({ queryKey: t.direction === "up" ? remoteKey(t.serverId) : LOCAL_KEY });
      }
      qc.setQueryData(TRANSFERS_KEY, items);
    });
    return () => void off.then((f) => f());
  }, [qc]);
}
