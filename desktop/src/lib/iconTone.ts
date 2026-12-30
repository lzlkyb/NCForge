import type { IconName, IconTone } from "../components/ui/icon";

/**
 * 图标「语义类别 → (字形, 色相)」的唯一真源。
 *
 * 为什么要单独一个文件：改造前 `components/db/ConnObjects.tsx` 与 `FavoriteSection.tsx`
 * 各写了一份 `PROCEDURE: "file"` 的映射，两边漂移时没人会发现。凡是要按类别取图标的地方
 * 都从这里取，禁止在组件里再写第二份。
 *
 * 色相口径（DESIGN.md R4.1）：色相只表达**对象类别**，不表达状态、不表达强调。
 * 同一色相可以承载同族的两个类别，但**形状必须不同**（过程/触发器都玫红，但一个是页+三角、
 * 一个是闪电）。不同族不得共用色相。改档位前先看 `index.css` 的 `@tokens-icon` 注释。
 */
export type IconSpec = { icon: IconName; tone: IconTone };

/** 数据库连接（树顶那一行）。金色圆柱 —— 与 DBX / Navicat 的「库」同口径。 */
export const DB_CONN: IconSpec = { icon: "database", tone: "amber" };

/** Schema / 命名空间 / 包路径。天蓝文件夹。 */
export const DB_SCHEMA: IconSpec = { icon: "folder", tone: "sky" };
export const RESOURCE_FOLDER: IconSpec = { icon: "folder", tone: "sky" };

/**
 * Oracle `all_objects.object_type` → 图标。
 *
 * 刻意**不含** TABLE / VIEW：这两个在树里是独立分组，`ConnTableRow` 直接取下面的常量，
 * 走不到这张表。`PACKAGE BODY` / `TYPE BODY` 也不单列（点开同名 PACKAGE 时源码页
 * 会把规范与实现分两段一起显示，见 `ConnObjects` 的注释）。
 */
const OBJECT_SPECS: Record<string, IconSpec> = {
  PACKAGE: { icon: "package", tone: "violet" },
  // 类型与包同族（都是 schema 里的可展开定义）所以同紫，但**形状必须不同**——
  // 曾经两者都用 package，等于「包」和「类型」在树上一模一样。
  TYPE: { icon: "layers", tone: "violet" },
  PROCEDURE: { icon: "procedure", tone: "rose" },
  FUNCTION: { icon: "function", tone: "teal" },
  TRIGGER: { icon: "trigger", tone: "rose" },
  SEQUENCE: { icon: "sequence", tone: "slate" },
  SYNONYM: { icon: "synonym", tone: "slate" },
};

/** 表：绿色网格。视图：紫色眼睛（沿用现有 eye 形状，只换色——形状已被肌肉记忆）。 */
export const DB_TABLE: IconSpec = { icon: "table", tone: "green" };
export const DB_VIEW: IconSpec = { icon: "eye", tone: "violet" };

/** 表的 kind 只有 TABLE / VIEW 两种（`TableInfo.kind`）。 */
export function tableSpec(kind: string): IconSpec {
  return kind === "VIEW" ? DB_VIEW : DB_TABLE;
}

/** 未登记的 otype 退回「包」形状 + 灰蓝：宁可没色彩，也不要给错语义。 */
export function objectSpec(otype: string | undefined): IconSpec {
  const hit = otype ? OBJECT_SPECS[otype] : undefined;
  return hit ?? { icon: "package", tone: "slate" };
}

/**
 * 左侧主导航每页的签名色。侧栏是全站唯一允许「一屏多个彩色点」的位置——
 * 一行只有一个图标，且它就是导航本身，不存在「抢焦点」的问题。
 */
const PAGE_TONES: Record<string, IconTone> = {
  files: "blue",
  svn: "rose",
  release: "green",
  db: "amber",
  meta: "violet",
  ftp: "teal",
  logs: "slate",
  settings: "slate",
};

export function pageTone(key: string): IconTone | undefined {
  return PAGE_TONES[key];
}
