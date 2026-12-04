/**
 * 导航立刻提交，不做整窗快照：截图会把保活的编辑器和文件树拖慢一倍。
 * 切页的可见过渡在 `components/workspace/WorkspacePageMotion`——
 * 一层纯色遮罩在可见面上淡出，内容画布（Monaco / 结果网格 / 日志）不参与动画。
 */
export function transitionPage(update: () => void, _animate = true): void { update(); }
