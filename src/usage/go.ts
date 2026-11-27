import type { Context } from "@opencode/plugin/tui/context";

import type { GoUsage, GoWindow, GoWindowKind, UsageResult } from "./types";

const UNAVAILABLE_REASON = "Go usage is not available for this workspace.";
const REQUEST_ERROR_MESSAGE = "Unable to load Go usage.";

const WINDOW_KINDS: readonly GoWindowKind[] = ["rolling", "weekly", "monthly"];

function normalizeWindow(kind: GoWindowKind, meter: unknown): GoWindow | null {
  if (meter === null || typeof meter !== "object") {
    return null;
  }

  const candidate = meter as {
    readonly percent?: unknown;
    readonly limited?: unknown;
    readonly resetsAt?: unknown;
  };

  if (typeof candidate.percent !== "number" || !Number.isFinite(candidate.percent)) {
    return null;
  }

  return {
    kind,
    usedPercent: candidate.percent,
    limited: candidate.limited === true,
    resetsAt:
      typeof candidate.resetsAt === "number" && Number.isFinite(candidate.resetsAt)
        ? candidate.resetsAt
        : null,
  };
}

export async function fetchGoUsage(context: Context): Promise<UsageResult<GoUsage>> {
  const location = context.location ?? context.data.location.default();

  let response: Awaited<ReturnType<typeof context.client.experimental.usage.limits>>;

  try {
    response = await context.client.experimental.usage.limits({ location });
  } catch {
    return { status: "error", message: REQUEST_ERROR_MESSAGE };
  }

  const go = response?.data?.go;

  if (go === null || go === undefined) {
    return { status: "unavailable", reason: UNAVAILABLE_REASON };
  }

  const meters = go as Partial<Record<GoWindowKind, unknown>>;
  const windows = WINDOW_KINDS.map((kind) => normalizeWindow(kind, meters[kind])).filter(
    (window): window is GoWindow => window !== null,
  );

  if (windows.length === 0) {
    return { status: "unavailable", reason: UNAVAILABLE_REASON };
  }

  return {
    status: "ready",
    data: { windows },
    fetchedAt: Date.now(),
  };
}
