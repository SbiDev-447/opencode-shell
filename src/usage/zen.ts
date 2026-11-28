import type { Context } from "@opencode/plugin/tui/context";

import type { UsageResult, ZenRange, ZenUsageReport } from "./types";

const UNAVAILABLE_REASON =
  "Zen usage is unavailable through the documented TUI authentication.";

/**
 * The official Zen usage export requires a Console `oc_sk_...` API key with
 * Usage Read. The documented TUI context exposes no secret-free way to supply
 * that key, so this adapter returns an unavailable state and never makes a
 * network request or reads credentials.
 */
export async function fetchZenUsage(
  _context: Context,
  _range: ZenRange,
): Promise<UsageResult<ZenUsageReport>> {
  return { status: "unavailable", reason: UNAVAILABLE_REASON };
}
