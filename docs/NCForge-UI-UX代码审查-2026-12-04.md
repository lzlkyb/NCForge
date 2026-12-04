# NCForge UI / UX 改动代码审查

日期：2026-12-04。

初次审查发现 4 个可复现问题，涉及 3 类根因。1 项 P1（搬运目标与已预览映射失配），3 项 P2（撤销入口、错误通知退场竞态、结构对比结果失配）。下文保留初次审查与失败证据。

提交前复核已修复这 4 项：搬运计划和结构对比结果校验生成时的两侧连接身份，连接变化后清除旧结果，等待中变化也丢弃迟到结果；每次主动清除补全记忆结束上一轮撤销通知并生成独立事件；错误升级使用新的显示生命周期，旧警告退场不能关闭新错误。正式回归保留在 `desktop/src/hooks/connectionSessionIdentity.test.tsx` 与 `desktop/src/hooks/toastLifecycle.test.tsx`，不再需要复制归档复现源码。相关 7 文件 / 39 项测试全部通过，包含原 4 个缺陷用例及映射重读、查询中目标变化的验证。

修复后的 `node scripts/gate.mjs` 全量 21 项通过：前端 686 文件 / 5,166 项、脚本自测 203 项、当前 Windows 的 Rust 测试 1,678 项通过（另有 118 项按原标记忽略），以及 Clippy、生产前端构建和包体预算。完整日志 `target/提交前全量门禁-2026-12-04.log`（忽略目录），耗时 15 分 52 秒。下文“本次只审查”和未修复复跑结果均是初次审查的历史口径。

## 范围与验证方法

检查本轮通知栈与历史、任务阅读状态、热替换事件、服务告警折叠、补丁原位校验、8 类异步弹窗及其新增会话/阶段管理。工作区另有并行性能和 Rust 改动，本次未把这些改动归为 UI/UX 审查结论。

指定的 requesting-code-review 技能与自定义 code-review 命令在当前可用清单和本地技能/命令目录中未找到，采用逐文件 diff、新增文件通读、调用链核查和定向复现测试。

定向运行 9 个测试文件、44 个用例：38 个既有相关回归和 2 个新增正向对照通过，4 个新增缺陷复现失败，均符合下面记录的错误行为。测试使用真实前端组件/hooks 与受控 IPC mock，未连接真实数据库或 NC 服务。本次没有重跑全量构建或 5,155 个测试。

## 1. [P1] 目标连接修改后，旧搬运映射仍可放行新目标写入

位置：desktop/src/lib/transferRowsSession.ts:48–69、141–150。

复现：对源连接 S 与目标连接 T 生成列映射，关闭搬运窗口；在连接设置中保留 T 的 ID，但修改它的 URL 或账号；从同一来源表重开窗口，直接开始搬运。

会话键只包含源连接身份；生成映射时没有记录目标连接指纹。start() 到点击时才捕获当前目标，因此 targetUnchanged() 只证明确认期间没有再变化，无法发现当前映射属于旧目标。复现输出 sameSession=true、ready=true、mappingReads=1，且 transferRows 实际被调用一次。

后端会重新读取两侧列并重算映射，因此问题不是后端直接使用旧映射 SQL，而是 UI 展示旧库的映射却允许向新库按未经用户复核的新映射写入；清空模式还涉及新目标原有数据。应在生成映射时保存两侧连接指纹，恢复及执行前复核；变化时作废计划并要求重新读取。已在后台运行的任务应继续归属其原始目标快照。

## 2. [P2] 已关闭的旧 key 抑制了下一次主动清除的撤销入口

位置：desktop/src/hooks/useToastStack.ts:18–25；受影响调用：desktop/src/components/db/SqlCompletionMemoryDrawer.tsx:37–44。

复现：清除 SQL 补全记忆，点击通知中的“撤销”；通知退场完成后，在同一个连接/schema 再次清除。第二次清除确实删除了记录，却不再出现“撤销”。

旧调用用 sql-memory-scope 作为稳定 key，没有独立 round；新通知栈把这个 key 对应的已收起记录视为同一轮，后续同级通知保持 dismissed。通知历史又不会重放动作，因此历史无法补回撤销入口。手动关闭或自动超时后再次清除也有同类风险。

建议为每次主动清除分配新的操作轮次，并结束上一轮动作生命周期；审查剩余旧 key 调用，区分“同一轮重复事件”与“用户重新发起的独立操作”。

## 3. [P2] 警告退场期间升级的错误会被旧退场定时器收起

位置：desktop/src/components/ui/toast.tsx:160–184；相关身份复用：desktop/src/hooks/useToastStack.ts:23–25。

复现：发出带稳定 key 的短警告；3,500 ms 后它开始自动退场，在 140 ms 退场结束前发出同事件的 error。

新记录复用旧 ID，ToastItemView 的 open 仍为 false；lifetime 从有限时长切到 0 只重置剩余时间，没有重新打开视图或使旧退出回调失效。旧退场结束后 onDismiss(item.id) 会把已升级的 error 记为 dismissed。复现中告警 DOM 消失，记录明确成为 status=dismissed、variant=error。对照场景中，未进入退场的警告正常升级后可持续显示。

建议使退出回调校验消息版本/代次，或在需要重新提醒的升级发生时建立新的显示生命周期。现有 toast 测试把 usePresence 模拟为 mounted=open，无法覆盖真实退场窗口。

## 4. [P2] 目标连接修改后，结构对比仍展示旧库的 DDL

位置：desktop/src/hooks/useStructDiff.ts:47–59。

复现：完成结构对比，关闭窗口；修改右侧目标连接地址但保留连接 ID，再从同一来源重开。

缓存键只包含源连接指纹，目标连接变化不会使已保留的 res 失效。右侧连接选择器读取最新连接资料，而结果与可复制 DDL 仍来自旧库，且没有过期标记。受控复现中，目标已切到 different-db，res 仍保留 OLD_TARGET 的 DDL。

建议记录两侧执行时的连接身份，恢复时核对；失配则清空结果或明确标为旧目标快照，重新计算后才呈现为当前结果。当前组件不会自动执行 DDL，因此此项不等同于已发生数据库写入。

## 证据与复跑

- 完整输出：UI-UX验收-2026-12-04/review-repro.log。
- 通知与撤销源码：UI-UX验收-2026-12-04/审查复现/通知与撤销.test.tsx.txt。
- 连接会话源码：UI-UX验收-2026-12-04/审查复现/连接会话.test.tsx.txt。

两份源码已与实际运行文件核对 SHA256。它们以文本形式归档，临时放入 src/hooks 的失败测试已移除，避免日常全量测试自动发现审查复现用例。

在仓库根目录将两份文本复制为 desktop/src/hooks/uiUxReviewToast.repro.test.tsx 和 desktop/src/hooks/uiUxReviewSessions.repro.test.tsx，再从 desktop 运行：

    npx vitest run src/hooks/uiUxReviewToast.repro.test.tsx src/hooks/uiUxReviewSessions.repro.test.tsx --maxWorkers=1

未修复状态下应为 4 个失败、2 个正向对照通过；复跑后删除这两个临时文件。定向测试未调用真实写入接口，搬运写入次数来自 mock 调用记录。
