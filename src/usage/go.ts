import type { Context } from "@opencode/plugin/tui/context";

import type {
  ConsoleBudget,
  ConsoleBudgetCoverage,
  ConsoleBudgetScope,
  GoUsage,
  GoWindow,
  GoWindowKind,
  UsageResult,
} from "./types";

const UNAVAILABLE_REASON = "Go usage is not available for this workspace.";
const REQUEST_ERROR_MESSAGE = "Unable to load Go usage.";

const WINDOW_KINDS: readonly GoWindowKind[] = ["rolling", "weekly", "monthly"];
const MAX_BUDGET_ID_LENGTH = 80;
const ANSI_ESCAPE_PATTERN =
  /\u001b(?:\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\[[0-?]*[ -/]*[@-~])/g;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f-\u009f]/g;

type ResolvedLocation = NonNullable<Context["location"]>;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function resolveLocation(context: Context): ResolvedLocation {
  return context.location ?? context.data.location.default();
}

function sanitizeBudgetId(value: string): string {
  const withoutAnsi = value.replace(ANSI_ESCAPE_PATTERN, "");
  const withoutControls = withoutAnsi.replace(CONTROL_CHARACTER_PATTERN, "").trim();

  return Array.from(withoutControls).slice(0, MAX_BUDGET_ID_LENGTH).join("");
}

function normalizeScope(value: unknown): ConsoleBudgetScope | null {
  return value === "each" || value === "combined" ? value : null;
}

function normalizeCoverage(value: unknown): ConsoleBudgetCoverage | null {
  return value === "all" || value === "models" ? value : null;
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

  if (typeof candidate.id !== "string") {
    return null;
  }

  const id = sanitizeBudgetId(candidate.id);

  if (id.length === 0) {
    return null;
  }

  if (!isFiniteNumber(candidate.limit) || !isFiniteNumber(candidate.spent)) {
    return null;
  }

  return {
    id,
    limitUSD: candidate.limit,
    spentUSD: candidate.spent,
    scope: normalizeScope(candidate.scope),
    coverage: normalizeCoverage(candidate.coverage),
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
  location: ResolvedLocation = resolveLocation(context),
): Promise<UsageResult<GoUsage>> {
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
