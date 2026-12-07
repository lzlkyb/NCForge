import { useEffect, useRef, useState } from "react";

export const MOTION_SCENES = [
  ["fresh", "首次查询", "首次读取时，在空结果区感知查询正在进行。"],
  ["refresh", "刷新结果", "上次结果保持可读；查询轨道只在边缘运行。"],
  ["long", "长时间等待", "场景从第 12 秒开始，展示长查询的说明与出口。"],
  ["script", "脚本执行", "只突出当前语句，计数表示条数，不表示剩余时间。"],
  ["cancelling", "停止确认", "停止请求已经发出，仍需等待数据库确认。"],
  ["success", "完成", "结果立即可用，动效收束后保留完成摘要。"],
  ["empty", "零行", "查询已完成；没有匹配记录也是正常结果。"],
  ["error", "失败", "新查询失败，清楚标记仍在显示的上次结果。"],
] as const;
export type MotionScene = typeof MOTION_SCENES[number][0];
export type DemoRun = { scene: MotionScene | "cancelled"; id: number; startedAt: number; endedAt?: number; retained: boolean; revealResult?: boolean };
export const isQueryActive = (scene: DemoRun["scene"]) => ["fresh", "refresh", "long", "script", "cancelling"].includes(scene);
export function createDemoRun(scene: DemoRun["scene"], id = 1, now = Date.now()): DemoRun {
  const active = isQueryActive(scene);
  return { scene, id, startedAt: now - (scene === "long" ? 12_000 : active ? 0 : 2300),
    endedAt: active ? undefined : now, retained: ["refresh", "long", "cancelling", "success", "error"].includes(scene), revealResult: scene === "success" };
}
export function useQueryMotionDemo(initial: MotionScene) {
  const [run, setRun] = useState(() => createDemoRun(initial));
  const [playing, setPlaying] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const clear = () => { clearTimeout(timer.current); timer.current = undefined; };
  useEffect(() => () => clearTimeout(timer.current), []);
  const select = (scene: MotionScene) => { clear(); setPlaying(false); setRun(current => createDemoRun(scene, current.id + 1)); };
  const stop = () => {
    clear(); setPlaying(false);
    setRun(current => isQueryActive(current.scene) && current.scene !== "cancelling" ? { ...current, scene: "cancelling" } : current);
  };
  const complete = () => {
    clear(); setPlaying(false);
    setRun(current => !isQueryActive(current.scene) ? current : { ...current, endedAt: Date.now(),
      scene: current.scene === "cancelling" ? "cancelled" : "success", retained: current.scene === "cancelling" ? current.retained : true,
      // Reveal only newly arriving content; refreshing must not animate the readable old grid.
      revealResult: current.scene !== "cancelling" && !current.retained });
  };
  const play = () => {
    clear(); setPlaying(true); setRun(current => createDemoRun("fresh", current.id + 1));
    timer.current = setTimeout(() => {
      timer.current = undefined; setPlaying(false);
      // Stopping or selecting another scene clears this timer; a late demo finish cannot overwrite it.
      setRun(current => current.scene === "fresh" ? { ...current, scene: "success", retained: true, revealResult: true, endedAt: Date.now() } : current);
    }, 4200);
  };
  return { run, playing, select, stop, complete, play };
}
