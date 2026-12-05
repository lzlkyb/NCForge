# 柔光玻璃 / 经典主题适配修复验收

日期：2026-12-05。范围：前次审计确认的 7 项主题适配问题及 1 项回归覆盖缺口。

## 验收结论

7 项问题均已修复。相同浏览器验收集修复前为 **40/77 通过、37 项失败**，修复后为 **77/77 通过、0 项失败、0 个页面脚本错误**。

本次仅做局部样式与令牌接线修复，保留既有交互逻辑。工作区已有的数据库编辑区、显示诊断等其他改动未回滚或覆盖。

## 问题与修复映射

| 编号 | 修复内容 | 主要位置 | 验证 |
| --- | --- | --- | --- |
| T01 | 文件扩展名不再强制使用图标色，继承所在行或页签的文字颜色 | `desktop/src/workspace.css` | 四种主题组合，聚焦与失焦状态实际对比度 |
| T02 | “修改”徽章使用与阅读面预先合成的稳定淡底，文字在原状态色基础上混入正文色 | `desktop/src/svn-status-badge.css` | 文件树、页签与 SVN 列表实际对比度 |
| T03 | 元数据 PK 标签改用 `accent-foreground` 文字色，保留原淡底 | `desktop/src/meta.css` | 四种主题组合实际对比度 |
| T04 | 经典预览与正式界面共用明暗调色板，预览导航使用对应材质的选中令牌；补齐深色 ring 隔离与玻璃选中标记 | `desktop/src/index.css`、`workbench-material.css`、`settings-previews.css` | 四种当前主题下的两张材质预览，18 项语义色与对应正式调色板完全一致，导航选中色一致 |
| T05 | Modal 移除固定黑色 45% 遮罩，使用公共 `material-scrim` | `desktop/src/components/ui/Modal.tsx`、`workbench-material.css` | 四种组合实际遮罩色与令牌一致，组件动效测试通过 |
| T06 | 经典 InfoPopover 纳入公共浮层材质表面 | `desktop/src/workbench-material.css` | 四种组合实际浮层色与令牌一致；经典深色浮层为 `rgb(39, 49, 60)` |
| T07 | 搜索编辑区保存按钮接入公共 `ui-button` 主按钮入口及 `primary-solid`，保留原尺寸和保存逻辑 | `desktop/src/components/search/SearchEditPanel.tsx` | 普通、玻璃悬停和未修改禁用状态；组件测试验证修改后可保存 |

## 文字对比度

以下为同组浏览器样本的最低值，按实际文字色、背景色和透明度逐层合成计算。数值只代表所测样本，不代表全部页面的对比度认证。

| 样本类别 | 样本数 | 修复前最低值 | 修复后最低值 |
| --- | ---: | ---: | ---: |
| 文件扩展名 | 16 | 3.65:1 | 7.10:1 |
| 版本“修改”状态 | 36 | 3.93:1 | 5.82:1 |
| 元数据 PK 标签 | 4 | 4.33:1 | 5.25:1 |

## 回归覆盖

- 视觉基线外壳场景由 6 个补至 **2 种材质 × 2 种明暗 × 3 档密度 = 12 个组合**；保留既有场景名称，未覆盖截图 goldens。
- 新增 `npm run test:theme-adaptation`，运行生产 App、生产样式与内存夹具，覆盖文件、SVN、元数据、外观预览、说明浮层、连接弹窗及搜索编辑区。
- 内存夹具支持 `production=1` 跳过设计稿覆盖；此最小依赖随主题修复一起提交，避免验收脚本依赖其他未提交的界面改动。
- 浏览器检查另外覆盖 1024px 窄窗口、减少透明效果和强制颜色模式下命令框的降级。
- 搜索编辑区测试使用内存文件，修改一行以检查按钮状态，浏览器验收不点击保存、不执行文件写回。
- 配色门禁增加共享 selector list 场景，避免正式调色板共享给预览后绕过明暗配对检查。

## 已执行的验证

以下命令均在 `desktop/` 下执行，除最后一条 diff 检查外。

| 命令 | 结果 |
| --- | --- |
| `node --test scripts/lib/*.test.mjs` | 205/205 通过 |
| 提交前复核：`node --test scripts/lib/*.test.mjs scripts/glass-material.test.mjs` | 209/209 通过 |
| `node --test scripts/lib/theme-palette-scope.test.mjs scripts/lib/token-layers.test.mjs scripts/glass-material.test.mjs` | 21/21 通过；与上一组有重叠，不合并计数 |
| `npx vitest run src/components/search/SearchEditPanel.test.tsx src/components/ui/Modal.motion.test.tsx --reporter=dot` | 2 个文件，7/7 通过 |
| `npx tsc --noEmit` | 通过 |
| 本轮修改的 TS/脚本文件 ESLint | 通过 |
| `node scripts/check-design-tokens.mjs` | 通过；0 个裸色，实底统计未超基线 |
| `node scripts/check-ui-contract.mjs` | 通过；裸缓动与小于 10px 字号均为 0 |
| `node --check scripts/theme-adaptation-acceptance.mjs` | 通过 |
| `NCFORGE_QA_URL=http://127.0.0.1:1437` 下运行 `node scripts/theme-adaptation-acceptance.mjs` | 最终复跑 77/77 通过，页面脚本错误 0 |
| 仓库根目录对本轮文件执行 `git diff --check` | 通过 |
| 提交前复核：`node scripts/gate.mjs --precommit` | 架构、组件体量、设计 token、UI 约定、TypeScript 共 5 项通过 |

代码审查核对了选择器作用范围、预览变量继承、生产交互逻辑是否改变及门禁兼容性，未发现本轮改动引入的高危问题。未运行全量 Vitest，也未执行构建或打包，不能将以上结果解释为全仓测试全部通过。

## 证据

- [修复前结果](fix-before.json)：同组 77 项检查，37 项失败。
- [修复后结果](fix-after.json)：77 项通过，包含逐项断言、配色与对比度样本。
- [深色玻璃下的两种材质预览](fixed-dark-glass-appearance.png)。
- [浅色玻璃文件区与状态文字](fixed-light-glass-files.png)。
- [经典深色说明浮层](fixed-dark-classic-popover.png)。
- [浅色玻璃连接弹窗与遮罩](fixed-light-glass-modal.png)。

完整运行产物位于仓库根目录 `target/theme-adaptation-acceptance/`，包含 JSON 和四种组合各 6 张、共 24 张场景截图；上面四张代表图已归档到本报告目录。

## 验证边界

本轮浏览器验收基于内存夹具，不等同于原生 Tauri 窗口、远程桌面环境或真实 Oracle 数据连接验收。日志内容态、服务真实日志流仍未验收。

本轮未构建、未打包、未改版本、未修改 Rust；既有预览服务保持运行。提交范围仅含主题修复、回归脚本及本目录审计证据。
