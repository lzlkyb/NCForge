import { invoke } from "./tauri";

export interface MdpPlan {
  provider: string;
  database: string;
  schema: string;
  user: string;
  industry: string | null;
  versionType: number;
  steps: { sql: string; bindings: string[] }[];
  versions: string[];
}

export interface MdpPreview {
  ticket: string;
  component: string;
  version: number;
  targetId: string;
  targetName: string;
  studio: string;
  plan: MdpPlan;
}

export interface MdpReadback {
  database: string;
  schema: string;
  user: string;
  versions: string[];
  verified: boolean;
}

export interface MdpReceipt {
  status: string;
  applied: number;
  total: number;
  readback: MdpReadback | null;
  message: string | null;
}

interface MdpCurrent {
  preview: MdpPreview;
  receipt: MdpReceipt | null;
}

export const bmfMdp = {
  current: (path: string) => invoke<MdpCurrent | null>("bmf_mdp_current", { path }),
  probe: (studio: string) => invoke<{ provider: string }>("bmf_mdp_probe", { studio }),
  prepare: (path: string, studio: string, id: string) => invoke<MdpPreview>("bmf_mdp_prepare", { path, studio, id }),
  publish: (ticket: string, confirmation: string) => invoke<MdpReceipt>("bmf_mdp_publish", { ticket, confirmation }),
  readback: (ticket: string) => invoke<MdpReadback>("bmf_mdp_readback", { ticket }),
  discard: (ticket: string) => invoke<void>("bmf_mdp_discard", { ticket }),
};
