/** Browser-safe contract shared by the scoped status socket and authorization card. */
export type WebVerificationProgress = {
  code: "no_verification_page" | "account_marker_missing" | "verifying";
  verificationOriginPath?: string;
};

export type BrowserAuthorizationStatus = {
  stage: "disabled" | "preparing" | "waiting" | "wrong_account" | "verifying" | "applied" | "cancelled" | "expired" | "failed";
  mode: "web" | "pkce" | "device";
  origin: string;
  userCode?: string;
  actions?: Array<{ id: string; label: string; checked?: boolean | "mixed" }>;
  revision?: string;
  canFocus?: boolean;
  nativeDesktop?: boolean;
  humanVerification?: boolean;
  canOpenVerification?: boolean;
  canConfirmLogin?: boolean;
  needsLoginPage?: boolean;
  verification?: WebVerificationProgress;
  nativeFocused?: boolean;
  popup?: boolean;
  dialog?: "alert" | "confirm" | "prompt" | "beforeunload";
};
