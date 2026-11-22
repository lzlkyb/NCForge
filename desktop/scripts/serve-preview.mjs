#!/usr/bin/env node
/**
 * 预览 / 浏览器门禁用的 dev server 生命周期管理（motion:check、modals:audit 等用 1425）。
 *
 * 🔴 存在理由（2026-11-22 实测）：后台任务停止只杀 shell（npx / bash 外壳），
 * 真正的 `vite.js` node 子进程会孤儿化，继续占端口并写 `node_modules/.vite/deps`。
 * 残留两个以上实例互踩依赖预打包缓存，单页导航能从 9s 拖到 **120s**：表现是所有
 * `page.goto` 30s 超时，`ok` 集合每轮不同，看着像 flaky，其实是进程污染。
 *
 * 对策照 cc-bridge 的思路（`src/mcp/bridge/{spawn,session}.rs`）：
 *   ① 进程树终止优先（Windows `taskkill /T /F`，等于 TerminateJobObject 的 CLI 版）；
 *   ② 状态落盘（pid + port），停的时候按记录杀，不靠「记得补刀」；
 *   ③ 起之前先验端口归属，已有别人的实例就拒绝，别默默起第二个。
 *
 * 用法：
 *   node scripts/serve-preview.mjs                    # 前台：起服务、打印 READY、Ctrl+C 收摊
 *   node scripts/serve-preview.mjs --start            # 后台：起完就返回（幂等，已在跑则复用）
 *   node scripts/serve-preview.mjs --status           # 看状态：pid 活着吗、端口谁占着、HTTP 通不通
 *   node scripts/serve-preview.mjs --stop             # 按记录整树终止 + 验端口释放
 *   --port 1425          默认 1425
 *   --host 127.0.0.1     默认 127.0.0.1（🔴 不写 localhost：vite 默认只绑 [::1]，
 *                        而 check-motion.mjs 走 127.0.0.1，会 ERR_CONNECTION_REFUSED）
 *   --ready-url motion-preview.html   起完后额外等这个路径返回 2xx/3xx
 *                        🔴 别写前导斜杠：Git Bash（MSYS）会把它转成 Windows 绝对路径
 *   --force             端口被陌生进程占着时先杀它（会先打印是谁）
 *   --timeout 60        等就绪的秒数
 */
import { spawn, spawnSync } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync, openSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IS_WIN = process.platform === "win32";

function parseArgs(argv) {
  const opts = { port: 1425, host: "127.0.0.1", readyUrl: null, mode: "foreground", force: false, timeout: 60 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--port") opts.port = Number(argv[++i]);
    else if (a === "--host") opts.host = argv[++i];
    else if (a === "--ready-url") opts.readyUrl = normalizeReadyPath(argv[++i]);
    else if (a === "--timeout") opts.timeout = Number(argv[++i]);
    else if (a === "--force") opts.force = true;
    else if (a === "--start") opts.mode = "start";
    else if (a === "--stop") opts.mode = "stop";
    else if (a === "--status") opts.mode = "status";
    else if (a === "--help" || a === "-h") opts.mode = "help";
    else throw new Error(`未知参数：${a}（--help 看用法）`);
  }
  opts.url = `http://${opts.host}:${opts.port}`;
  return opts;
}

/**
 * 🔴 Git Bash / MSYS 会把 `/motion-preview.html` 这种前导斜杠参数**转成 Windows 绝对路径**
 * （`C:/Program Files/Git/motion-preview.html`），拼进 URL 就是 `Invalid URL`。
 * 这里统一归一：完整 URL 原样用；被转过的一律取文件名；其余补前导斜杠。
 */
function normalizeReadyPath(value) {
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;
  let p = value;
  if (/^[A-Za-z]:[\\/]/.test(p)) p = p.split(/[\\/]/).pop() || "";
  return `/${p.replace(/^\/+/, "")}`;
}

const stateFile = port => path.join(os.tmpdir(), `ncforge-preview-${port}.json`);
const logFile = port => path.join(os.tmpdir(), `ncforge-preview-${port}.log`);

function readState(port) {
  const file = stateFile(port);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null; // 半截文件=上次写崩了，当没有
  }
}
function writeState(state) {
  writeFileSync(stateFile(state.port), JSON.stringify(state, null, 1), "utf8");
}
function clearState(port) {
  try {
    unlinkSync(stateFile(port));
  } catch {
    /* 已经不在了 */
  }
}

/** pid 是否活着。Windows 上 `process.kill(pid, 0)` 走 OpenProcess；EPERM 说明进程在但没权限。 */
function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

/** 谁在监听这个端口。返回 pid 或 null（没监听 / 查不出来）。 */
function portOwner(port) {
  try {
    if (IS_WIN) {
      // netstat 输出是 GBK，但我们要的行只有 ASCII（LISTENING + 数字），utf8 读不会坏
      const out = execFileSync("netstat", ["-ano"], { encoding: "utf8", windowsHide: true });
      for (const line of out.split(/\r?\n/)) {
        if (!line.includes("LISTENING")) continue;
        const local = line.trim().split(/\s+/)[1] || "";
        if (!local.endsWith(`:${port}`)) continue;
        const pid = Number(line.trim().split(/\s+/).pop());
        if (Number.isFinite(pid) && pid > 0) return pid;
      }
      return null;
    }
    const out = execFileSync("lsof", ["-ti", `tcp:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" });
    const pid = Number(out.trim().split(/\s+/)[0]);
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch {
    return null; // lsof 不存在 / 没有匹配 = 没人监听
  }
}

/** 整树终止：Windows `taskkill /T /F`（含孙进程），Unix 打进程组。 */
function killTree(pid) {
  if (!pid) return;
  if (IS_WIN) {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true });
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* 已经没了 */
    }
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

function portOpen(port) {
  return new Promise(resolve => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    const done = ok => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(700);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

function httpStatus(url) {
  return new Promise(resolve => {
    const req = http.get(url, { timeout: 5000 }, res => {
      res.resume();
      resolve(res.statusCode || 0);
    });
    req.on("timeout", () => {
      req.destroy();
      resolve(0);
    });
    req.on("error", () => resolve(0));
  });
}

async function waitReady(opts) {
  const target = opts.readyUrl && /^https?:\/\//i.test(opts.readyUrl) ? opts.readyUrl : `${opts.url}${opts.readyUrl ?? ""}`;
  const deadline = Date.now() + opts.timeout * 1000;
  while (Date.now() < deadline) {
    if (await portOpen(opts.port)) {
      // 🔴 先问 `/@vite/client`：它是 vite 自己发的常驻静态件，200 就说明 server 真在服务，
      // 比「端口通」强，又不像整页那样要冷转换整个模块图（那会把就绪判断拖成 20s+）。
      if ((await httpStatus(`${opts.url}/@vite/client`)) === 200) {
        if (!opts.readyUrl) return true;
        // 指定了 ready-url 就再等页面本身：门禁要的是页面可服务，顺带把模块图预热掉
        const code = await httpStatus(target);
        if (code >= 200 && code < 400) return true;
      }
    }
    await sleep(300);
  }
  return false;
}

async function waitPortFree(port, ms = 10000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (!portOwner(port)) return true;
    await sleep(200);
  }
  return !portOwner(port);
}

function describeOwner(pid) {
  if (!pid) return "（查不到归属）";
  try {
    const out = IS_WIN
      ? execFileSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true })
      : execFileSync("ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8" });
    const name = IS_WIN ? (out.match(/"([^"]+)"/) || [])[1] : out.trim();
    return `pid=${pid} ${name || ""}`.trim();
  } catch {
    return `pid=${pid}`;
  }
}

/**
 * 端口上的监听者是不是「本工具留下的 vite」。
 * 🔴 只盯着端口不肯放过，就会出现「记录丢了 → 旧 vite 还在 → 新起一个 → 两个互踩缓存」，
 * 也就是 2026-11-22 那次 9s→120s 的事故。这里按命令行认亲：含 vite 才敢自动杀，
 * 别的进程（用户自己的服务、别人的 dev server）仍要 --force 显式确认。
 */
function looksLikeVite(pid) {
  if (!pid) return false;
  try {
    const cmd = IS_WIN
      ? execFileSync("wmic", ["process", "where", `processid=${pid}`, "get", "commandline"], { encoding: "utf8", windowsHide: true })
      : readFileSync(`/proc/${pid}/cmdline`, "utf8");
    return /vite(\.js|[\\/]|\.cmd|\.exe)/i.test(cmd);
  } catch {
    return false;
  }
}

/** 起 vite 本身。直接 node 起 vite.js：少一层 npx 外壳，父子关系才是真的。 */
function spawnVite(opts, { detached }) {
  const viteBin = path.join(ROOT, "node_modules", "vite", "bin", "vite.js");
  if (!existsSync(viteBin)) throw new Error(`找不到 vite（${viteBin}），先 npm install`);
  // 🔴 走专用配置：只为把 cacheDir 换到 .vite-preview。与 `npm run vite:dev`（1420）
  // 共用 node_modules/.vite 时，两边会互相判定「有新依赖」→ 全量重建 → 导航从 9s 变 120s。
  const previewConfig = path.join(ROOT, "scripts", "preview.vite.config.mjs");
  const args = [viteBin, "--port", String(opts.port), "--strictPort", "--host", opts.host];
  if (existsSync(previewConfig)) args.push("--config", previewConfig);
  if (detached) {
    const fd = openSync(logFile(opts.port), "w");
    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      detached: IS_WIN,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
    });
    child.unref();
    return child;
  }
  return spawn(process.execPath, args, {
    cwd: ROOT,
    detached: !IS_WIN, // Unix 要自成进程组，killTree 才能打 -pid
    stdio: "inherit",
  });
}

/** 停掉记录在案的实例；顺带处理「记录没了但端口还占着」的残留。 */
async function stop(opts, { force = false } = {}) {
  const state = readState(opts.port);
  const owner = portOwner(opts.port);
  if (!state && !owner) {
    clearState(opts.port);
    console.log(`STOPPED（本来就没在跑，端口 ${opts.port} 空闲）`);
    return 0;
  }
  const targets = new Set();
  if (state?.vitePid && pidAlive(state.vitePid)) targets.add(state.vitePid);
  if (state?.wrapperPid && pidAlive(state.wrapperPid)) targets.add(state.wrapperPid);
  // 端口归属者不一定等于记录里的 pid（上上轮的孤儿、记录被删…）。认亲是 vite 就一起杀，
  // 陌生进程只报告（--force 才杀）：误杀用户自己的服务比留个孤儿更糟。
  if (owner && !targets.has(owner)) {
    if (force || looksLikeVite(owner)) {
      targets.add(owner);
      if (!force) console.log(`↳ 端口上是上次残留的 vite（${describeOwner(owner)}），一并清掉`);
    } else {
      console.log(`⚠️ 端口 ${opts.port} 被「不是本工具」的进程占着：${describeOwner(owner)}`);
    }
  }
  for (const pid of targets) {
    killTree(pid);
    console.log(`KILLED ${describeOwner(pid)}（整树）`);
  }
  clearState(opts.port);
  if (!targets.size) {
    console.log(`STOPPED（记录已清；端口 ${opts.port} 仍由 ${describeOwner(owner)} 占用——要杀它加 --force）`);
    return owner ? 1 : 0;
  }
  if (!(await waitPortFree(opts.port))) {
    console.log(`⚠️ 端口 ${opts.port} 在 10s 内没释放，仍由 ${describeOwner(portOwner(opts.port))} 占用`);
    return 1;
  }
  console.log(`STOPPED（端口 ${opts.port} 已释放）`);
  return 0;
}

/**
 * 起之前先把端口抢干净。返回 true = 端口可用。
 * 残留的 vite 自动清（它们就是本工具的产物）；陌生进程要 --force。
 */
async function reclaimPort(opts) {
  const owner = portOwner(opts.port);
  if (!owner) return true;
  if (looksLikeVite(owner)) {
    console.log(`↳ 端口 ${opts.port} 上是上次残留的 vite（${describeOwner(owner)}），先清掉`);
    killTree(owner);
    if (await waitPortFree(opts.port)) return true;
    console.log(`❌ 清掉残留后端口 ${opts.port} 仍被占用（${describeOwner(portOwner(opts.port))}）`);
    return false;
  }
  if (!opts.force) {
    console.log(`❌ 端口 ${opts.port} 已被占用：${describeOwner(owner)}（不是 vite；确认要杀加 --force）`);
    return false;
  }
  console.log(`FORCE 杀掉端口占用者：${describeOwner(owner)}`);
  killTree(owner);
  if (await waitPortFree(opts.port)) return true;
  console.log(`❌ 端口 ${opts.port} 杀完仍被占用，放弃`);
  return false;
}

async function startDetached(opts) {
  const state = readState(opts.port);
  if (state && pidAlive(state.vitePid) && (await portOpen(opts.port))) {
    console.log(`ALREADY_RUNNING ${opts.url} vitePid=${state.vitePid}`);
    return 0;
  }
  if (state) clearState(opts.port); // 记录过期（进程已死）

  if (!(await reclaimPort(opts))) return 1;

  const child = spawnVite(opts, { detached: true });
  writeState({ port: opts.port, host: opts.host, url: opts.url, vitePid: child.pid, startedAt: new Date().toISOString() });
  // 🔴 就绪检测自身抛错（URL 拼错等）也必须回滚——detached 子进程没人会替你收尸
  let ready = false;
  try {
    ready = await waitReady(opts);
  } catch (e) {
    killTree(child.pid);
    clearState(opts.port);
    throw e;
  }
  if (!ready) {
    killTree(child.pid);
    clearState(opts.port);
    console.log(`❌ ${opts.timeout}s 内没就绪，已回滚（日志：${logFile(opts.port)}）`);
    return 1;
  }
  console.log(`READY ${opts.url} vitePid=${child.pid} log=${logFile(opts.port)}`);
  return 0;
}

async function runForeground(opts) {
  const state = readState(opts.port);
  if (state && pidAlive(state.vitePid) && (await portOpen(opts.port))) {
    console.log(`ALREADY_RUNNING ${opts.url} vitePid=${state.vitePid}（要重启先 --stop）`);
    return 0;
  }
  if (state) clearState(opts.port);
  if (!(await reclaimPort(opts))) return 1;

  const child = spawnVite(opts, { detached: false });
  writeState({ port: opts.port, host: opts.host, url: opts.url, vitePid: child.pid, wrapperPid: process.pid, startedAt: new Date().toISOString() });

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    killTree(child.pid);
    clearState(opts.port);
  };
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => (cleanup(), process.exit(0)));
  process.on("exit", cleanup);

  let ready = false;
  try {
    ready = await waitReady(opts);
  } catch (e) {
    cleanup();
    throw e;
  }
  if (!ready) {
    cleanup();
    console.log(`❌ ${opts.timeout}s 内没就绪，已回滚`);
    return 1;
  }
  console.log(`READY ${opts.url} vitePid=${child.pid}（Ctrl+C 收摊）`);
  const code = await new Promise(resolve => child.on("exit", c => resolve(c ?? 0)));
  cleanup();
  return code;
}

async function status(opts) {
  const state = readState(opts.port);
  const owner = portOwner(opts.port);
  const open = await portOpen(opts.port);
  const viteUp = open ? (await httpStatus(`${opts.url}/@vite/client`)) === 200 : false;
  console.log(`port=${opts.port} listener=${owner ? describeOwner(owner) : "无"} vite=${viteUp ? "up" : "down"}`);
  if (state) {
    console.log(`state: vitePid=${state.vitePid} alive=${pidAlive(state.vitePid)} started=${state.startedAt}`);
    if (state.vitePid && owner && Number(state.vitePid) !== owner) {
      console.log(`⚠️ 记录的 pid 和端口归属不一致 —— 记录是残留，端口上跑的是别的东西`);
    }
  } else if (owner) {
    console.log(`state: 无记录${looksLikeVite(owner) ? "（端口上是残留的 vite，--stop 可清）" : ""}`);
  } else {
    console.log(`state: 无记录`);
  }
  return open && viteUp ? 0 : 1;
}

const opts = parseArgs(process.argv.slice(2));
const HELP = `用法：node scripts/serve-preview.mjs [--start|--stop|--status] [--port 1425] [--host 127.0.0.1]
      [--ready-url motion-preview.html] [--force] [--timeout 60]
  不带动作 = 前台起服务（Ctrl+C 收摊）；--start = 后台起完返回；--stop = 整树终止并验端口；--status = 看状态`;

try {
  if (opts.mode === "help") {
    console.log(HELP);
  } else if (opts.mode === "stop") {
    process.exit(await stop(opts, { force: opts.force }));
  } else if (opts.mode === "status") {
    process.exit(await status(opts));
  } else if (opts.mode === "start") {
    process.exit(await startDetached(opts));
  } else {
    process.exit(await runForeground(opts));
  }
} catch (e) {
  console.log(`❌ ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}
