import type { A2AGrants, A2AReview } from "../../shared/a2a";

export type A2APeer = A2AGrants & {
  peer: string;
  description: string;
  endpoint?: string;
  sendSecretRef?: string;
  tenant?: string;
  verificationId?: string;
  introduction?: {agentCard: Record<string, unknown>};
  latestReview?: Pick<A2AReview, "verdict" | "reason">;
};
