import { useState } from "react";
import { resolveReleaseEnv } from "../lib/release";
import { useReleaseEnvs } from "./useReleaseEnvs";
import { useReleaseWait } from "./useReleaseWait";

/**
 * 补丁页上发版连接器的全部状态。`envs` 为 null = 没配置发版环境，补丁页不出现任何发版入口。
 * 「最近发版」选中的环境被删掉时回落到上次提交用的环境，再不行取第一个。
 */
export function useReleaseConnector() {
  const { data } = useReleaseEnvs();
  const wait = useReleaseWait();
  const [submitZip, setSubmitZip] = useState<string | null>(null);
  const [picked, setRecentEnv] = useState("");
  const envs = data && data.envs.length > 0 ? data : null;
  const recentEnv = envs ? resolveReleaseEnv(envs, picked) : "";
  return { envs, wait, submitZip, setSubmitZip, recentEnv, setRecentEnv };
}

export type ReleaseConnector = ReturnType<typeof useReleaseConnector>;
