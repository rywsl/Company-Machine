import { getActivePlatformSettings } from "../src/platform-settings";

/** Local execution is an explicit runtime, never a fallback after a container failure. */
export function isLocalRuntime(): boolean {
  return getActivePlatformSettings().runtime.provider === "local";
}
