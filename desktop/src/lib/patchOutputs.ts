import type { PatchItem, PatchOutput } from "./patch";

export type OutputCandidate = PatchOutput & { item: PatchItem };

export interface OutputGroup {
  path: string;
  candidates: OutputCandidate[];
  /** 批选仅能选整个源码组无冲突的落位。 */
  batchSource: string | null;
}

export function groupPatchOutputs(outputs: PatchOutput[], items: PatchItem[]): OutputGroup[] {
  const itemByPath = new Map(items.map(item => [item.path, item]));
  const targets = new Map<string, OutputGroup>();
  const primary = new Set<string>();
  for (const output of outputs) {
    const item = itemByPath.get(output.source);
    if (!item) continue;
    const candidate = { ...output, item };
    primary.add(output.target.toLowerCase());

    // 映射还要覆盖源码和内部类。即使主类名不同，它们也可能撞在别组的文件上。
    const entries = new Map(output.entries.map(path => [path.toLowerCase(), path]));
    entries.set(output.target.toLowerCase(), output.target);
    for (const [key, path] of entries) {
      const group = targets.get(key) ?? { path, candidates: [], batchSource: null };
      group.candidates.push(candidate);
      targets.set(key, group);
    }
  }

  const competing = new Set<string>();
  const groups: OutputGroup[] = [];
  for (const [key, group] of targets) {
    const { candidates } = group;
    if (candidates.length > 1) {
      for (const candidate of candidates) competing.add(candidate.source);
    }
    // 同一主类的共用伴随文件随组处理。跨主类的冲突单独显示，方便定位和取舍。
    const crossGroup = candidates.some(candidate => candidate.target.toLowerCase() !== candidates[0].target.toLowerCase());
    if (primary.has(key) || crossGroup) groups.push(group);
  }

  for (const group of groups) {
    const candidate = group.candidates[0];
    if (!candidate.item.blocked && !candidate.predicted && !competing.has(candidate.source)) {
      group.batchSource = candidate.source;
    }
  }
  return groups;
}

export function hasOutputConflict(group: OutputGroup, picked: ReadonlySet<string>): boolean {
  return group.candidates.filter(candidate => picked.has(candidate.source)).length > 1;
}

export function filterPatchOutputs(
  groups: OutputGroup[], picked: ReadonlySet<string>, query: string, pending: boolean,
): OutputGroup[] {
  const keyword = query.trim().replace(/\\/g, "/").toLowerCase();
  return groups.filter(group => {
    if (pending && !hasOutputConflict(group, picked) && !group.candidates.every(candidate => candidate.item.blocked)) {
      return false;
    }
    return group.path.toLowerCase().includes(keyword) || group.candidates.some(candidate =>
      [candidate.item.rel, candidate.source, ...candidate.entries].some(path => path.toLowerCase().includes(keyword)),
    );
  });
}
