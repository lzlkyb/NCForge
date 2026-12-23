import type { LibraryText } from "./libraryFiles";
import { invoke } from "./tauri";

export interface NcHomeEntry {
  name: string;
  kind: "directory" | "file" | "blocked";
}

export interface NcHomeDirectory {
  source: string;
  entries: NcHomeEntry[];
}

export const listNcHome = (workspaceRoot: string, source: string | null, directory: string) =>
  invoke<NcHomeDirectory>("nchome_list_dir", { workspaceRoot, source, directory });

export const readNcHomeFile = (workspaceRoot: string, source: string, entry: string) =>
  invoke<LibraryText>("nchome_read_file", { workspaceRoot, source, entry });
