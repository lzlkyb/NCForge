import { useEffect, useRef, useState } from "react";
import { bmfMdp, type MdpPreview, type MdpReceipt } from "../lib/bmfMdp";
import { dbApi, type DbConn } from "../lib/dbApi";
import { pickFolder, pickFolderError } from "../lib/folderPicker";

type Operation = "load" | "studio" | "target" | "prepare" | "publish" | "readback";

interface ReviewState {
  studio: string;
  provider: string;
  targetId: string;
  preview: MdpPreview | null;
  receipt: MdpReceipt | null;
}

const EMPTY: ReviewState = { studio: "", provider: "", targetId: "", preview: null, receipt: null };
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export function useMetaMdp(path: string) {
  const [targets, setTargets] = useState<DbConn[]>([]);
  const [state, setState] = useState<ReviewState>(EMPTY);
  const [busy, setBusy] = useState<Operation | null>("load");
  const [error, setError] = useState("");
  const running = useRef(false);

  useEffect(() => {
    let active = true;
    void Promise.allSettled([dbApi.list(), bmfMdp.current(path)]).then(([list, current]) => {
      if (!active) return;
      const saved = list.status === "fulfilled" ? list.value : [];
      setTargets(saved);
      if (list.status === "rejected") setError(errorText(list.reason));
      if (current.status === "fulfilled" && current.value) {
        const { preview, receipt } = current.value;
        setState({ studio: preview.studio, provider: preview.plan.provider, targetId: preview.targetId, preview, receipt });
      } else {
        const testTargets = saved.filter((target) => target.env === "test" && isOracleThin(target));
        setState({ ...EMPTY, targetId: testTargets.length === 1 ? testTargets[0].id : "" });
        if (current.status === "rejected") setError(errorText(current.reason));
      }
      setBusy(null);
    });
    return () => { active = false; };
  }, [path]);

  const perform = async (operation: Operation, action: () => Promise<void>) => {
    if (running.current || busy) return;
    running.current = true;
    setBusy(operation);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      running.current = false;
      setBusy(null);
    }
  };

  const discard = async () => {
    if (state.preview) await bmfMdp.discard(state.preview.ticket);
  };
  const selectTarget = (targetId: string) => perform("target", async () => {
    await discard();
    setState({ ...state, targetId, preview: null, receipt: null });
  });
  const selectStudio = () => perform("studio", async () => {
    const studio = await pickFolder({ title: "选择 UAP Studio 安装目录", defaultPath: state.studio || undefined })
      .catch((cause) => { throw new Error(pickFolderError(cause)); });
    if (!studio) return;
    await discard();
    setState({ ...state, studio, provider: "", preview: null, receipt: null });
    const result = await bmfMdp.probe(studio);
    setState((previous) => ({ ...previous, provider: result.provider }));
  });
  const prepare = () => perform("prepare", async () => {
    const preview = await bmfMdp.prepare(path, state.studio, state.targetId);
    setState({ ...state, preview, receipt: null });
  });
  const publish = (confirmation: string) => {
    const preview = state.preview;
    if (!preview || state.receipt) return Promise.resolve();
    return perform("publish", async () => {
      try {
        const receipt = await bmfMdp.publish(preview.ticket, confirmation);
        setState({ ...state, receipt });
      } catch (cause) {
        // The response can fail after dispatch. Check the backend before offering the same confirmation again.
        const current = await bmfMdp.current(path).catch(() => undefined);
        if (current?.receipt) setState({ ...state, receipt: current.receipt });
        if (current === undefined) {
          setState({ ...state, receipt: { status: "unknown", applied: 0, total: preview.plan.steps.length, readback: null, message: null } });
        }
        throw cause;
      }
    });
  };
  const readback = () => {
    const { preview, receipt } = state;
    if (!preview || !receipt) return Promise.resolve();
    return perform("readback", async () => {
      const result = await bmfMdp.readback(preview.ticket);
      setState({ ...state, receipt: { ...receipt, readback: result } });
    });
  };

  return { ...state, targets, busy, error, selectTarget, selectStudio, prepare, publish, readback };
}

export const isOracleThin = (conn: Pick<DbConn, "url">) => /^jdbc:oracle:thin:@/i.test(conn.url?.trim() ?? "");
