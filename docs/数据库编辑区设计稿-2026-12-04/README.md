# 数据库编辑区 1:1 设计稿

日期：2026-12-04。交付：高保真可交互设计预览；模拟数据，未实施生产编辑/写回逻辑。

## 查看

预览地址：http://127.0.0.1:1437/db-editor-design.html?screen=review

底部“交互设计稿”栏用于切换 5 个设计场景，不是拟加入产品的功能栏。顶部真实文档标签也能切换 SQL 与表数据页。

| 场景 | 设计重点 | 原尺寸截图 |
| --- | --- | --- |
| SQL 查询 | 执行范围可见、目标与事务模式常驻、编辑/分屏/结果切换 | [01-SQL查询.png](01-SQL查询.png) |
| 变更复核 | 表格和原值/新值同时可见、按行筛选、SQL 预览、明确写回阶段 | [02-变更复核.png](02-变更复核.png) |
| 长文本编辑 | 侧栏完整值、字段和行身份、原值、一次应用到草稿 | [03-长文本编辑.png](03-长文本编辑.png) |
| 粘贴检查 | 显示计划量/阻止原因、取消零修改、显式部分应用 | [04-粘贴检查.png](04-粘贴检查.png) |
| 写回后待提交 | 手动事务与本地草稿区分、收起说明保留状态、共享会话范围 | [05-写回后待提交.png](05-写回后待提交.png) |
| 本地草稿 | 编辑标记、待写回条、统一复核入口 | [06-本地草稿.png](06-本地草稿.png) |
| 1366×768 | 窄屏保留主操作，复核内容独立滚动 | [07-1366窄屏复核.png](07-1366窄屏复核.png) |

主图均为 1440×900、1x 浏览器渲染，未缩放拼版。保留真实应用顶栏、主导航、连接树、文档标签、字体、语义令牌和 Monaco 主题。26 px 数据行高对应标准密度。字段中英文分层，数字右对齐。

## 可点击验证

- SQL：选中代码、执行/停止、格式化、历史插入、拖动分隔条、布局切换、结果筛选、复制/导出。
- 表数据：双击/Enter/F2 编辑、方向键选择、F4 完整值、Shift+Enter 大文本、Ctrl+S 复核。
- 复核：按行查看、SQL 预览、定位回表格、收起保留草稿、演示写回及会话提交/回滚。
- 完整值：取消、关闭、应用到草稿；编辑目标绑定原格，改变网格选择不会写入其他格。
- 提示：当前区域原位呈现；收起事务说明后仍保留待提交状态。

原型的查询、粘贴、SQL 计划及事务响应为固定场景演示，不代表已接入生产校验、真实权限、真实写回或事务核对。表结构/索引/DDL 等非本轮区域只保留视觉位置。后续实施以既有改进方案和真实后端守卫为准。

## 文件与复验

- 入口：desktop/db-editor-design.html
- 预览实现：desktop/src/design-preview/db-editor-design.tsx、db-editor-design.css
- 真实外壳夹具：desktop/src/design-preview/db-workbench-review.mjs（未修改逻辑）
- 浏览器验收：desktop/scripts/db-editor-design-qa.mjs
- 结果：[verification.json](verification.json)

从 desktop 目录启动：

~~~powershell
node scripts/serve-preview.mjs --start --port 1437 --ready-url db-editor-design.html --timeout 45
node scripts/db-editor-design-qa.mjs
~~~

预览服务保留供本地查看；不需要时停止：

~~~powershell
node scripts/serve-preview.mjs --stop --port 1437
~~~

未改生产数据库组件、版本、依赖或安装包。本轮没有构建安装包、提交或打标签。
