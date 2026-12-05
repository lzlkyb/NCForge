# 柔光玻璃 / 经典主题适配审计

日期：2026-12-05。范围：当前工作区中的 NCForge 桌面前端。

修复已完成：下文保留修复前的审计记录，修复内容、回归结果和前后证据见 [修复验收报告](FIXES.md)。

## 结论

确认 **7 项适配遗漏**：3 项文字可读性问题、4 项材质与组件一致性问题。另有 1 项回归覆盖缺口，单独记录，不计入可见问题数量。

本轮只审计；生产源码未因本轮检查而修改。当前工作区中已有的数据库编辑区、显示诊断等改动均予以保留。

| 编号 | 优先级 | 问题 | 已确认影响范围 |
| --- | --- | --- | --- |
| T01 | P1 | 文件扩展名错用图标色作小字，选中行/页签对比不足 | 经典浅色、玻璃浅色 |
| T02 | P1 | 版本“修改”徽章在行背景上叠加后对比不足 | 四种组合，选中行尤其明显 |
| T03 | P1 | 元数据 PK 标签的文字与淡底对比不足 | 经典浅色 |
| T04 | P2 | 外观预览未完整隔离语义色，经典导航选中预览也不准确 | 玻璃下的经典预览；经典选中态预览 |
| T05 | P2 | 普通 Modal 遮罩固定黑色 45%，没有接材质令牌 | 四种组合，浅色玻璃最突兀 |
| T06 | P2 | InfoPopover 在经典主题漏接浮层表面 | 经典深色表现明显 |
| T07 | P2 | 搜索编辑区保存按钮漏接统一主按钮体系 | 经典深色、玻璃深浅色 |

P1 在本报告中表示优先处理的可读性缺陷，并非崩溃、数据丢失或主流程阻断。P2 表示材质接线、预览准确性及视觉一致性问题。

## 检查范围与方法

- 静态扫描 1277 个非测试/非设计预览源文件，其中 78 个 CSS 文件；结合组件和级联规则排查，不将注释、JS 动态注入和带 fallback 的变量误计为未定义。
- 按项目现有设计契约 desktop/DESIGN.md 检查，重点是语义色、五级表面、primary 与 primary-solid 分工、玻璃阅读面和临时浮层。
- 浏览器中加载生产 React 组件及真实 CSS，数据由内存夹具提供。检查经典/玻璃 × 浅色/深色四组合。
- 实际走查文件编辑器与资源树、SVN diff、数据库表格、元数据属性表、设置外观与其余 13 个设置分类；日志和服务面板的覆盖边界见后文。
- 对文件、SVN、元数据、日志和设置外壳抽查三档密度与 1024 / 1440 宽度；这些抽查主要在深色玻璃下完成，并非所有页面的完整 12 组合验收。
- 额外检查连接弹窗、说明浮层、Toast、命令搜索四组合，以及减少透明效果、强制颜色的命令搜索降级。
- 可读性数值取 computed style，计算透明背景逐层合成后的相对亮度；未将模糊/渐变等无法可靠合成的采样强判为通过。普通文字采用 WCAG 2.2 SC 1.4.3 的 4.5:1 判据；禁用控件不计入该项失败。

参考判据：https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html

## T01：文件扩展名错用图标色

位置：desktop/src/workspace.css:454；类别色转发位于同文件:173，原值位于 desktop/src/index.css:374。

资源行和页签激活时，.wb-file-ext 被设置为 --wb-icon-teal。这是设计契约为类型图标准备的类别色，不能直接保证 12.5px 文件名文字的可读性。

复现：打开带 Java 文件的工作区，打开并选中一个文件，再将焦点移出资源树，查看资源行与当前页签的 .java 扩展名。

| 状态 | 文字 RGB | 合成背景 RGB | 对比度 |
| --- | --- | --- | --- |
| 浅色未聚焦选中行，两种材质 | 17,136,124 | 233,236,235 | 3.65:1 |
| 经典浅色页签 | 17,136,124 | 255,255,255 | 4.34:1 |
| 玻璃浅色页签 | 17,136,124 | 253,253,252 | 4.27:1 |

建议：扩展名改用正文/选中文字的语义 ink；类别色保留给类型图标。验收同时覆盖普通、选中、失焦选中和页签，不能只测白底。

证据：files-light-classic.png、files-light-glass.png；runtime-files-svn.json。

## T02：版本“修改”徽章的半透明底降低对比度

位置：desktop/src/svn-status-badge.css:13-16，字号为 11px。

徽章使用 warning-ink + warning/0.16。颜色单独看有语义，但半透明底叠到选中/普通行后不再满足普通文字对比度。

复现：查看文件资源树与 SVN 变更列表中的“修改”，分别选中条目并将焦点移开。

| 状态 | 浅色对比度 | 深色对比度 |
| --- | --- | --- |
| 文件树当前行 | 3.93:1 | 4.17:1 |
| SVN 当前行 | 3.92:1 | 4.08:1 |
| 经典浅色普通行 | 4.36:1 | — |

两种材质均复现。浅色典型文字 RGB 为 170,81,9；深色为 252,166,95。这里检查的是“修改”文字，不将单字母图形标记套用同一结论。

建议：为状态徽章定义成对的背景/文字值，或在现有体系内收紧 ink；同时验收普通、hover、selected、失焦选中背景，不全局修改 warning 本身。

证据：files-*.png、svn-*.png；runtime-files-svn.json。

## T03：元数据 PK 标签对比度不足

位置：desktop/src/meta.css:372。

.meta-tag-key 用 primary 作为文字，同时用 primary/0.16 作底。经典浅色下 11px 的 PK 前景为 RGB 36,118,110，合成底为 220,233,232，实测 4.33:1。

复现：打开“采购到货单”元数据模型，在属性字段表查看主键字段旁的 PK 标签。

建议：为标签文字使用满足对比的 ink；不要把品牌主色同时当淡底来源和小字来源后默认认为达标。此次玻璃浅色与深色未命中，不扩大影响范围。

证据：meta-light-classic.png；runtime-meta-logs-settings.json 的 meta/light/classic。

## T04：经典外观预览继承玻璃语义色，导航选中态也失真

位置：desktop/src/components/settings/AppearancePreview.tsx:12-23；desktop/src/workbench-material.css:2-53、365-380；desktop/src/selection-states.css:166-168。

经典预览重置了部分 material 表面，但没有隔离继承自 html[data-ui-style="glass"] 的 primary、foreground 等语义色。当前选择玻璃时，经典预览内 primary 浅色仍为 163 48% 27%，深色仍为 159 50% 70%；实际经典对应值为 174.15 53.25% 30.20% 和 170 40% 62%。因此用户在点击切换前后看到的强调文字并不完全一致。

另一个独立表现：经典真实主导航当前项使用品牌实底，预览却和玻璃一样统一使用淡 selection 底，无法展示两者真实差异。

注意：经典预览正文的 material-reading-hsl 已单独接线，并非整个经典预览都变成玻璃底色。

建议：两张预览各自拥有完整且隔离的 palette；导航当前项必须对应真实材质。验收时切换当前材质，两张预览自身配色不应随外层材质漂移。

证据：appearance-preview.json 的四组合 computed style；appearance-light-glass.png、appearance-dark-glass.png，与同明暗 classic 截图对照。

## T05：普通 Modal 的遮罩未接材质体系

位置：desktop/src/components/ui/Modal.tsx:96；desktop/src/workbench-material.css:19、31、84、93、424。

普通 Modal 的 ui-overlay 使用 bg-black/45。连接弹窗四组合实测均为 oklab(0 0 0 / 0.45)，没有跟随 --material-scrim；命令搜索 qp-scrim 已接该变量。浅色玻璃打开普通弹窗时，整页会突然压成很重的灰黑底。

目前令牌分别为经典浅色蓝黑 14%、经典深色黑 22%、玻璃浅色蓝黑 12%、玻璃深色蓝黑 25%，与普通弹窗的固定 45% 存在断层。

建议：将普通遮罩纳入语义令牌。如果阻断型 Modal 有意比命令搜索更深，则建立 modal 专用 scrim 并明确深浅色/材质值，而不是无条件把所有浮层遮罩调成同样深度。此项是设计体系接线问题，不当作功能 bug 或对比度失败。

证据：connection-overlay-*.png；probes.json 的 connection-overlay。

## T06：经典 InfoPopover 漏接浮层表面

位置：desktop/src/components/ui/InfoPopover.tsx:94-105；desktop/src/workbench-material.css:415-418。

InfoPopover 的 role 为 dialog，基础类使用 bg-card。材质规则仅在 glass 下单独包含 ui-info-popover，后面的公共 menu/listbox/modal 规则未兜住经典主题的该组件。

复现：经典深色 → 设置 → 外观与启动 → 点击“界面材质”旁的说明按钮。

实测说明浮层背景 RGB 27,36,47，与 card 正文面相同；当前 popover 浮层令牌应为 RGB 39,49,60。玻璃深色正确使用半透明浮层并带 blur。经典浅色 card/popover 同为白色，所以差异较难察觉。

建议：让两种材质的 InfoPopover 共同接 material-floating，保留现有边框、阴影、定位与交互。当前并非完全不可见，而是未使用既定浮层层级。

证据：info-popover-dark-classic.png、info-popover-dark-glass.png；probes.json 的 info-popover。

## T07：搜索编辑区保存按钮漏接主按钮迁移

位置：desktop/src/components/search/SearchEditPanel.tsx:167；统一接线位于 desktop/src/forge-controls.css:266-275；设计判据 desktop/DESIGN.md:184。

保存按钮是原生 button + bg-primary，不属于 ui-button，也不在主按钮类名族中。经典深色仍用为强调文字准备的浅薄荷主色作实底；玻璃也绕过了公共主操作材质处理。

将生产 SearchEditPanel 挂到生产外壳中，以内存文件数据改动 1 行，实际读取启用状态的“保存 1 行”按钮（没有点击保存）：

| 组合 | 实测按钮底 RGB | 文字 RGB | 结论 |
| --- | --- | --- | --- |
| 经典浅色 | 36,118,110 | 255,255,255 | 与 primary-solid 恰好相同，当前不显问题 |
| 经典深色 | 119,197,184 | 21,29,40 | 应接 primary-solid 的暗实底体系，当前仍为旧亮底 |
| 玻璃浅色 | 36,102,83 | 255,255,255 | 未接公共玻璃主按钮材质 |
| 玻璃深色 | 140,217,190 | 16,40,31 | 突出亮块，未接公共玻璃主按钮材质 |

建议：复用现有 Button 或同一主操作语义入口，让实底色、hover、focus、disabled、玻璃覆盖统一接线；不要再为此按钮新增一套局部主色。

证据：search-edit.json、search-edit-*.png。截图中的大面板是组件隔离检查容器，不用于评价真实搜索页布局；探测使用生产页面同一 React 模块，最终 errors=[]。

## 回归门禁缺口（不计为第 8 个视觉问题）

desktop/scripts/visual-baseline.mjs:34-60 的主场景仅有 6 个：经典浅色三密度、经典深色标准、玻璃浅/深标准，不是 2 材质 × 2 明暗 × 3 密度的完整 12 组合。主入口又是无真实后端的空壳；补充的 6 个 fixture 各自固定主题，未组成完整状态矩阵。

现有 token 与 UI 契约检查都通过，仍然漏掉上述问题，原因是“使用了 token”不代表“token 角色和叠加结果正确”。

建议补三层回归：

1. 关键真实组件 × 四主题组合，包含 selected/失焦、状态标签、主操作、Modal、InfoPopover、外观预览；密度再覆盖核心页面。
2. 对确定背景的普通文字增加实际合成对比度断言；对 scrim、popover、主按钮读取 computed style，验证命中正确语义入口。
3. 保持文件、数据库、元数据内容不变，连续切换材质/明暗，验证 Monaco、浮层及预览同步刷新。视觉基线与行为测试分别验收，不用截图 hash 代替全部语义检查。

## 此次确认接线正常的部分

- Monaco 同时监听 themechange 与 subscribeAppearance（desktop/src/lib/monacoSetup.ts:140-141），没有发现仅切材质就完全不刷主题的静态接线遗漏。
- 连接弹窗内容、数据库表格、代码区采用稳定阅读实底；这是现有契约，不将“没有全屏透明”列成漏适配。
- 外壳顶栏在密度抽查中实测 36 / 40 / 44px；已保存的 1024 / 1440 宽度外壳抽查未出现根文档横向溢出。这不代表所有内部滚动和所有密度组合均已验收。
- 命令搜索在减少透明效果模拟下改为实底、blur:none；forced-colors 下使用 Canvas/CanvasText，无 blur、无阴影。
- Toast、命令搜索与连接弹窗均有四组合截图。除以上已列问题外，已采样的状态未确认新的主题遗漏。

## 验证记录和边界

已运行且通过：

- node scripts/check-design-tokens.mjs（工作目录 desktop）：裸色 0；实底使用未超当前基线。
- node scripts/check-ui-contract.mjs（工作目录 desktop）：裸缓动 0，<10px 字号 0。
- 材质核心 CSS 的 Impeccable detector：detector.json 为 []。该结果不能替代组件状态实测。

证据文件：

| 文件 | 内容 |
| --- | --- |
| static-scan.json | 静态变量与样式扫描线索，含已排除的误报候选 |
| token-modes.json | 四组合的语义色解析结果 |
| appearance-preview.json | 两张预览在四组合下的语义色和选中态解析结果；页面脚本错误 0 |
| runtime-files-svn.json | 文件/SVN 四组合与 12 项密度宽度抽查；页面脚本错误 0 |
| runtime-meta-logs-settings.json | 元数据、日志、外观和其余设置分类的主批次；57 条记录，末段曾中止 |
| runtime-settings-only.json | 诊断日志、关于与支持补查：8 条四组合记录，页面脚本错误 0 |
| probes.json | 表格/浮层/Toast/命令搜索和系统偏好模拟；含服务夹具异常，见下 |
| search-edit.json | 生产搜索编辑组件启用保存按钮四组合；最终页面脚本错误 0 |
| *.png | 对应组件/场景的截图，文件名包含明暗和材质 |

限制与非主题异常：

1. 服务面板在简单 DB 夹具中缺少工作区/日志返回，记录了 Cannot read properties of null (reading 'root')，并出现读取日志失败；不能据此判定生产主题 bug，也不能把服务真实日志态视为已验收。
2. 日志页部分截图仍为正在读取日志，只能说明外壳与载入状态；真实日志流、完整日志内容态需要真实数据补验。
3. 主批次在诊断页切换时丢失 app-shell，脚本主动中止；尚未证明与主题有关。诊断与关于页随后独立补查四组合，完成且 errors=[]。runtime-findings.json 是早期局部输出，不是完整通过凭证。
4. 没有连接真实 Oracle、执行文件保存或数据库写回；没有验证 Tauri 原生窗口、RDP、操作系统真实透明效果开关与多显示器表现。
5. 对比度扫描不是完整无障碍认证；背景图片/模糊、复杂叠层、canvas/Monaco 字符和未展示状态都需要针对性补测。未运行全量测试、构建或打包。

## 建议修复与验收顺序

1. 先处理 T01–T03：只改对应文字/标签的语义入口，在普通与选中背景都达到普通文字阈值，并增加回归断言。
2. 处理 T05–T07：公共遮罩、说明浮层、搜索主按钮统一接线，四组合检查关闭、焦点和禁用态，不牵连业务逻辑。
3. 处理 T04：隔离两张预览的 palette，确保预览与点击后的真实界面一致。
4. 补齐关键组件状态回归。此轮发现足以支持精准修复，暂不需要整站换色或重写主题系统。
