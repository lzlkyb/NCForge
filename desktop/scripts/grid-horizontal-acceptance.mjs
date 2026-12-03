// 横向滚动观感验收：拖滚动条时网格里不能出现「没有单元格」的空白带。
//
// 判据不看滚动结束后的终态 —— 那种测法在「先卸载列、下一帧再挂回来」的旧实现上是绿的
// （历史 smoothness 报告就这么漏掉了这个问题）。这里在 **scroll 事件派发之后、浏览器绘制
// 之前** 同步采样：React 已经跑完，此刻的 DOM 就是下一帧要画出来的内容，缺列就是空白。
//
//   npm run vite:dev                       # 另开一个终端
//   node scripts/grid-horizontal-acceptance.mjs
//   node scripts/grid-horizontal-acceptance.mjs --columns 300 --step 1600   # 走虚拟化分支
//
// 大步长默认取「一屏宽」= 拖一次滚动条的真实位移。**必须大于横向缓冲带**
// （虚拟化分支的 `padX = 0.75 屏宽`），否则新视口仍然落在已挂载的窗口里，
// 判据恒绿、测了个空 —— 早先用 400px 跑出来的 0 露白就是这么来的。
//
// 页面是 `grid-scroll-fixture.html`：只挂一个 ResultGrid，不吃 IPC、不写数据库。
/* global document */
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const arg = (name, fallback) => {
  const index = process.argv.indexOf('--' + name);
  return index > 0 ? Number(process.argv[index + 1]) : fallback;
};
const base = process.env.NC_PREVIEW_URL ?? 'http://localhost:1420';
const columns = arg('columns', 100);
/** 0 = 自动取一屏宽（拖一次滚动条的真实位移，必须大于横向缓冲带才能测出露白）。 */
const step = arg('step', 0);

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}/grid-scroll-fixture.html?wide=${columns}&rows=${arg('rows', 200)}`, { waitUntil: 'domcontentloaded' });
  await page.locator('.dbx-grid .dbx-gc').first().waitFor({ timeout: 30000 });

  const report = await Promise.race([
    page.evaluate(async ({ step }) => {
    const grid = document.querySelector('.dbx-grid');
    const headH = document.querySelector('.dbx-grid .dbx-ghead')?.getBoundingClientRect().height ?? 40;
    const rect = grid.getBoundingClientRect();
    const max = grid.scrollWidth - grid.clientWidth;
    // 采样点横向铺满数据区（跳过 sticky 行号列），纵向取数据区中部，避开表头与横向滚动条。
    const gutter = document.querySelector('.dbx-grid .dbx-gc.rn')?.getBoundingClientRect().width ?? 0;
    const x0 = rect.left + gutter + 6, x1 = rect.left + Math.min(rect.width, grid.clientWidth) - 6;
    const y = rect.top + headH + Math.max(20, (rect.height - headH) / 2);
    const points = Array.from({ length: 24 }, (_, i) => x0 + (x1 - x0) * (i / 23));
    const holesAt = () => points.filter(x => !document.elementFromPoint(x, y)?.closest('.dbx-gc')).length;

    /**
     * 串行推进：每到一个位置，等 scroll 事件（React 的 handler 已处理完）再采样。
     * 采样点落在 `.dbx-gc` 之外 = 该列此刻没有 DOM，下一帧就是背景色。
     *
     * 必须逐格 await：`scroll` 是异步派发的，一次性设最终值只会收到最后一次事件，
     * 中间那些位置根本没被观察过。两个坑：① 位置没变（被 clamp 到 max、或起点就是 0）
     * 浏览器不派发事件，必须跳过否则整条验收挂死；② 事件万一来不了要有超时兜底。
     */
    const sweep = async lefts => {
      const faults = [];
      for (const left of lefts) {
        const before = grid.scrollLeft;
        grid.scrollLeft = left;
        if (grid.scrollLeft === before) continue;
        await new Promise(resolve => {
          const onScroll = () => {
            grid.removeEventListener('scroll', onScroll);
            clearTimeout(guard);
            const holes = holesAt();
            if (holes) faults.push({ left: Math.round(grid.scrollLeft), holes });
            resolve();
          };
          const guard = setTimeout(() => {
            grid.removeEventListener('scroll', onScroll);
            resolve();
          }, 500);
          grid.addEventListener('scroll', onScroll);
        });
      }
      return faults;
    };

    // 大步长 = 一屏宽：拖动滚动条一次的真实位移，必须越过横向缓冲带。
    const stride = step > 0 ? step : Math.round(grid.clientWidth);
    const coarse = [];
    for (let left = 0; left <= max; left += stride) coarse.push(left);
    const faults = await sweep(coarse);

    grid.scrollLeft = 0;
    const fine = [];
    for (let left = 0; left <= max; left += 40) fine.push(left);
    const drift = await sweep(fine);

    // 终态也要真的有内容（防「不露白但整块空着」的假绿）。
    grid.scrollLeft = max;
    const painted = points.filter(x => document.elementFromPoint(x, y)?.closest('.dbx-gc')).length;
    return { max, stride, points: points.length, sweep: coarse.length, driftSweep: fine.length, faults: faults.slice(0, 10), faultCount: faults.length, drift: drift.slice(0, 10), driftCount: drift.length, painted };
    }, { step }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('横向推进超时：scroll 事件没按预期派发')), 180000)),
  ]);

  assert.ok(report.max > 0, '宽表必须能横向滚动，否则这次验收没有意义');
  assert.equal(report.faultCount, 0, `大步长推进时 ${report.faultCount} 个位置露白：${JSON.stringify(report.faults)}`);
  assert.equal(report.driftCount, 0, `小步长推进时 ${report.driftCount} 个位置露白：${JSON.stringify(report.drift)}`);
  assert.equal(report.painted, report.points, `滚到最右端后可视区只剩 ${report.painted}/${report.points} 个采样点有单元格`);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ columns, ...report, errors }));
} finally {
  await browser.close();
}
