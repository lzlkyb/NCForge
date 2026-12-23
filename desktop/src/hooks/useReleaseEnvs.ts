import { useQuery } from "@tanstack/react-query";
import { releaseEnvs, type ReleaseEnvs } from "../lib/release";

export const RELEASE_ENVS_KEY = ["release-envs"] as const;

/** 发版环境。设置页保存后写回这个缓存，补丁页据此决定显不显示发版入口。 */
export function useReleaseEnvs() {
  return useQuery<ReleaseEnvs>({ queryKey: RELEASE_ENVS_KEY, queryFn: releaseEnvs, staleTime: 60_000, retry: false });
}
