export type PatchBuildField = "desc" | "dir" | "files";
export type PatchBuildErrors = Partial<Record<PatchBuildField, string>>;

/** 格式校验不触碰磁盘；真正的可写性仍交给后端。 */
export const patchPathIsAbsolute = (value: string) => /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("/");

export function patchBuildErrors(desc: string, dir: string, count: number): PatchBuildErrors {
  const errors: PatchBuildErrors = {};
  if (!desc.trim()) errors.desc = "填写改动描述，它将用于补丁包命名";
  if (!dir.trim()) errors.dir = "请选择补丁输出目录并保存";
  if (count === 0) errors.files = "请在文件清单中至少勾选一个可出包文件";
  return errors;
}
