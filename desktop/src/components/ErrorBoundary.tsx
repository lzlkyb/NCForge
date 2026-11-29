import { Component, type ErrorInfo, type ReactNode } from "react";
import { Icon } from "./ui/icon";
import { Button } from "./ui/button";
import { recordFrontendError } from "../lib/frontendLog";
import { copyText } from "../lib/utils";

/**
 * 全局错误边界（P0-4）：捕获子组件渲染异常，显示友好占位页而非白屏。
 * WHY：此前各组件 invoke 失败是散落的 catch/toast，没有统一兜底。
 * ErrorBoundary 捕获 React 渲染生命周期中的同步错误，配合 ConnectionAlert
 * （状态拉取失败提示条）形成完整的异常兜底体系。
 */
interface Props {
  children: ReactNode;
  /**
   * 值一变就清掉崩溃态（例如当前页面 id）。页面崩了不应该连累整个工作台：
   * 侧栏还在，用户点别的页照样能继续用——不能逼他先「完全刷新」。
   */
  resetKey?: string;
}

interface State {
  hasError: boolean;
  error?: Error;
  copied?: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error, copied: undefined };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[ErrorBoundary]", error, info);
    // 🔴 只 console.error 等于没有现场：用户点一次「重新加载」就什么都没了，
    // 事后只能靠他记得点「复制错误信息」。这里落盘（UTF-8，带组件栈），
    // 排障时直接看 config_dir/logs/frontend.log。失败不影响本页恢复。
    recordFrontendError(
      "render",
      { message: error.message, stack: [error.stack, info.componentStack].filter(Boolean).join("\n") },
      this.props.resetKey,
    );
  }

  componentDidUpdate(prev: Props) {
    if (this.state.hasError && prev.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: undefined });
    }
  }

  handleRetry = () => {
    this.setState({ hasError: false, error: undefined });
  };

  // H9 修复：「重新加载」只重置 React 状态，若崩溃根源是持久化查询缓存/外部状态，很可能立即复现；
  // 再提供一个真正刷新整个页面的最后手段。
  handleFullReload = () => {
    window.location.reload();
  };

  /** 错误信息要能发给同事排障：只显示一段 pre 没法选中长堆栈。 */
  handleCopyError = () => {
    const error = this.state.error;
    if (!error) return;
    const finish = (copied: boolean) => this.setState(state => state.error === error ? { copied } : null);
    void copyText(error.stack || error.message, () => finish(true), () => finish(false));
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="eb-mask flex h-full min-h-0 flex-col overflow-auto bg-background p-4">
          <div className="eb m-auto flex w-full max-w-md flex-col items-start gap-3 text-left">
            <div className="eb-ico rounded-md bg-destructive/10 p-2 text-destructive-ink">
              <Icon name="alertTriangle" size={24} aria-hidden="true" />
            </div>
            <div className="space-y-1.5" role="alert">
              <h3 className="text-lg font-semibold text-foreground">应用遇到错误</h3>
              <p className="text-sm text-muted-foreground">重新加载当前页面。如仍遇到此错误，可复制详情用于排查。</p>
            </div>
            {this.state.error?.message && (
              <pre className="eb-stack max-h-40 w-full select-text overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-xs text-foreground [overflow-wrap:anywhere]">
                {this.state.copied === false ? this.state.error.stack || this.state.error.message : this.state.error.message}
              </pre>
            )}
            <div className="eb-act flex max-w-full flex-wrap items-center gap-2">
              <Button onClick={this.handleRetry}>
                <Icon name="refresh" size={16} aria-hidden="true" />
                重新加载
              </Button>
              {this.state.error && (
                <Button variant="outline" onClick={this.handleCopyError}>
                  <Icon name="copy" size={16} aria-hidden="true" />
                  复制错误信息
                </Button>
              )}
              <Button variant="ghost" onClick={this.handleFullReload} title="重新载入整个工作台">完全刷新</Button>
            </div>
            {this.state.copied !== undefined && <p role="status" className={this.state.copied ? "text-xs text-success-ink" : "text-xs text-destructive-ink"}>
              {this.state.copied ? "已复制错误信息" : "剪贴板不可用，可选中上方错误详情手动复制。"}
            </p>}
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
