import { useQuery } from "@tanstack/react-query";
import { releaseRecent, type Bill } from "../lib/release";
import { useAppHidden } from "../lib/appVisibility";

export const RELEASE_RECENT_KEY = ["release-recent"] as const;

/**
 * 「最近发版」：只在页签挂载且窗口可见时取，切回页签或手动刷新才再取；不轮询。
 * 每次查询都是一次签名请求，服务端要查库，所以不跟随窗口聚焦自动重取。
 */
export function useReleaseRecent(envId: string) {
  const hidden = useAppHidden();
  return useQuery<Bill[]>({
    queryKey: [...RELEASE_RECENT_KEY, envId],
    queryFn: () => releaseRecent(envId),
    enabled: !hidden && !!envId,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}
