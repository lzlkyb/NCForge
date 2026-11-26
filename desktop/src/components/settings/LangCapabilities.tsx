/**
 * 「能力说明与常见限制」折叠块。
 *
 * 从 `LangSettings.tsx` 抽出来：那张卡已经 288 行，再往上加就要顶到 300 行红线。
 * 内容全是静态文案，抽出来不影响任何状态。
 */
export function LangCapabilities() {
  return (
    <details className="settings-lang-capabilities" id="lang-capabilities" tabIndex={-1} data-settings-item
      data-settings-label="代码智能能力说明" data-settings-description="跳转范围、补全与大文件限制"
      data-setting-value="按需查看">
      <summary>能力说明与常见限制</summary>
      <div>
        <p>
          <b className="text-foreground">能跳的：</b>
          整个工作区的类与方法——不分模块，切到别的模块的 <code>.java</code> 也不用重新准备；
          NC 标准类（有 _src.jar 的看到真实源码，其余看到方法签名）。
        </p>
        <p>
          <b className="text-foreground">首次准备：</b>
          打开工作区后会自动在后台准备索引，大工程第一次需要几分钟（与 IDEA / Eclipse 冷启动同量级）。
          这期间可以正常看文件，只是补全与跳转还没就绪；准备好之后再切模块是<b className="text-foreground">零等待</b>。
        </p>
        <p>
          <b className="text-foreground">补全不到的情况：</b>
          索引还没准备好的那几分钟里补全会缺类；准备完成后即可跨模块补全。
        </p>
        <p>
          <b className="text-foreground">超大文件：</b>
          约 6000 行以上的文件（如 VoucherBO.java，6433 行）补全返回为空，编辑器顶部会提示，不是功能坏了。
        </p>
        <p>
          <b className="text-foreground">不做的：</b>
          跨 jar 的「查找引用」与自动重命名。引用查找请用代码页侧栏的「全工程搜索」（Ctrl+K），重命名风险太高，一期不做。
        </p>
      </div>
    </details>
  );
}
