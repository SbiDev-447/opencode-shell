export type UsageResult<T> =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly data: T; readonly fetchedAt: number }
  | {
      /** Last successful snapshot, retained after a refresh failure. */
      readonly status: "stale";
      readonly data: T;
      readonly fetchedAt: number;
      readonly reason: string;
    }
  | { readonly status: "unavailable"; readonly reason: string }
  | { readonly status: "error"; readonly message: string };

/** Go limits: the rolling window is the five-hour limit. */
export type GoWindowKind = "rolling" | "weekly" | "monthly";

export interface GoWindow {
  readonly kind: GoWindowKind;
  readonly usedPercent: number;
  readonly limited: boolean;
  /** Reset time in epoch milliseconds, when the provider reports one. */
  readonly resetsAt: number | null;
}

/** Budget scope as documented by the official usage limits schema. */
export type ConsoleBudgetScope = "each" | "combined";

/** Budget coverage as documented by the official usage limits schema. */
export type ConsoleBudgetCoverage = "all" | "models";

/**
 * Official Console budget. This is a spend limit, never an account or credit
 * balance.
 */
export interface ConsoleBudget {
  readonly id: string;
  readonly limitUSD: number;
  readonly spentUSD: number;
  readonly scope: ConsoleBudgetScope | null;
  readonly coverage: ConsoleBudgetCoverage | null;
  /** Reset time in epoch milliseconds, when the provider reports one. */
  readonly resetsAt: number | null;
}

/**
 * Go usage windows plus official Console budgets. Console budgets are a
 * separate spend concept and are never an account or credit balance.
 */
export interface GoUsage {
  readonly windows: readonly GoWindow[];
  readonly consoleBudgets: readonly ConsoleBudget[];
}

/** Report range supported by the official Zen usage export. */
export type ZenRange = "7d" | "30d" | "90d";

/**
 * Zen spend report produced by the official 7d/30d/90d CSV export. That export
 * requires a Console `oc_sk_...` API key with Usage Read, which is unavailable
 * through the documented TUI authentication; adapters therefore return
 * `unavailable` instead of populating this report.
 */
export interface ZenUsageReport {
  readonly range: ZenRange;
  /** Spend reported by the export, never a credit or account balance. */
  readonly totalSpendUSD: number | null;
  /** Report timestamp in ISO 8601 form, when the report provides one. */
  readonly reportTimestamp: string | null;
}

export interface PromptUsage {
  readonly input: number;
  readonly output: number;
  readonly reasoning: number;
  readonly cache: {
    readonly read: number;
    readonly write: number;
  };
}

export interface CacheHitMetrics {
  readonly latestReply: number | null;
  readonly session: number | null;
}

export interface UsageSidebarState {
  readonly go: UsageResult<GoUsage>;
  readonly zen: UsageResult<ZenUsageReport>;
  readonly cache: CacheHitMetrics;
}
