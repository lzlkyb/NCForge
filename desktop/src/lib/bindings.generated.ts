/**
 * ⚠️ 本文件由 `scripts/gen-bindings.mjs` 从 Rust 源码生成，**不要手改**。
 *
 * 来源：`src-tauri/src/**` 里带 `// @ts-mirror` 标记的结构体/枚举。改了 Rust 字段就重跑：
 *   npm run bindings:generate
 *
 * 与手写类型的相等性由 `src/lib/bindings.check.ts` 在 tsc 阶段钉住——
 * 那条断言就是「改一个 Rust 字段，`tsc` 当场红」的落点。
 */
/** src-tauri/src/config.rs:25 · 枚举 */
export type ShadowMode = "flat" | "single";

/** src-tauri/src/ftp/store.rs:16 · 枚举 */
export type FtpProtocol = "ftp" | "ftps" | "sftp";

/** src-tauri/src/ftp/store.rs:38 · 枚举 */
export type FtpEncoding = "auto" | "utf8" | "gbk";

/** src-tauri/src/ftp/store.rs:96 · 枚举 */
export type FtpQuickTarget = "today" | "home" | "current";

/** src-tauri/src/ftp/store.rs:110 · 枚举 */
export type FtpConflict = "ask" | "overwrite" | "skip";

/** src-tauri/src/md_dict/browse.rs:327 · 枚举 */
export type MdLookupReferenceKind = "foreignKey" | "ncClass";
/** src-tauri/src/commands/system.rs:63 · request */
export interface ConfigPatch {
  autostart_enabled?: boolean;
  deploy_on_start?: boolean;
  auto_compile?: boolean;
  auto_compile_incremental?: boolean;
  auto_compile_external?: boolean;
  incremental_stat?: boolean;
  adopt_existing?: boolean;
  prewarm_index?: boolean;
  persistent_worker?: boolean;
  build_parallel?: number;
  hotswap_enabled?: boolean;
  hotswap_auto?: boolean;
}

/** src-tauri/src/config.rs:43 · response */
export interface AppConfig {
  autostart_enabled: boolean;
  workspace_root: string | null;
  nc_home: string | null;
  server_heap_mb: number | null;
  client_heap_mb: number | null;
  hotwebs: string[] | null;
  svn_user: string | null;
  svn_password_dpapi: string | null;
  patch_out_dir: string | null;
  patch_out_root: string | null;
  db_url: string | null;
  db_user: string | null;
  db_password_dpapi: string | null;
  db_conns: DbConnConfig[];
  db_active: string | null;
  db_conns_init: boolean;
  lang_enabled: boolean;
  lang_auto_start: boolean;
  lang_xmx_mb: number | null;
  lang_formatter_xml: string | null;
  lang_shadow_mode: "flat" | "single";
  lang_binding_resolver: boolean;
  deploy_on_start: boolean;
  hotswap_enabled: boolean;
  hotswap_auto: boolean;
  auto_compile: boolean;
  auto_compile_incremental: boolean;
  auto_compile_external: boolean;
  incremental_stat: boolean;
  adopt_existing: boolean;
  prewarm_index: boolean;
  persistent_worker: boolean;
  build_parallel: number;
  linked_overrides: LinkedOverrideConfig[];
  workspace_dir: string | null;
  project_working_set: string[] | null;
  project_members: ProjectMemberConfig[] | null;
  release_envs: ReleaseEnvConfig[];
  release_send_serial: boolean;
  ftp_servers: FtpServer[];
  ftp_conflict: "ask" | "overwrite" | "skip";
}

/** src-tauri/src/config.rs:266 · response */
export interface ReleaseEnvConfig {
  id: string;
  name: string;
  url: string;
  user: string;
  secretDpapi: string | null;
}

/** src-tauri/src/config.rs:282 · response */
export interface ProjectMemberConfig {
  name: string;
  path: string;
}

/** src-tauri/src/config.rs:294 · response */
export interface LinkedOverrideConfig {
  action: string;
  target: string;
  dir: string | null;
}

/** src-tauri/src/config.rs:318 · response */
export interface DbConnConfig {
  id: string;
  name: string;
  env: string;
  source: string;
  url: string;
  user: string;
  propDs: string | null;
  passwordDpapi: string | null;
  autoCommit: boolean;
  engine: string;
  note: string;
  defaultSchema: string;
  noStmtCache: boolean;
  group: string;
  color: string;
  keepAliveSec: number;
  initSql: string;
}

/** src-tauri/src/ftp/store.rs:49 · response */
export interface FtpServer {
  id: string;
  name: string;
  protocol: "ftp" | "ftps" | "sftp";
  host: string;
  port: number;
  user: string;
  root: string;
  localDir: string;
  encoding: "auto" | "utf8" | "gbk";
  uploadSuffix: string;
  todayDir: boolean;
  quickTarget: "today" | "home" | "current";
  passwordDpapi: string | null;
  fingerprint: string | null;
}

/** src-tauri/src/ftp/store.rs:122 · response */
export interface FtpConfig {
  servers: FtpServer[];
  conflict: "ask" | "overwrite" | "skip";
}

/** src-tauri/src/md_dict/browse.rs:272 · response */
export interface MdLookupHit {
  name: string;
  displayName: string;
}

/** src-tauri/src/md_dict/browse.rs:280 · response */
export interface MdLookupPage {
  tables: MdLookupHit[];
  nextOffset: number | null;
  truncated: boolean;
}

/** src-tauri/src/md_dict/browse.rs:308 · response */
export interface MdLookupField {
  name: string;
  displayName: string;
  type: string;
}

/** src-tauri/src/md_dict/browse.rs:318 · response */
export interface MdLookupClass {
  id: string;
  name: string;
  fullName: string;
}

/** src-tauri/src/md_dict/browse.rs:337 · response */
export interface MdLookupReference {
  sourceTable: string;
  sourceColumn: string;
  targetTable: string;
  targetColumn: string;
  kind: "foreignKey" | "ncClass";
}

/** src-tauri/src/md_dict/browse.rs:348 · response */
export interface MdLookupTable {
  name: string;
  displayName: string;
  schema: string;
  metadataId: string;
  resid: string;
  classes: MdLookupClass[];
  fields: MdLookupField[];
  references: MdLookupReference[];
  notes: string[];
}

/** src-tauri/src/md_dict/browse_export.rs:21 · request */
export interface MdLookupExportDoc {
  source: string;
  generated: string;
  tables: MdLookupTable[];
}
