import { useRef, useState } from "react";
import { patchBuildErrors, type PatchBuildField } from "../lib/patchValidation";

/** 错误随当前输入派生，避免修正字段后仍残留上次提交的提示。 */
export function usePatchValidation(desc: string, dir: string, count: number) {
  const [attempted, setAttempted] = useState(false);
  const descRef = useRef<HTMLInputElement>(null);
  const dirRef = useRef<HTMLInputElement>(null);
  const filesRef = useRef<HTMLDivElement>(null);
  const current = patchBuildErrors(desc, dir, count);
  const validate = () => {
    setAttempted(true);
    const first = (["desc", "dir", "files"] as PatchBuildField[]).find(field => current[field]);
    if (!first) return true;
    ({ desc: descRef, dir: dirRef, files: filesRef })[first].current?.focus();
    return false;
  };
  return { errors: attempted ? current : {}, validate, descRef, dirRef, filesRef };
}
