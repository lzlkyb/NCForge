import { useCallback, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ftpServers, todayName, type FtpServer } from "../lib/ftp";
import { historyKey, launchHistory, launchSubmit, localFile, mergeFiles, uniqueNotes, verifyFile, type LaunchFile, type LaunchRecord } from "../lib/launch";
import { appErrorOf } from "../lib/ipcError";
import { pickFile } from "../lib/filePicker";
import { releaseErrorText, releasePickZips } from "../lib/release";
import { remoteKey, SERVERS_KEY } from "./useFtp";

export function useLaunch(enabled: boolean) {
  const qc = useQueryClient();
  const config = useQuery({ queryKey: SERVERS_KEY, queryFn: ftpServers, enabled, staleTime: Infinity, retry: false });
  const history = useQuery({ queryKey: historyKey, queryFn: launchHistory, enabled, retry: false, refetchOnWindowFocus: false });
  const [project, setProject] = useState("");
  const [chosenDate, setDate] = useState<string | null>(null);
  const date = chosenDate ?? todayName();
  const [files, setFiles] = useState<LaunchFile[]>([]);
  const [memo, setMemo] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<LaunchRecord[]>([]);
  const [authorDraft, setAuthor] = useState(() => localStorage.getItem("ncforge.launch.author"));
  const [progress, setProgress] = useState("");
  const [failure, setFailure] = useState<{ message: string; sha?: string } | null>(null);
  const locked = useRef(false);
  const servers = config.data?.servers ?? [];
  const server: FtpServer | undefined = project ? servers.find(s => s.id === project) : servers[0];
  const records = history.data ?? [];
  const sent = new Set(records.filter(r => r.submission && r.submission.project === server?.id).map(r => r.file.sha));
  const note = memo ?? uniqueNotes(files);
  const add = useCallback((batch: LaunchFile[]) => {
    if (!batch.length) return;
    setReceipt([]);
    setFailure(null);
    setFiles(prev => mergeFiles([...prev, ...batch]));
  }, []);
  const pick = useCallback(async (paths?: string[], description?: string) => {
    if (locked.current) return;
    locked.current = true;
    setProgress("正在核对补丁包…");
    setFailure(null);
    try {
      const batch = [];
      for (const path of paths ?? await releasePickZips(null)) batch.push(await localFile(path, description));
      add(batch);
    } catch (e) { setFailure({ message: releaseErrorText(e) }); }
    finally { setProgress(""); locked.current = false; }
  }, [add]);
  const remove = (sha: string) => {
    if (files.length === 1) setMemo(null);
    setFiles(prev => prev.filter(f => f.sha !== sha));
    setFailure(null);
  };
  const locate = async (file: LaunchFile) => {
    if (locked.current) return;
    locked.current = true;
    setProgress("正在核对原包…");
    try {
      const path = await pickFile({ title: "重新定位原补丁包", extensions: ["zip"] });
      if (!path) return;
      const verified = await verifyFile(file, path);
      setFiles(prev => prev.map(f => f.sha === file.sha ? { ...f, path: verified.path } : f));
      setFailure(null);
    } catch (e) { setFailure({ message: e instanceof Error ? e.message : releaseErrorText(e), sha: file.sha }); }
    finally { setProgress(""); locked.current = false; }
  };
  const submit = async (author: string) => {
    if (locked.current || history.isLoading || history.error || !server || !note.trim() || !author.trim() || !date || !files.length || files.some(f => sent.has(f.sha))) return;
    locked.current = true;
    setFailure(null);
    const done: LaunchRecord[] = [];
    try {
      // 每个包单独确认。中途失败只保留尚未提交的包，避免重试重复上传。
      for (const file of files) {
        setProgress("正在提交 " + (done.length + 1) + " / " + files.length);
        const result = await launchSubmit(server, date, author.trim(), file, note.trim());
        done.push(result);
        setFiles(prev => prev.filter(f => f.sha !== file.sha));
      }
      setMemo(null);
      setReceipt(done);
    } catch (e) {
      const err = appErrorOf(e);
      const file = files[done.length];
      const relocate = err?.code === "io.notFound" || (err?.code === "launch.changed" && err.message.startsWith(file.name));
      setFailure({
        message: (done.length ? "已提交 " + done.length + " 个，剩余补丁未完成。" : "") + releaseErrorText(e),
        sha: relocate ? file.sha : undefined,
      });
    } finally {
      void qc.invalidateQueries({ queryKey: historyKey });
      void qc.invalidateQueries({ queryKey: remoteKey(server.id) });
      setProgress("");
      locked.current = false;
    }
  };
  return { policy: config.data?.conflict ?? "ask", server, servers, setProject, date, setDate, files, note, setMemo, add, remove, pick, submit,
    authorDraft, setAuthor, progress, error: failure?.message, failed: failure?.sha, locate, records, sent, receipt, reset: () => { setReceipt([]); setDate(null); },
    configError: config.error, loading: config.isLoading, historyError: history.error, reading: history.isLoading };
}
export type Launch = ReturnType<typeof useLaunch>;
