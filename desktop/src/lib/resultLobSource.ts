/**
 * 取大文本完整值需要的上下文。结果集只带 8K 预览，用户点「加载完整值」时
 * 后端按 `sql` 重查第 `row_index` 行、取 `column` 那一列。
 *
 * `slot` 必须与执行这条 SQL 时是同一条会话，否则默认 schema / 事务上下文对不上。
 *
 * 放在 lib 里而不是 `ResultTable.tsx`：`lobLoader` / `tableLob` 这些纯逻辑要用它，
 * lib 反过来 import 组件层会把依赖方向倒过来（`arch` 门禁盯着这条）。
 */
export interface LobSource {
  connId: string;
  slot?: string | null;
  sql: string;
  timeoutSec?: number;
  /**
   * 这一行自己的定位 SQL（表页按主键定位，返回 `select * from 表 where 主键 = ...`）。
   * 返回 `null` = 这一行没有可用的定位条件（新增草稿行 / 没主键且语句带绑定），
   * 详情面板就不显示「加载完整值」，而不是拿错行。
   */
  sqlForRow?: (row: number) => string | null;
  binarySqlForRow?: (row: number, column: number) => string | null;
}
