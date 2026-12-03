import { useEffect, useRef, useState } from "react";

const parse = (value: string) =>
  value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/**
 * 启动配置里「与 Eclipse VM arguments 对齐」的那两项：追加 `-D` 与启动前编译。
 *
 * 为什么需要：核 15 个 `.launch` 后发现唯一没对齐的就是
 * `-Dnc.exclude.modules=${FIELD_EX_MODULES}`（`EyePortal_Server` 等三条有，我们没有）。
 * 今天 testbill 模块下没有 upm、排除与否不影响组件注册，但这是**已确认的配置差异**，
 * 等它真有组件时两边就分叉，且会表现成最难的「Eclipse 能起、我们起不来」。
 *
 * 「启动前编译」默认关：今天启动从不编译，默认开等于所有老配置的启动路径都多等一轮。
 */
export function LaunchExtraFields({
  kind,
  vmExtra,
  compileBeforeStart,
  onChange,
}: {
  kind: "middleware" | "client";
  vmExtra: string[];
  compileBeforeStart: boolean;
  onChange: (patch: { vmExtra?: string[]; compileBeforeStart?: boolean }) => void;
}) {
  // 文本态单独存、且**逐键提交**：直接受控到 `vmExtra.join("\n")` 的话，按回车产生的
  // 末尾空行会被立刻滤掉、光标跳回上一行，用户根本敲不进第二行；而只在 `onBlur` 提交
  // 又会丢最后一次输入（敲完直接点「启动」/「保存为配置」时 blur 与 click 谁先读到
  // 新值不确定）。折中是本地文本 + 每次输入都写 store，只在**外部**把值换掉时才回写。
  const joined = vmExtra.join("\n");
  const [text, setText] = useState(joined);
  // 自己刚提交出去的规范化结果；`joined` 与它相同 ⇒ 是我这一手造成的，不回写。
  const sent = useRef<string | null>(null);
  useEffect(() => {
    if (sent.current === joined) return;
    setText(joined);
  }, [joined]);

  return (
    <div className="py-1">
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <input
          type="checkbox"
          checked={compileBeforeStart}
          onChange={(e) => onChange({ compileBeforeStart: e.target.checked })}
        />
        启动前按依赖顺序编译关联工程
      </label>
      {kind === "middleware" && (
        <label className="mt-1 block text-xs text-muted-foreground">
          追加 VM 参数（每行一个，只收 -D）
          <textarea
            className="mt-1 block min-h-[var(--h-control)] w-full rounded-[var(--r-control)] border border-border bg-transparent px-2 py-1 font-mono text-xs text-foreground"
            rows={2}
            value={text}
            placeholder="-Dnc.exclude.modules=testbill"
            onChange={(e) => {
              const next = e.target.value;
              const list = parse(next);
              sent.current = list.join("\n");
              setText(next);
              onChange({ vmExtra: list });
            }}
          />
        </label>
      )}
    </div>
  );
}
