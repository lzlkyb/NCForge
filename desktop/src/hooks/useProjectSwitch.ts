import type { QueryClient } from "@tanstack/react-query";
import { beginOperation } from "../lib/operations";
import { toast } from "../components/ui/toast";
import { applyWorkspace } from "../lib/switchWorkspace";
import { requestOpenFile } from "../lib/openFileRequest";
import { isUnderPath, projectForPath } from "../lib/treeProjects";
import { isSameRoot } from "../lib/projectRoots";
import { ensureFilesSaved } from "../lib/terminatePreflight";
import type { LinkedProject } from "../lib/linkedProjects";
import { getHistoryRestorePath } from "../lib/historyRestoreGuard";

/**
 * 跨工程打开文件 / 切换工作区。
 *
 * 从 `FilesTab` 抽出来（组件体量门禁），但边界本身也是对的：这一整块只有三个入口
 * （文件树、搜索命中、最近工作区），而「保存 → 切工作区 → 打开」必须是同一个实现——
 * 分成两份必然出现「从搜索点进去忘了保存」这类分叉。
 *
 * 🔴 v4 起「切换工作区」与「跨工程打开」是**两件事**，别再耦合成一条链路：
 * 点开任何显示工程里的文件都走同一条管道——不关标签、不切工作区、不弹任何框，
 * 「正在看哪个工程」由状态栏 owner chip 表达（Eclipse = Link with Editor + 状态栏）。
 * 只有「最近工作区 / 打开其他工作区…」这些换目录的入口才真的切工作区
 * （关标签、重建索引，代价真实，保留保存确认）。
 *
 * 🔴 v2 起 `root` 只是**会话根**（一个工程目录，进程级能力用它当锚），**不是
 * 「当前工程」身份**：显示集合、读写白名单、编译 / SVN / 启动的目标都按工作区
 * 工程清单（`projects`）走。换会话根只能走「切换工作区」，但看 / 开别工程的文件
 * 不换根、也不换目录。
 */
export function useProjectSwitch({
  root,
  projects,
  queryClient,
  setRoot,
  openFile,
}: {
  root: string | null;
  projects: LinkedProject[];
  queryClient: QueryClient;
  setRoot: (root: string) => void;
  openFile: (path: string, opts?: { preview?: boolean }) => Promise<boolean>;
}) {
  const applyRoot = createRootSwitch(queryClient, setRoot);

  /**
   * 在任意显示工程里打开文件：**同一条管道，不切工作区、不弹框**。
   *
   * 🔴 v2 起没有「当前工程」身份：主工程根内的路径与别的工作区工程走同一条管道，
   * 区别只在内部通道——主工程根内直接开（带行号/列号时走请求通道），别的工作区
   * 工程（导入清单里的，不一定在 `.classpath` 闭包里——归属判定用显示清单）走
   * 请求通道：它会在当前会话里消费这条打开请求，行号 / 列号一起带上。后端的读写
   * 白名单覆盖同一份显示清单，别工程的文件读得到、也写得了；编译 / 自动编译 /
   * SVN / 元数据索引同样按文件所属工程走（批次 B / C 已落地，`projectRoots.owningRoot`）。
   *
   * 不在任何显示工程里的路径仍然只提示：那种路径后端也会拒，硬开只会得到一个错误。
   */
  const openPath = (path: string, pos?: { line?: number; column?: number }) => {
    if (!root) return;
    if (isUnderPath(path, root)) {
      if (pos?.line != null) requestOpenFile({ path, ...pos });
      // 单击文件树不建「预览标签」：预览会把上一个没固定的预览页签顶掉，用户读成
      // 「新文件替换了刚打开的那个」。这里一律开成固定标签，一条一个页签。
      else void openFile(path);
      return;
    }
    if (!projectForPath(path, projects)?.root) {
      toast("这个文件不在任何关联工程里", "warning");
      return;
    }
    requestOpenFile({ path, ...pos });
  };

  return { applyRoot, openPath };
}

/** 欢迎页与工作台共用同一套保存、取消和目录校验流程。 */
export function createRootSwitch(queryClient: QueryClient, setRoot: (root: string) => void) {
  /**
   * 切工作区的唯一实现。返回值区分「成功」「用户取消保存」「失败」：
   * `applyRoot` 对外只回报错误文案。
   */
  const switchWorkspace = async (path: string): Promise<{ ok: boolean; message?: string }> => {
    if (getHistoryRestorePath()) return { ok: false, message: "正在恢复本地版本，请完成后再切换工程" };
    const task=beginOperation({key:"workspace.switch",label:"切换工程",scope:path,page:"files",phase:"检查未保存文件"});
    if(!task) return {ok:false,message:"正在切换工程，请等待当前操作结束"};
    try {
      if (!(await ensureFilesSaved("切换工程"))) {task.finish("cancelled","已取消切换，当前工程未变");return {ok:false};}
      if (getHistoryRestorePath()) { task.finish("cancelled", "本地版本正在恢复，已保留当前工程"); return { ok: false, message: "正在恢复本地版本，请完成后再切换工程" }; }
      task.update({phase:"验证目录并切换工作区"});
      // 切换的副作用（关模型 / 停 jdt.ls / 清会话 / 失效 svn 缓存）统一在 lib 里，
      // 各入口各写一套必然分叉
      const shown = await applyWorkspace(path, queryClient);
      setRoot(shown);
      // 选到工作区目录时后端会挑一个子工程当会话根：别让用户以为打开的是他点的
      // 那个目录（树头 / 状态栏显示的都是收敛后的工程名）。只在「挑中了子目录」
      // 时提示，单纯的路径规范化不打扰。
      if (!isSameRoot(shown, path) && isUnderPath(shown, path)) {
        toast(`所选目录是工作区，已自动打开工程：${shown}`, "info");
      }
      task.finish("success","工程已切换；代码智能按新工程单独准备");
      return { ok: true };
    } catch (e) {
      const message = `无法打开目录：${e}`;
      // 返回值给引导页留在输入框下方，toast 给树头 / 最近工作区这些没有行内位置的入口
      task.finish("failed",message);
      toast(message, "error");
      return { ok: false, message };
    }
  };

  const applyRoot = async (path: string): Promise<string | null> => {
    const r = await switchWorkspace(path);
    return r.message ?? null;
  };

  return applyRoot;
}
