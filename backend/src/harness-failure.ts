const transientFailurePatterns = [
  /reconnecting\s*\.\.\.\s*\d+\s*\/\s*\d+/i,
  /stream\s+(?:disconnected|closed)\b/i,
  /(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|ECONNABORTED|socket\s+hang\s+up)/i,
  /(?:network|connection|transport).*(?:timeout|reset|closed|unavailable|failed)/i,
  /(?:bad gateway|gateway timeout|service unavailable)/i,
  /\b(?:502|503|504)\b/,
] as const;

export const FOREMAN_SESSION_RETRY_LIMIT = 5;

export function isTransientHarnessFailure(reason: string | undefined): boolean {
  if (!reason || /SESSION_TIMEOUT|session[- ]resume|harness[- ]not[- ]configured|credential|permission/i.test(reason)) return false;
  return transientFailurePatterns.some((pattern) => pattern.test(reason));
}

export function harnessRetryDelayMs(attempt: number): number {
  return Math.min(4_000, 250 * 2 ** Math.max(0, attempt - 1));
}
