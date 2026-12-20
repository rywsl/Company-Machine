/** Only the public, supported Agent Card fields are projected into the admin console. */
export type A2ACard = {
  name: string;
  description: string;
  version: string;
  endpoint: string;
  protocolVersion: "1.0";
  protocolBinding: "JSONRPC";
  tenant?: string;
  skills: { id: string; name: string; description: string; tags: string[] }[];
};
export type A2AReview = {
  role: "operator" | "foreman";
  actor: string;
  verdict: "positive" | "caution" | "negative";
  reason: string;
  at: string;
};
export type A2AGrants = {
  foreman: boolean;
  operatorIds: string[];
  systemId?: string;
};
export type A2AConnection = A2AGrants & {
  peer: string;
  status: "pending" | "connected" | "rejected" | "revoked";
  card: A2ACard;
  createdAt: string;
  fingerprint?: string;
  sendFingerprint?: string;
  firstMessage?: string;
  inbound: boolean;
  hasSendToken: boolean;
  reviews: A2AReview[];
  lastContactAt?: string;
  sent: number;
  received: number;
};
export type A2ADirectory = {
  enabled: boolean;
  publicUrl: string;
  items: A2AConnection[];
  operators: {id: string; name: string; systemId: string}[];
  systems: {id: string; name: string}[];
};
export type A2AAction =
  | {action: "configure"; enabled: boolean; publicUrl: string}
  | ({action: "add"; card: A2ACard; sendToken?: string; receiveToken?: string} & A2AGrants)
  | ({action: "approve" | "update"; peer: string; sendToken?: string} & A2AGrants)
  | {action: "reject" | "revoke"; peer: string};
