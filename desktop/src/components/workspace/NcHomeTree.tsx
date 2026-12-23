import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { getLinkedFileIndex, toEntry } from "../../lib/fileIndex";
import { friendlyError } from "../../lib/friendlyError";
import { RESOURCE_FOLDER } from "../../lib/iconTone";
import { libraryUri, parseLibraryUri } from "../../lib/libraryFiles";
import { requestLogFollow } from "../../lib/logFollowRequest";
import { listNcHome, type NcHomeEntry } from "../../lib/nchomeBrowse";
import { requestOpenFile } from "../../lib/openFileRequest";
import { openPalette } from "../../lib/paletteStore";
import { ncHomeProbe } from "../../lib/server";
import { requestSettingsSection } from "../../lib/settingsJump";
import { baseName } from "../../lib/workspace";
import { workspaceEpoch } from "../../lib/workspaceEpoch";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { Menu, MenuItem } from "../ui/Menu";
import { toast } from "../ui/toast";
import "./nchome-tree.css";

interface BrowserProps {
  workspaceRoot: string;
  activePath: string | null;
  onOpen: (uri: string) => Promise<boolean>;
}

interface DirectoryProps extends BrowserProps {
  source: string;
  directory: string;
  depth: number;
}

const rowInset = (depth: number, extra = 0): CSSProperties =>
  ({ "--wb-tree-pad": `${8 + depth * 14 + extra}px` }) as CSSProperties;

function Disclosure({ name, depth, expanded, controls, onToggle, root }: {
  name: string; depth: number; expanded: boolean; controls: string; onToggle: () => void; root?: boolean;
}) {
  return <button type="button" className="wb-row" style={rowInset(depth)} aria-expanded={expanded}
    aria-controls={expanded ? controls : undefined} onClick={onToggle} title={name}>
    <Icon name={expanded ? "chevronDown" : "chevronRight"} size={16} aria-hidden="true" />
    <Icon name={RESOURCE_FOLDER.icon} size={16} tone={RESOURCE_FOLDER.tone} aria-hidden="true" />
    <span className="wb-row-name">{name}</span>{root && <span className="wb-nchome-tag">只读</span>}
  </button>;
}

function DirectoryRow({ name, ...props }: DirectoryProps & { name: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <>
    <Disclosure name={name} depth={props.depth} expanded={open} controls={id} onToggle={() => setOpen(!open)} />
    {open && <div id={id} role="group" aria-label={name}>
      <DirectoryListing {...props} depth={props.depth + 1} />
    </div>}
  </>;
}

function FileRow({ name, kind, workspaceRoot, source, directory, depth, activePath, onOpen }: DirectoryProps & NcHomeEntry) {
  const entry = directory ? `${directory}/${name}` : name;
  const blocked = kind === "blocked";
  const uri = libraryUri({ source, entry, archive: false, ncHomeWorkspace: workspaceRoot });
  const active = uri === activePath;
  return <button type="button" className="wb-row" style={rowInset(depth, blocked ? 0 : 18)} disabled={blocked}
    aria-current={active || undefined} data-active={active || undefined} onClick={() => void onOpen(uri)}
    title={blocked ? `${name} · NCHOME 禁止访问链接和特殊条目` : entry}>
    <Icon name={blocked ? "alertTriangle" : name.endsWith(".class") ? "code" : "file"} size={16} aria-hidden="true" />
    <span className="wb-row-name">{name}</span>{blocked && <span className="wb-nchome-tag">已阻断</span>}
  </button>;
}

function useDirectoryListing(workspaceRoot: string, source: string | null, directory: string, configuredSource?: string) {
  return useQuery({
    queryKey: ["nchome-directory", workspaceRoot, source, directory, configuredSource],
    queryFn: async ({ signal }) => {
      const rows = await listNcHome(workspaceRoot, source, directory);
      signal.throwIfAborted();
      return rows;
    },
    // A reopened branch reads the disk again, and an old scope cannot resurrect child rows.
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

function DirectoryListing(props: DirectoryProps) {
  const listing = useDirectoryListing(props.workspaceRoot, props.source, props.directory);
  return <DirectoryContents {...props} listing={listing} />;
}

function DirectoryContents({ listing, ...props }: DirectoryProps & { listing: ReturnType<typeof useDirectoryListing> }) {
  const inset = rowInset(props.depth);
  if (listing.isPending) return <div className="wb-nchome-note" style={inset} role="status">正在读取目录…</div>;
  if (listing.isError) return <div className="wb-nchome-note" style={inset}>
    <span role="status" className="wb-nchome-error">无法读取目录 · {friendlyError(listing.error)}</span>
    <Button type="button" variant="link" size="sm" onClick={() => void listing.refetch()}>重试</Button>
  </div>;
  if (!listing.data.entries.length) return <div className="wb-nchome-note" style={inset} role="status">空目录</div>;
  return listing.data.entries.map(row => row.kind === "directory"
    ? <DirectoryRow key={row.name} {...props} name={row.name} directory={props.directory ? `${props.directory}/${row.name}` : row.name} />
    : <FileRow key={row.name} {...props} {...row} />);
}

function NcHomeTarget({ source }: { source: string | undefined }) {
  const label = source ? baseName(source) || source : "NC 环境";
  const openSettings = () => {
    requestSettingsSection("NC 环境");
    window.dispatchEvent(new CustomEvent("ncforge-navigate", { detail: "settings" }));
  };
  return <div className="wb-nchome-target">
    <Menu align="left" portal trigger={(open, toggle) =>
      <Button type="button" variant="secondary" aria-label={`NCHOME 目标 ${label}`}
        aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
        <span className="wb-row-name">{label}</span>
        <Icon name="chevronDown" size={16} aria-hidden="true" />
      </Button>
    }>{close => <MenuItem label="打开 NC 环境设置" icon="settings" onClick={() => { close(); openSettings(); }} />}</Menu>
    {source && <code title={source}>{source}</code>}
  </div>;
}

function LocateSource({ workspaceRoot, name }: { workspaceRoot: string; name: string }) {
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => pending.current?.abort(), []);
  const locate = async () => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    const epoch = workspaceEpoch();
    const isCurrent = () => !controller.signal.aborted && epoch === workspaceEpoch();
    try {
      const result = await getLinkedFileIndex(workspaceRoot);
      if (!isCurrent()) return;
      const projects = result.projects ?? [{ root: workspaceRoot, files: result.files }];
      const matches = new Set(projects.flatMap(project => project.files
        .filter(path => baseName(path) === name)
        .map(path => toEntry(project.root, path).path)));
      if (matches.size === 1 && !result.truncated && !result.errors?.length) {
        requestOpenFile({ path: [...matches][0] });
      } else if (matches.size || result.truncated || result.errors?.length) {
        openPalette("file", name);
      } else {
        toast(`当前工作区未找到 ${name}`, "info");
      }
    } catch (e) {
      if (isCurrent()) toast(`无法查找同名源码：${friendlyError(e)}`, "error");
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  return <button type="button" className="wb-row" style={rowInset(1)} aria-busy={busy || undefined} aria-disabled={busy || undefined}
    onClick={() => void locate()}><Icon name="search" size={16} aria-hidden="true" />
    <span className="wb-row-name">{busy ? "正在查找同名源码…" : "定位同名源码"}</span>
  </button>;
}

function FileActions({ workspaceRoot, source, activePath }: { workspaceRoot: string; source: string; activePath: string | null }) {
  const active = activePath && parseLibraryUri(activePath);
  if (!active || active.ncHomeWorkspace !== workspaceRoot || active.source !== source) return null;
  if (active.entry.endsWith(".class")) {
    const name = baseName(active.entry).replace(/(?:\$[^.]*)?\.class$/, ".java");
    return <LocateSource key={activePath} workspaceRoot={workspaceRoot} name={name} />;
  }
  if (!/^nclogs\/.*\.log$/i.test(active.entry)) return null;
  return <button type="button" className="wb-row" style={rowInset(1)}
    onClick={() => {
      requestLogFollow(source + "/" + active.entry);
      window.dispatchEvent(new CustomEvent("ncforge-navigate", { detail: "logs" }));
    }}>
    <Icon name="activity" size={16} aria-hidden="true" /><span className="wb-row-name">打开日志跟随</span>
  </button>;
}

function BrowseRoot(props: BrowserProps) {
  // The settings page publishes a new root here after saving. Subscribe without running its
  // service/JDK probes: browsing also works when parts of the installation are unavailable.
  const config = useQuery({ queryKey: ["nc-home"], queryFn: () => ncHomeProbe(), enabled: false });
  const listing = useDirectoryListing(props.workspaceRoot, null, "", config.data?.root);
  const source = listing.data?.source;
  return <>
    <NcHomeTarget source={source} />
    <DirectoryContents key={source} {...props} source={source ?? ""} directory="" depth={1} listing={listing} />
    {!listing.isError && source && <FileActions workspaceRoot={props.workspaceRoot} source={source} activePath={props.activePath} />}
  </>;
}

export function NcHomeTree({ open, onToggle, ...props }: BrowserProps & { open: boolean; onToggle: () => void }) {
  const id = useId();
  return <section className="wb-nchome" aria-label="NCHOME 只读资源">
    <Disclosure name="NCHOME" depth={0} expanded={open} controls={id} onToggle={onToggle} root />
    {open && <div id={id}><BrowseRoot key={props.workspaceRoot} {...props} /></div>}
  </section>;
}
