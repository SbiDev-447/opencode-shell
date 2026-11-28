import type { Context } from "@opencode/plugin/tui/context";

import type {
  ConsoleBudget,
  GoUsage,
  GoWindow,
  GoWindowKind,
  UsageResult,
} from "./types";

const UNAVAILABLE_REASON = "Go usage is not available for this workspace.";
const REQUEST_ERROR_MESSAGE = "Unable to load Go usage.";

const WINDOW_KINDS: readonly GoWindowKind[] = ["rolling", "weekly", "monthly"];

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function normalizeWindow(kind: GoWindowKind, meter: unknown): GoWindow | null {
  if (meter === null || typeof meter !== "object") {
    return null;
  }

  const candidate = meter as {
    readonly percent?: unknown;
    readonly limited?: unknown;
    readonly resetsAt?: unknown;
  };

  if (!isFiniteNumber(candidate.percent)) {
    return null;
  }

  return {
    kind,
    usedPercent: candidate.percent,
    limited: candidate.limited === true,
    resetsAt: isFiniteNumber(candidate.resetsAt) ? candidate.resetsAt : null,
  };
}

function normalizeBudget(budget: unknown): ConsoleBudget | null {
  if (budget === null || typeof budget !== "object") {
    return null;
  }

  const candidate = budget as {
    readonly id?: unknown;
    readonly limit?: unknown;
    readonly spent?: unknown;
    readonly scope?: unknown;
    readonly coverage?: unknown;
    readonly resetsAt?: unknown;
  };

  if (typeof candidate.id !== "string" || candidate.id.length === 0) {
    return null;
  }

  if (!isFiniteNumber(candidate.limit) || !isFiniteNumber(candidate.spent)) {
    return null;
  }

  return {
    id: candidate.id,
    limitUSD: candidate.limit,
    spentUSD: candidate.spent,
    scope: typeof candidate.scope === "string" ? candidate.scope : null,
    coverage: typeof candidate.coverage === "string" ? candidate.coverage : null,
    resetsAt: isFiniteNumber(candidate.resetsAt) ? candidate.resetsAt : null,
  };
}

function normalizeBudgets(budgets: unknown): readonly ConsoleBudget[] {
  if (!Array.isArray(budgets)) {
    return [];
  }

  return budgets
    .map(normalizeBudget)
    .filter((budget): budget is ConsoleBudget => budget !== null);
}

export async function fetchGoUsage(
  context: Context,
  signal?: AbortSignal,
): Promise<UsageResult<GoUsage>> {
  const location = context.location ?? context.data.location.default();

  let response: Awaited<ReturnType<typeof context.client.experimental.usage.limits>>;

  try {
    response = await context.client.experimental.usage.limits({ location }, { signal });
  } catch {
    return { status: "error", message: REQUEST_ERROR_MESSAGE };
  }

  const data = response?.data;

  if (data === null || data === undefined) {
    return { status: "unavailable", reason: UNAVAILABLE_REASON };
  }

  const meters = (data.go ?? {}) as Partial<Record<GoWindowKind, unknown>>;
  const windows = WINDOW_KINDS.map((kind) => normalizeWindow(kind, meters[kind])).filter(
    (window): window is GoWindow => window !== null,
  );
  const consoleBudgets = normalizeBudgets(data.budgets);

  if (windows.length === 0 && consoleBudgets.length === 0) {
    return { status: "unavailable", reason: UNAVAILABLE_REASON };
  }

  return {
    status: "ready",
    data: { windows, consoleBudgets },
    fetchedAt: Date.now(),
  };
}
