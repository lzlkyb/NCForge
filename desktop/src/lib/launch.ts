import { invoke } from "./tauri";
import { newReleaseRow, type ReleaseEnvResult } from "./release";
import { draftMemo } from "./releaseDraft";
import type { FtpServer } from "./ftp";

export interface Artifact {
  path: string;
  name: string;
  size: number;
  sha: string;
  issue: string;
  note: string;
}
export interface LaunchFile extends Artifact { sources: string[] }
export interface LaunchRecord {
  file: Artifact;
  at: number;
  env: string;
  ok: boolean;
  detail: string;
  submission: { project: string; author: string; remote: string; sources: string[] } | null;
}
export const historyKey = ["launch-history"] as const;
export const launchHistory = () => invoke<LaunchRecord[]>("launch_history");
export const inspectZip = (path: string) => invoke<Artifact>("launch_inspect", { path });
export function launchSubmit(server: FtpServer, date: string, author: string, patch: LaunchFile, note: string) {
  const { sources, ...file } = patch;
  return invoke<LaunchRecord>("launch_submit", { input: { server, date, author, sources, file: { ...file, note } } });
}
export function fromResults(results: ReleaseEnvResult[]) {
  return mergeFiles(results.flatMap((r) => r.ok ? (r.artifacts ?? []).map((f) => ({ ...f, sources: [r.name] })) : []));
}
export async function localFile(path: string, description?: string): Promise<LaunchFile> {
  const row = newReleaseRow(path);
  const data = await inspectZip(path);
  return { ...data, issue: row.questionid, note: description || draftMemo([row]), sources: [] };
}
export function mergeFiles(files: LaunchFile[]) {
  const unique = new Map<string, LaunchFile>();
  for (const file of files) {
    const prev = unique.get(file.sha);
    if (!prev) unique.set(file.sha, file);
    else unique.set(file.sha, { ...(prev.sources.length ? prev : file), sources: [...new Set([...prev.sources, ...file.sources])] });
  }
  return [...unique.values()];
}
export const totalBytes = (files: { size: number }[]) => files.reduce((n, f) => n + f.size, 0);
export const uniqueNotes = (files: Artifact[]) => [...new Set(files.map(f => f.note || f.name))].join("；");
export const authorOf = (name: string) => /^.*__(.+)__[0-9]{6}_[a-f0-9]{12}\.zip$/i.exec(name)?.[1] ?? "—";
export async function verifyFile(file: Artifact, path = file.path) {
  const actual = await inspectZip(path);
  if (actual.sha !== file.sha) throw new Error("版本不一致，请选择测试发版时的原补丁包。");
  return { ...file, path };
}
