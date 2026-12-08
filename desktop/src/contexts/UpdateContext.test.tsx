// @vitest-environment jsdom
/**
 * UpdateContext 状态机单测（2026-10-18）。
 *
 * 为什么值得单独测：整条更新链路的可观测行为全在这 7 个 `update:*` 事件上，而这些事件
 * 由 Rust 后台线程注入，人工测一次要点十几下、还得等下载。这里把它们改成「手动 emit」，
 * 于是状态转移、倒计时、复位这些最容易回归的路径全都变成毫秒级断言。
 *
 * 覆盖的重点（按价值排序）：
 * 1. **启动自检必须在监听器注册完成之后**——否则 `update:available` 会在注册前发出、
 *    永久丢失（这是 CI 在真实 macOS runner 上抓到过的竞态，见 UpdateContext 里的长注释）。
 * 2. **`relaunch` 抛错时 `restarting` 必须复位**——唯一会导致「过渡层永久盖住界面、
 *    用户只能杀进程」的失败路径。
 * 3. 下载验签后等待明确确认，预检取消或安装失败时保持更新包可重试。
 * 4. `total=null`（源不给 Content-Length）走不确定态，且后续带 total 时能恢复百分比。
 *
 * 只 mock 掉三个展示组件：本文件测的是状态机，不是渲染。
 */
import { act, StrictMode, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UpdateProvider, friendlyError, useUpdate, type UpdateState } from "./UpdateContext";
import { clearCompletedOperations, getOperations } from "../lib/operations";
import { setUpdateDownloadPreference } from "../lib/updateDownloadPreference";
import { initAppVisibility } from "../lib/appVisibility";
import { APP_SLUG } from "../lib/about";

// ─── 事件总线与 IPC 打桩 ────────────────────
// vi.hoisted：mock 工厂会被提升到 import 之前，所以共享状态必须一起提升。
const h = vi.hoisted(() => {
  const handlers = new Map<string, ((e: { payload: unknown }) => void)[]>();
  /** 记录 listen/invoke 的调用顺序，用来断言「先注册监听、再发起检查」 */
  const order: string[] = [];
  return {
    handlers,
    order,
    beforeListen: vi.fn(async (_event: string) => {}),
    invoke: vi.fn(async (cmd: string) => {
      order.push(`invoke:${cmd}`);
      return undefined;
    }),
    relaunch: vi.fn(async () => {}),
    /** 重启前的会话安全预检（保存文件 → 未提交事务）。单独测，这里只控它的结论。 */
    prepareRestart: vi.fn(async () => true),
  };
});

vi.mock("../lib/tauri", () => ({ invoke: h.invoke }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: h.relaunch }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (event: string, handler: (e: { payload: unknown }) => void) => {
    h.order.push(`listen:${event}`);
    await h.beforeListen(event);
    const list = h.handlers.get(event) ?? [];
    list.push(handler);
    h.handlers.set(event, list);
    return () => {
      const cur = h.handlers.get(event) ?? [];
      h.handlers.set(
        event,
        cur.filter((fn) => fn !== handler),
      );
    };
  },
}));
vi.mock("../components/update/UpdateNotesDialog", () => ({ UpdateNotesDialog: () => null }));
vi.mock("../components/update/RestartOverlay", () => ({ RestartOverlay: () => null }));
// 重启预检涉及真实动态 import 与 IPC，本文件只测状态机；预检结论由用例掌控。
vi.mock("../lib/terminatePreflight", () => ({ prepareRestart: h.prepareRestart }));

const EVENTS = [  "update:checking",
  "update:available",
  "update:downloading",
  "update:progress",
  "update:timing",
  "update:source",
  "update:ready",
  "update:error",
  "update:uptodate",
];

// 存储键与 UpdateContext 同源动态推导（APP_SLUG 前缀）——断言壳子改名后键自动跟随，
// 不再有 "shell_" 硬编码残留。
const LAST_CHECK_KEY = `${APP_SLUG}.last_update_check`;
const DISMISSED_KEY = `${APP_SLUG}.ignored_update_version`;

// React 18 的 act 需要这个标记，否则每次 act 都会打「environment is not configured」警告，
// 且异步副作用不会被正确 flush。
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// ─── 渲染工具 ────────────────────────────

/** 探针：把 context 值抓到一个外部变量里，断言时直接读它。 */
let ctx: UpdateState | null = null;
function Probe({ checkOnMount = false }: { checkOnMount?: boolean }) {
  ctx = useUpdate();
  const { manualCheckForUpdate } = ctx;
  useEffect(() => {
    if (checkOnMount) void manualCheckForUpdate();
  }, [checkOnMount, manualCheckForUpdate]);
  return null;
}

function state(): UpdateState {
  if (!ctx) throw new Error("Probe 尚未渲染");
  return ctx;
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

/** flush 微任务链：setupListeners 串行 await 7 个 listen，每轮只推进一个。 */
async function flush(times = 12) {
  for (let i = 0; i < times; i++) await act(async () => {});
}

async function mount({ checkOnMount = false, strict = false } = {}) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    const provider = (
      <UpdateProvider>
        <Probe checkOnMount={checkOnMount} />
      </UpdateProvider>
    );
    root?.render(strict ? <StrictMode>{provider}</StrictMode> : provider);
  });
  await flush();
}

/** 模拟 Rust 侧 emit：直接调用注册过的 handler。 */
async function emit(event: string, payload?: unknown) {
  const list = h.handlers.get(event) ?? [];
  await act(async () => {
    for (const fn of list) fn({ payload });
  });
}

async function advanceToRelaunch() {
  await act(async () => { void state().restart(); });
  await act(async () => { vi.advanceTimersByTime(1200); });
}

const available = (version = "99.9.9") => ({
  version,
  body: "### 更新摘要\n- 测试",
  date: "2026-10-18T00:00:00Z",
  currentVersion: "2.9.1",
});

beforeEach(() => {
  vi.useFakeTimers();
  clearCompletedOperations();
  localStorage.clear();
  localStorage.setItem("shell_update_auto_download", "false");
  h.handlers.clear();
  h.order.length = 0;
  h.beforeListen.mockReset();
  h.beforeListen.mockImplementation(async () => {});
  h.invoke.mockReset();
  h.invoke.mockImplementation(async (cmd: string) => {
    h.order.push(`invoke:${cmd}`);
    return undefined;
  });
  h.relaunch.mockClear();
  h.relaunch.mockImplementation(async () => {});
  h.prepareRestart.mockClear();
  h.prepareRestart.mockImplementation(async () => true);
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  ctx = null;
  vi.useRealTimers();
});

// ─── 用例 ────────────────────────────────

describe("监听注册与启动自检的顺序", () => {
  it("7 个监听器全部注册后才发起启动自检", async () => {
    await mount();

    expect([...h.handlers.keys()].sort()).toEqual([...EVENTS].sort());

    const invokeAt = h.order.indexOf("invoke:check_update");
    const lastListenAt = h.order.reduce((last, cur, i) => (cur.startsWith("listen:") ? i : last), -1);
    expect(invokeAt).toBeGreaterThan(-1);
    // 关键断言：检查必须晚于**最后一个** listen，否则事件可能发在监听之前而丢失。
    expect(invokeAt).toBeGreaterThan(lastListenAt);
  });

  it("24 小时内抑制启动自检，不发起任何更新检查", async () => {
    localStorage.setItem(LAST_CHECK_KEY, String(Date.now()));
    await mount();

    expect(h.invoke).not.toHaveBeenCalledWith("check_update");
    expect(state().status).toBe("idle");
  });

  it("抑制期内手动检查仍可用，并收到手动检查结果", async () => {
    localStorage.setItem(LAST_CHECK_KEY, String(Date.now()));
    await mount();
    expect(h.invoke).not.toHaveBeenCalledWith("check_update");

    await act(async () => { await state().manualCheckForUpdate(); });
    expect(h.invoke).toHaveBeenCalledTimes(1);
    expect(h.invoke).toHaveBeenCalledWith("check_update");
    expect(state().status).toBe("checking");

    await emit("update:uptodate");
    expect(state().status).toBe("uptodate");
    expect(state().manualCheck).toBe(true);
  });

  it("定时器在手动检查后的完整 24 小时抑制期内不联网", async () => {
    localStorage.setItem(LAST_CHECK_KEY, String(Date.now()));
    await mount();
    expect(h.invoke).not.toHaveBeenCalledWith("check_update");

    await act(async () => { vi.advanceTimersByTime(60 * 60 * 1000); });
    await act(async () => { await state().manualCheckForUpdate(); });
    expect(h.invoke).toHaveBeenCalledTimes(1);
    await emit("update:uptodate");

    await act(async () => { vi.advanceTimersByTime(23 * 60 * 60 * 1000); });
    expect(h.invoke).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(24 * 60 * 60 * 1000); });
    await flush();
    expect(h.invoke).toHaveBeenCalledTimes(2);
  });

  it("超过 24 小时后发起可见检查，状态进入检查中", async () => {
    localStorage.setItem(LAST_CHECK_KEY, String(Date.now() - 25 * 60 * 60 * 1000));
    await mount();

    expect(state().status).toBe("checking");
  });
});

describe("启动早期手动检查的监听握手", () => {
  function delayListener(event = "update:checking") {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    h.beforeListen.mockImplementation(async name => {
      if (name === event) await pending;
    });
    return release;
  }

  function replyImmediately(event: string, payload?: unknown) {
    h.invoke.mockImplementation(async cmd => {
      h.order.push(`invoke:${cmd}`);
      if (cmd === "check_update") {
        for (const handler of h.handlers.get(event) ?? []) handler({ payload });
      }
      return undefined;
    });
  }

  it.each([
    ["update:checking", "update:available", "available"],
    ["update:uptodate", "update:uptodate", "uptodate"],
  ])("等待 %s 注册再检查，快速 %s 结果不丢失", async (delayed, result, expected) => {
    const release = delayListener(delayed);
    replyImmediately(result, available());
    await mount();
    await act(async () => { void state().manualCheckForUpdate(); void state().manualCheckForUpdate(); });
    expect(state().status).toBe("checking");
    expect(h.invoke).not.toHaveBeenCalled();
    expect(getOperations().find(o => o.key === "update.check")?.state).toBe("running");

    await act(async () => release());
    await flush();
    expect(state().status).toBe(expected);
    expect(h.invoke).toHaveBeenCalledTimes(1);
    expect(getOperations().find(o => o.key === "update.check")?.state).toBe("success");
    if (expected === "available") expect(state().update?.version).toBe("99.9.9");
    else expect(state().manualCheck).toBe(true);
  });

  it("子组件 effect 在 Provider effect 之前检查也等待监听", async () => {
    const release = delayListener();
    replyImmediately("update:available", available());
    await mount({ checkOnMount: true });
    expect(h.invoke).not.toHaveBeenCalled();
    await act(async () => release());
    await flush();
    expect(state().status).toBe("available");
    expect(h.invoke).toHaveBeenCalledTimes(1);
  });

  it("等待期间卸载立即结束任务，注册完成后不再检查或泄漏监听", async () => {
    const release = delayListener();
    await mount();
    let check!: Promise<void>;
    await act(async () => { check = state().manualCheckForUpdate(); });
    let finished = false;
    void check.then(() => { finished = true; });
    await act(async () => root?.unmount());
    root = null;
    await flush();
    expect(finished).toBe(true);
    expect(getOperations().some(o => o.state === "running")).toBe(false);
    await act(async () => release());
    await flush();
    await check;
    expect(h.invoke).not.toHaveBeenCalled();
    expect(getOperations().some(o => o.state === "running")).toBe(false);
    expect([...h.handlers.values()].flat()).toHaveLength(0);
    expect(localStorage.getItem(LAST_CHECK_KEY)).toBeNull();
  });

  it("StrictMode 清理旧注册后，仅新生命周期发起一次检查", async () => {
    const release = delayListener();
    replyImmediately("update:available", available());
    await mount({ strict: true });
    await act(async () => { void state().manualCheckForUpdate(); });
    await act(async () => release());
    await flush();
    expect(state().status).toBe("available");
    expect(h.invoke).toHaveBeenCalledTimes(1);
    for (const event of EVENTS) expect(h.handlers.get(event)).toHaveLength(1);
  });

  it("注册失败终止等待并提示，重试重新注册且不重复监听", async () => {
    // 本例需要在中途注册失败；阻塞第一个监听直到手动入口占用检查守卫。
    let unblock!: () => void;
    const pending = new Promise<void>(resolve => { unblock = resolve; });
    h.beforeListen.mockImplementation(async event => {
      if (event === "update:checking") await pending;
      if (event === "update:ready") throw new Error("listen denied");
    });
    await mount();
    await act(async () => { void state().manualCheckForUpdate(); });
    await act(async () => unblock());
    await flush();
    expect(state().status).toBe("error");
    expect(state().error).toContain("监听");
    expect(state().error).toContain("listen denied");
    expect(state().errorToastAllowed).toBe(true);
    expect(h.invoke).not.toHaveBeenCalled();
    expect(getOperations().find(o => o.key === "update.check")?.state).toBe("failed");
    expect([...h.handlers.values()].flat()).toHaveLength(0);

    h.beforeListen.mockImplementation(async () => {});
    replyImmediately("update:available", available());
    await act(async () => state().manualCheckForUpdate());
    expect(state().status).toBe("available");
    expect(h.invoke).toHaveBeenCalledTimes(1);
    for (const event of EVENTS) expect(h.handlers.get(event)).toHaveLength(1);
  });

  it("自动注册失败仅显示错误，下一次检查可以恢复", async () => {
    h.beforeListen.mockRejectedValueOnce(new Error("listen denied"));
    await mount();
    expect(state().status).toBe("error");
    expect(state().error).toContain("监听");
    expect(state().errorToastAllowed).toBe(false);
    expect(h.invoke).not.toHaveBeenCalled();
    expect(localStorage.getItem(LAST_CHECK_KEY)).toBeNull();
    await act(async () => state().checkForUpdate());
    await emit("update:uptodate");
    expect(state().status).toBe("uptodate");
    expect(h.invoke).toHaveBeenCalledTimes(1);
  });

  it("旧生命周期延迟注册失败不覆盖新生命周期的检查结果", async () => {
    let rejectOld!: (error: Error) => void;
    h.beforeListen.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectOld = reject; }));
    replyImmediately("update:available", available());
    await mount({ strict: true });
    expect(state().status).toBe("available");
    await act(async () => rejectOld(new Error("old listen denied")));
    await flush();
    expect(state().status).toBe("available");
    expect(state().error).toBeNull();
    expect(h.invoke).toHaveBeenCalledTimes(1);
    for (const event of EVENTS) expect(h.handlers.get(event)).toHaveLength(1);
  });

  it("检查请求失败结束任务，手动重试仍收到终态", async () => {
    await mount();
    await emit("update:uptodate");
    h.invoke.mockRejectedValueOnce(new Error("check denied"));
    await act(async () => state().manualCheckForUpdate());
    expect(state().status).toBe("error");
    expect(state().errorToastAllowed).toBe(true);
    expect(getOperations().find(o => o.key === "update.check")?.state).toBe("failed");
    replyImmediately("update:available", available());
    await act(async () => state().manualCheckForUpdate());
    expect(state().status).toBe("available");
    expect(getOperations().filter(o => o.key === "update.check").map(o => o.state)).toEqual(["failed", "success"]);
  });
});

describe("事件驱动的状态转移", () => {
  it("update:available 带全量字段进入可更新态", async () => {
    await mount();
    await emit("update:available", available());

    expect(state().status).toBe("available");
    expect(state().update).toEqual(available());
  });

  it("update:progress 用 total 算百分比，字节数与速率原样进 state", async () => {
    await mount();
    await emit("update:downloading");
    await emit("update:progress", { downloaded: 5 * 1024 * 1024, total: 20 * 1024 * 1024, bytesPerSec: 2 * 1024 * 1024 });

    expect(state().status).toBe("downloading");
    expect(state().progress).toBe(25);
    expect(state().progressIndeterminate).toBe(false);
    expect(state().downloadedBytes).toBe(5 * 1024 * 1024);
    expect(state().totalBytes).toBe(20 * 1024 * 1024);
    expect(state().bytesPerSec).toBe(2 * 1024 * 1024);
  });

  it("update:timing 记录实际下载源与两阶段耗时，换源时清掉上一源的数字", async () => {
    await mount();
    await emit("update:timing", { source: "Gitee 镜像", checkMs: 1500, downloadMs: null });
    expect(state().updateSource).toBe("Gitee 镜像");
    expect(state().checkMs).toBe(1500);
    expect(state().downloadMs).toBeNull();

    await emit("update:timing", { source: "Gitee 镜像", checkMs: 1500, downloadMs: 10700 });
    expect(state().downloadMs).toBe(10700);

    await emit("update:source");
    expect(state().updateSource).toBeNull();
    expect(state().checkMs).toBeNull();
    expect(state().downloadMs).toBeNull();
  });

  it("下载断流换源时不继续展示旧源的 100% 或速率", async () => {
    await mount();
    await emit("update:downloading");
    await emit("update:progress", { downloaded: 100, total: 100, bytesPerSec: 50 });
    await emit("update:source");
    expect(state().progress).toBe(0);
    expect(state().downloadedBytes).toBe(0);
    expect(state().totalBytes).toBeNull();
    expect(state().bytesPerSec).toBe(0);
    expect(state().progressIndeterminate).toBe(true);
  });

  it("total 为 null 时走不确定态，之后收到 total 能恢复百分比", async () => {
    await mount();
    await emit("update:downloading");
    await emit("update:progress", { downloaded: 1024 * 1024, total: null });

    expect(state().progressIndeterminate).toBe(true);
    expect(state().totalBytes).toBeNull();
    expect(state().downloadedBytes).toBe(1024 * 1024);

    // 恢复：不能一次 null 就永久卡在不确定态（读数会一直扫动）。
    await emit("update:progress", { downloaded: 2 * 1024 * 1024, total: 4 * 1024 * 1024 });
    expect(state().progressIndeterminate).toBe(false);
    expect(state().progress).toBe(50);
  });

  it("下载进行中收到 update:checking / update:available 不回退状态", async () => {
    await mount();
    await emit("update:available", available());
    await act(async () => {
      void state().downloadAndInstall();
    });
    expect(state().status).toBe("downloading");

    await emit("update:checking");
    expect(state().status).toBe("downloading");
    await emit("update:available", available("100.0.0"));
    expect(state().status).toBe("downloading");
    expect(state().update?.version).toBe("99.9.9");
  });

  it("下载进行中收到 update:uptodate 不回退状态（与 checking/available 同款守卫）", async () => {
    await mount();
    await emit("update:available", available());
    await act(async () => {
      void state().downloadAndInstall();
    });
    expect(state().status).toBe("downloading");

    await emit("update:uptodate");
    // 没有守卫时这里会被打成 uptodate：进度读数归零、徽章变「已是最新」，
    // 而下载还在后台跑——用户以为完事了，其实安装包还在下。
    expect(state().status).toBe("downloading");
    expect(state().update?.version).toBe("99.9.9");
  });

  it("update:ready 置 100% 并保留已验签包，不能重复下载", async () => {
    await mount();
    await emit("update:available", available());
    await act(async () => {
      void state().downloadAndInstall();
    });
    await emit("update:ready");

    expect(state().status).toBe("ready");
    expect(state().progress).toBe(100);

    // ready 尚未安装：保留已验签包，不让重复下载覆盖待安装版本。
    h.invoke.mockClear();
    await act(async () => {
      void state().downloadAndInstall();
    });
    expect(h.invoke).not.toHaveBeenCalledWith("start_update");
  });

  it("update:error 记录原始文案并复位下载守卫", async () => {
    await mount();
    await emit("update:available", available());
    await act(async () => {
      void state().downloadAndInstall();
    });
    await emit("update:error", { message: "全部更新源均失败" });

    expect(state().status).toBe("error");
    expect(state().error).toBe("全部更新源均失败");

    h.invoke.mockClear();
    await act(async () => {
      void state().downloadAndInstall();
    });
    expect(h.invoke).toHaveBeenCalledWith("start_update");
  });
});

describe("下载重入防护", () => {
  it("同一帧内连点两次只发起一次 start_update", async () => {
    await mount();
    await emit("update:available", available());

    await act(async () => {
      void state().downloadAndInstall();
      void state().downloadAndInstall();
    });

    expect(h.invoke.mock.calls.filter((c) => c[0] === "start_update")).toHaveLength(1);
  });

  it("没有 update 信息时不发起下载", async () => {
    await mount();
    await act(async () => {
      void state().downloadAndInstall();
    });
    expect(h.invoke).not.toHaveBeenCalledWith("start_update");
  });

  it("下载进行中不接受新检查（runCheck 的 downloadingRef 守卫）", async () => {
    await mount();
    await emit("update:available", available());
    await act(async () => {
      void state().downloadAndInstall();
    });
    expect(state().status).toBe("downloading");

    h.invoke.mockClear();
    await act(async () => {
      void state().checkForUpdate();
    });
    // 守卫生效：invoke 一次都没发生。若没有守卫，后端复查发的 checking/available
    // 会被监听器守卫吃掉，状态永远卡在 checking/下载读数错乱。
    expect(h.invoke).not.toHaveBeenCalledWith("check_update");
  });
});

describe("启动自检的存储降级", () => {
  it("localStorage 读取抛错时降级为可见检查，自检链不中断", async () => {
    // 隐私模式 / 存储被禁：getItem 抛错曾让 doStartupCheck reject，被 .then 链静默
    // 吞掉——表现是"永远不检查更新"。现在降级为"当作超过 24 小时"。
    const getItemSpy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage disabled");
    });
    try {
      await mount();
      expect(state().status).toBe("checking");
      expect(h.invoke).toHaveBeenCalledWith("check_update");
    } finally {
      getItemSpy.mockRestore();
    }
  });
});

describe("确认安装与重启", () => {
  it("下载完成后长期等待用户，不自动安装或重启", async () => {
    await mount(); await emit("update:available", available()); await emit("update:ready");
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(state().status).toBe("ready");
    expect(h.invoke).not.toHaveBeenCalledWith("install_update");
    expect(h.relaunch).not.toHaveBeenCalled();
  });
  it("检查与重复下载不会覆盖待确认的更新包", async () => {
    await mount(); await emit("update:available", available()); await emit("update:ready"); h.invoke.mockClear();
    await act(async () => { await state().checkForUpdate(); await state().downloadAndInstall(); });
    await emit("update:checking"); await emit("update:available", available("100.0.0")); await emit("update:uptodate");
    expect(state().status).toBe("ready"); expect(state().update?.version).toBe("99.9.9");
    expect(h.invoke).not.toHaveBeenCalled();
  });
  it("用户确认后先检查工作，再安装和重启", async () => {
    await mount(); await emit("update:available", available()); await emit("update:ready");
    await advanceToRelaunch();
    expect(h.prepareRestart).toHaveBeenCalledTimes(1);
    expect(h.invoke).toHaveBeenCalledWith("install_update");
    expect(h.prepareRestart.mock.invocationCallOrder[0]).toBeLessThan(h.invoke.mock.invocationCallOrder.slice(-1)[0]);
    expect(h.relaunch).toHaveBeenCalledTimes(1);
  });
  it("重启失败回到就绪态，重试不会重复安装", async () => {
    h.relaunch.mockRejectedValueOnce(new Error("relaunch boom"));
    await mount(); await emit("update:available", available()); await emit("update:ready");
    await advanceToRelaunch();
    expect(state().restarting).toBe(false); expect(state().status).toBe("ready");
    expect(state().error).toContain("relaunch boom");
    await advanceToRelaunch();
    expect(h.invoke.mock.calls.filter(c => c[0] === "install_update")).toHaveLength(1);
    expect(h.relaunch).toHaveBeenCalledTimes(2);
  });
  it("安装失败可重试同一个更新包", async () => {
    await mount(); await emit("update:available", available()); await emit("update:ready");
    h.invoke.mockRejectedValueOnce(new Error("install boom")); await advanceToRelaunch();
    expect(state().status).toBe("ready"); expect(state().restarting).toBe(false);
    expect(state().error).toContain("install boom"); expect(h.relaunch).not.toHaveBeenCalled();
    await advanceToRelaunch();
    expect(h.invoke.mock.calls.filter(c => c[0] === "install_update")).toHaveLength(2);
    expect(h.relaunch).toHaveBeenCalledTimes(1);
  });
  it("同一帧重复确认只安装并重启一次", async () => {
    await mount(); await emit("update:available", available()); await emit("update:ready");
    await act(async () => { void state().restart(); void state().restart(); });
    await act(async () => { vi.advanceTimersByTime(1200); });
    expect(h.invoke.mock.calls.filter(c => c[0] === "install_update")).toHaveLength(1);
    expect(h.relaunch).toHaveBeenCalledTimes(1);
  });
  it("预检取消后不启动安装器，处理完可再次确认", async () => {
    h.prepareRestart.mockResolvedValueOnce(false);
    await mount(); await emit("update:available", available()); await emit("update:ready");
    await advanceToRelaunch();
    expect(h.invoke).not.toHaveBeenCalledWith("install_update"); expect(h.relaunch).not.toHaveBeenCalled();
    expect(state().preparing).toBe(false); expect(state().notesOpen).toBe(false); expect(state().status).toBe("ready");
    expect(state().installBlock).toContain("继续安装");
    await advanceToRelaunch(); expect(h.relaunch).toHaveBeenCalledTimes(1);
    expect(state().installBlock).toBeNull();
  });
});

describe("已是最新（uptodate）与手动/自动区分", () => {
  it("自动检查命中 uptodate 不弹框，4 秒后回 idle", async () => {
    await mount();
    await emit("update:uptodate");

    expect(state().status).toBe("uptodate");
    expect(state().manualCheck).toBe(false);

    await act(async () => {
      vi.advanceTimersByTime(4000);
    });
    expect(state().status).toBe("idle");
  });

  it("手动检查命中 uptodate 才置 manualCheck，可由 acknowledgeUptodate 消费", async () => {
    await mount();
    await emit("update:uptodate");
    await act(async () => {
      void state().manualCheckForUpdate();
    });
    await emit("update:uptodate");

    expect(state().manualCheck).toBe(true);

    await act(async () => {
      state().acknowledgeUptodate();
    });
    expect(state().manualCheck).toBe(false);
  });

  it("auto 与 manual 交替时 manualCheck 只跟随最近一次检查", async () => {
    await mount();
    await emit("update:uptodate");
    await act(async () => {
      void state().manualCheckForUpdate();
    });
    await emit("update:uptodate");
    expect(state().manualCheck).toBe(true);

    await act(async () => {
      state().acknowledgeUptodate();
      void state().checkForUpdate();
    });
    await emit("update:uptodate");
    expect(state().manualCheck).toBe(false);
  });
});

describe("忽略版本记忆", () => {
  it("dismiss 写入 localStorage，isDismissed 只对同版本为真", async () => {
    await mount();
    await emit("update:available", available("99.9.9"));

    await act(async () => {
      state().dismissUpdate();
    });

    expect(localStorage.getItem(DISMISSED_KEY)).toBe("99.9.9");
    expect(state().isDismissed("99.9.9")).toBe(true);
    expect(state().isDismissed("100.0.0")).toBe(false);
    expect(state().isDismissed(undefined)).toBe(false);
  });

  it("重启后仍记得被抑制的版本（从 localStorage 恢复）", async () => {
    localStorage.setItem(DISMISSED_KEY, "99.9.9");
    await mount();
    expect(state().isDismissed("99.9.9")).toBe(true);
  });
});

/**
 * 错误文案（2026-10-22）。
 *
 * 这三组断言锁的是同一件事：**别再把「源上没有 manifest」说成「你的网络有问题」**。
 * 插件对非 2xx 只打日志、最后统一抛 `ReleaseNotFound`，其中文/英文文案固定为
 * `Could not fetch a valid release JSON from the remote`；旧实现看到 "fetch" 就判网络，
 * 于是 Gitee 404 被翻译成「网络连接失败」，而真正的 `error sending request` 落到兜底。
 * 现在由后端 code 定性，字符串启发式只在旧后端/未知类型时兜底。
 */
describe("friendlyError", () => {
  const RELEASE_NOT_FOUND = "Could not fetch a valid release JSON from the remote";

  it("按 code 出文案：manifest 不甩锅给用户网络", () => {
    const fe = friendlyError(`全部更新源均检查失败: ${RELEASE_NOT_FOUND}`, "manifest");
    expect(fe.friendly).toContain("更新");
    expect(fe.friendly).not.toContain("网络");
    // 原始错误必须原样保留，UI 的 title 靠它给用户复制。
    expect(fe.raw).toContain("Could not fetch");
  });

  it("按 code 出文案：network / timeout / signature 各自可辨", () => {
    expect(friendlyError("x", "network").friendly).toContain("网络");
    expect(friendlyError("x", "timeout").friendly).toContain("超时");
    expect(friendlyError("x", "signature").friendly).toContain("校验失败");
    // 验签失败绝不能提示成「网络」——用户会一直重试，永远装不上。
    expect(friendlyError("x", "signature").friendly).not.toContain("网络");
  });

  it("无 code 时回退：插件那句 manifest 错误不能被当成网络故障", () => {
    const fe = friendlyError(`全部更新源均检查失败: ${RELEASE_NOT_FOUND}`);
    expect(fe.friendly).not.toContain("网络连接失败");
    expect(fe.friendly).toContain("更新");
  });

  it("无 code 时回退：真正的请求失败仍识别为网络问题", () => {
    const fe = friendlyError("下载安装失败: error sending request for url (https://x)");
    expect(fe.friendly).toContain("网络");
  });

  it("未知 code 不炸，落到兜底文案", () => {
    const fe = friendlyError("某个没见过的错误", "unknown");
    expect(fe.friendly).toBe("更新失败，请重试");
    expect(fe.raw).toBe("某个没见过的错误");
  });
});

/**
 * 「失败该不该打扰用户」（2026-10-22）。
 *
 * 自动检查（启动自检 / 24h 定时）失败曾经会弹红色 toast：用户什么都没点，开机就收到
 * 「更新服务器连不上」的警报。在公司网络封了 Gitee/GitHub 的环境里，这是每天一次的噪音。
 * 现在只有用户主动发起的动作（手动检查 / 点下载）才弹，状态本身仍然进 error，
 * 徽章与关于页照常显示「重试」，信息不丢。
 */
describe("失败提示的打扰程度", () => {
  it("启动自检失败：状态进 error，但不弹 toast", async () => {
    await mount(); // mount 内部会发起启动自检（自动）
    await emit("update:error", {
      message: "全部更新源均检查失败（已依次尝试）: x",
      code: "manifest",
    });

    expect(state().status).toBe("error");
    expect(state().errorCode).toBe("manifest");
    expect(state().errorToastAllowed).toBe(false);
  });

  it("用户手动检查失败：要弹", async () => {
    await mount();
    await emit("update:uptodate");
    await act(async () => {
      await state().manualCheckForUpdate();
    });
    await emit("update:error", { message: "x", code: "network" });

    expect(state().status).toBe("error");
    expect(state().errorCode).toBe("network");
    expect(state().errorToastAllowed).toBe(true);
  });

  it("下载安装失败：要弹（下载是明确的手动动作）", async () => {
    await mount();
    await emit("update:available", available("9.9.9"));
    await act(async () => {
      await state().downloadAndInstall();
    });
    await emit("update:error", { message: "x", code: "signature" });

    expect(state().errorCode).toBe("signature");
    expect(state().errorToastAllowed).toBe(true);
  });
});

describe("默认更新提醒", () => {
  it("自动发现新版本不打开详情，稍后不持久忽略", async () => {
    await mount(); await emit("update:available", available()); expect(state().notesOpen).toBe(false);
    await act(async () => state().closeUpdateNotes());
    expect(localStorage.getItem(DISMISSED_KEY)).toBeNull();
    await emit("update:checking"); await emit("update:available", available());
    expect(state().notesOpen).toBe(false);
    await emit("update:available", available("100.0.0")); expect(state().notesOpen).toBe(false);
  });
  it("忽略只阻止自动弹框，手动仍可打开详情", async () => {
    localStorage.setItem(DISMISSED_KEY, "99.9.9");
    await mount(); await emit("update:available", available()); expect(state().notesOpen).toBe(false);
    await act(async () => state().openUpdateNotes()); expect(state().notesOpen).toBe(true);
    expect(h.invoke).not.toHaveBeenCalledWith("start_update");
  });
  it("其它确认框关闭后也不主动弹出更新", async () => {
    const modal = document.createElement("div"); modal.setAttribute("role", "dialog"); modal.setAttribute("aria-modal", "true"); document.body.appendChild(modal);
    await mount(); await emit("update:available", available()); expect(state().notesOpen).toBe(false);
    await act(async () => modal.remove()); await flush(); expect(state().notesOpen).toBe(false);
  });
});

describe("提醒等待期间的用户选择", () => {
  it("等待其它弹框期间选择稍后不会再次打开", async () => {
    const modal = document.createElement("div"); modal.setAttribute("role", "dialog"); modal.setAttribute("aria-modal", "true"); document.body.appendChild(modal);
    await mount(); await emit("update:available", available());
    await act(async () => { state().openUpdateNotes(); state().closeUpdateNotes(); });
    await act(async () => modal.remove()); await flush();
    expect(state().notesOpen).toBe(false);
  });
  it("旧版稍后记忆不影响手动查看更新", async () => {
    localStorage.setItem(APP_SLUG + ".dismissed_update_version", "99.9.9");
    await mount(); await emit("update:available", available());
    expect(state().notesOpen).toBe(false);
    await act(async () => state().openUpdateNotes());
    expect(state().notesOpen).toBe(true);
  });
});

describe("检查与下载的单飞", () => {
  it("检查和下载失败各自重试，换源提示只保留在当前尝试", async () => {
    await mount();
    await emit("update:available", available());
    await act(async () => state().manualCheckForUpdate());
    await emit("update:source");
    expect(state().tryingBackup).toBe(true);
    await emit("update:error", { message: "offline", code: "network" });
    h.invoke.mockClear();
    await act(async () => state().retryUpdate());
    expect(h.invoke).toHaveBeenCalledWith("check_update");
    expect(h.invoke).not.toHaveBeenCalledWith("start_update");
    expect(state().tryingBackup).toBe(false);
    await emit("update:available", available());
    await act(async () => state().downloadAndInstall());
    await emit("update:error", { message: "offline", code: "network" });
    h.invoke.mockClear();
    await act(async () => state().retryUpdate());
    expect(h.invoke).toHaveBeenCalledWith("start_update");
  });

  it("检查命令返回后仍等事件终态，重复检查不并发", async () => {
    await mount(); h.invoke.mockClear();
    await act(async () => { await state().manualCheckForUpdate(); });
    expect(h.invoke).not.toHaveBeenCalled();
    await emit("update:available", available());
    await act(async () => { await state().downloadAndInstall(); });
    expect(h.invoke).toHaveBeenCalledWith("start_update");
  });
});


describe("更新任务按事件结束", () => {
  it("自动检查不登记，手动检查只在终态事件到达后结束", async () => {
    await mount(); expect(getOperations()).toHaveLength(0);
    await emit("update:uptodate");
    await act(async () => state().manualCheckForUpdate());
    const task = getOperations().find(o => o.key === "update.check")!;
    expect(task.state).toBe("running");
    await emit("update:available", available());
    expect(getOperations().find(o => o.id === task.id)?.state).toBe("success");
  });
  it("下载请求返回不会结束；未知长度显示真实字节，ready只表示包已验签", async () => {
    await mount(); await emit("update:available", available());
    await act(async () => state().downloadAndInstall());
    const task = getOperations().find(o => o.key === "update.download")!;
    expect(task.state).toBe("running");
    await emit("update:progress", { downloaded: 1234, total: null });
    expect(getOperations().find(o => o.id === task.id)?.progress).toEqual({ done: 1234, total: undefined, unit: "字节" });
    await emit("update:ready");
    expect(getOperations().find(o => o.id === task.id)).toMatchObject({ state: "success", detail: "更新包已下载并验签，等待用户安装" });
  });
  it("安装前取消会结束任务；安装请求没有最终版本成功提示", async () => {
    await mount(); await emit("update:available", available()); await emit("update:ready");
    h.prepareRestart.mockResolvedValueOnce(false);
    await act(async () => state().restart());
    expect(getOperations().find(o => o.key === "update.install")?.state).toBe("cancelled");
    await advanceToRelaunch();
    expect(getOperations()[getOperations().length - 1]?.state).toBe("running");
  });
});

describe("后台自动准备更新", () => {
  it("后台验签完成主动提示，同版本选稍后后不会再次弹出", async () => {
    localStorage.removeItem("shell_update_auto_download");
    await mount(); await emit("update:available", available());
    expect(h.invoke.mock.calls.filter(c => c[0] === "start_update")).toHaveLength(1);
    expect(state().notesOpen).toBe(false);
    await emit("update:available", available());
    await emit("update:ready");
    expect(state().status).toBe("ready");
    expect(state().notesOpen).toBe(true);
    expect(h.prepareRestart).not.toHaveBeenCalled();
    expect(h.invoke).not.toHaveBeenCalledWith("install_update");
    await act(async () => state().closeUpdateNotes());
    await emit("update:ready", available());
    expect(state().notesOpen).toBe(false);
    await act(async () => state().openUpdateNotes());
    expect(state().notesOpen).toBe(true);
    expect(h.relaunch).not.toHaveBeenCalled();
  });
  it("最小化时下载完成，恢复窗口后提示安装", async () => {
    await mount();
    const disposeVisibility = initAppVisibility();
    try {
      await flush();
      await emit("app:visibility", false);
      await emit("update:available", available());
      await emit("update:ready", available());
      expect(state().status).toBe("ready");
      expect(state().notesOpen).toBe(false);
      await emit("app:visibility", true);
      expect(state().notesOpen).toBe(true);
    } finally {
      await act(async () => disposeVisibility());
    }
  });
  it("后台下载失败不弹错误提示，也不会无限重试", async () => {
    localStorage.removeItem("shell_update_auto_download");
    await mount(); await emit("update:available", available());
    await emit("update:error", {message:"offline",code:"network"});
    expect(state().errorToastAllowed).toBe(false);
    await emit("update:available", available());
    expect(h.invoke.mock.calls.filter(c => c[0] === "start_update")).toHaveLength(1);
    await act(async () => state().downloadAndInstall());
    expect(h.invoke.mock.calls.filter(c => c[0] === "start_update")).toHaveLength(2);
  });
  it("忽略的版本不自动下载，手动查看仍然可用", async () => {
    localStorage.removeItem("shell_update_auto_download");
    localStorage.setItem(DISMISSED_KEY,"99.9.9");
    await mount(); await emit("update:available", available());
    expect(h.invoke).not.toHaveBeenCalledWith("start_update");
    await act(async () => state().openUpdateNotes());
    expect(state().notesOpen).toBe(true);
  });
});

it("关闭自动下载后不发起下载，开启后同一版本后台准备一次", async () => {
  await mount(); await emit("update:available", available());
  expect(h.invoke).not.toHaveBeenCalledWith("start_update");
  await act(async () => setUpdateDownloadPreference(true));
  expect(h.invoke.mock.calls.filter(c => c[0] === "start_update")).toHaveLength(1);
  expect(state().notesOpen).toBe(false);
  await act(async () => setUpdateDownloadPreference(false));
  expect(localStorage.getItem("shell_update_auto_download")).toBe("false");
  await emit("update:ready");
  expect(h.invoke).not.toHaveBeenCalledWith("install_update");
});
