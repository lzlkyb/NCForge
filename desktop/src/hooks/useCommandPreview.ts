import { useCallback, useEffect, useRef, useState } from "react";
import { errorToast } from "../lib/errorToast";
import { workspaceEpoch } from "../lib/workspaceEpoch";

export function useCommandPreview<T>() {
  const [preview, setPreview] = useState<T | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const requestRef = useRef(0);
  const previewEpochRef = useRef(workspaceEpoch());

  const load = useCallback(async (request: () => Promise<T>, label: string) => {
    const requestId = ++requestRef.current;
    const epoch = workspaceEpoch();
    setPreviewing(true);
    try {
      const next = await request();
      if (requestId === requestRef.current && epoch === workspaceEpoch()) {
        previewEpochRef.current = epoch;
        setPreview(next);
      }
    } catch (error) {
      if (requestId === requestRef.current && epoch === workspaceEpoch()) errorToast(label, error);
    } finally {
      if (requestId === requestRef.current) setPreviewing(false);
    }
  }, []);

  const close = useCallback(() => {
    requestRef.current++;
    setPreview(null);
    setPreviewing(false);
  }, []);

  useEffect(() => () => { requestRef.current++; }, []);

  return {
    preview: previewEpochRef.current === workspaceEpoch() ? preview : null,
    previewing,
    load,
    close,
  };
}
