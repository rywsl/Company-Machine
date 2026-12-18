import { getActivePlatformSettings } from "./platform-settings";
import { renderPrompt } from "./prompt-library";

// Resolve when returning the receipt, never at module load time.
export function operatorFeedback(key: string, values: Record<string, string | number> = {}) {
  return renderPrompt("operator." + key, getActivePlatformSettings().promptLocale, values);
}
