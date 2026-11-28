/** @jsxImportSource @opentui/solid */
import type { Context } from "@opencode/plugin/tui/context";
import { For, Show, createSignal, onCleanup, onMount } from "solid-js";

import { createRefreshCoordinator } from "../usage/refresh";
import type {
  ConsoleBudget,
  GoUsage,
  GoWindow,
  GoWindowKind,
  UsageResult,
  UsageSidebarState,
  ZenUsageReport,
} from "../usage/types";

const MISSING_VALUE = "—";

const WINDOW_LABELS: Readonly<Record<GoWindowKind, string>> = {
  rolling: " 5h Window:",
  weekly: " Weekly:",
  monthly: " Monthly:",
};

function formatPercent(value: number | null): string {
  return value === null ? MISSING_VALUE : `${value.toFixed(1)}%`;
}

function formatTimestamp(epochMs: number): string {
  const date = new Date(epochMs);

  if (Number.isNaN(date.getTime())) {
    return MISSING_VALUE;
  }

  return `${date.toISOString().slice(0, 16).replace("T", " ")}Z`;
}

function formatReset(resetsAt: number | null): string {
  return resetsAt === null ? "" : ` · resets ${formatTimestamp(resetsAt)}`;
}

function describeWindow(window: GoWindow): readonly string[] {
  const limited = window.limited ? " (limit reached)" : "";

  return [
    WINDOW_LABELS[window.kind],
    `Used: ${window.usedPercent.toFixed(1)}%${limited}`,
    `Reset: ${window.resetsAt === null ? MISSING_VALUE : formatTimestamp(window.resetsAt)}`,
  ];
}

function describeBudget(budget: ConsoleBudget): string {
  const scope = [budget.scope, budget.coverage].filter((value) => value !== null).join(", ");
  const scopeLabel = scope.length > 0 ? ` (${scope})` : "";

  return `Console budget ${budget.id}: $${budget.spentUSD.toFixed(2)} / $${budget.limitUSD.toFixed(2)}${scopeLabel}${formatReset(budget.resetsAt)}`;
}

function describeGoData(usage: GoUsage): readonly string[] {
  const lines: string[] = [];

  if (usage.windows.length === 0 && usage.consoleBudgets.length > 0) {
    lines.push("Go: not available");
  }

  for (const window of usage.windows) {
    lines.push(...describeWindow(window));
  }

  for (const budget of usage.consoleBudgets) {
    lines.push(describeBudget(budget));
  }

  return lines.length > 0 ? lines : ["No usage reported"];
}

export function describeGo(result: UsageResult<GoUsage>): readonly string[] {
  switch (result.status) {
    case "loading":
      return ["Go: loading"];
    case "ready":
      return ["Go", ...describeGoData(result.data)];
    case "stale":
      return [
        "Go (stale)",
        ...describeGoData(result.data),
        `Last updated ${formatTimestamp(result.fetchedAt)}`,
      ];
    case "unavailable":
      return ["Go: not available"];
    case "error":
      return [`Go: ${result.message}`];
  }
}

function describeZen(result: UsageResult<ZenUsageReport>): string {
  switch (result.status) {
    case "loading":
      return "Zen: loading";
    case "ready": {
      const spend =
        result.data.totalSpendUSD === null
          ? "spend not reported"
          : `spend $${result.data.totalSpendUSD.toFixed(2)}`;
      const reportedAt = result.data.reportTimestamp ?? formatTimestamp(result.fetchedAt);

      return `Zen ${result.data.range} report: ${spend} · ${reportedAt}`;
    }
    case "stale": {
      const spend =
        result.data.totalSpendUSD === null
          ? "spend not reported"
          : `spend $${result.data.totalSpendUSD.toFixed(2)}`;

      return `Zen ${result.data.range} report: ${spend} (stale) · last updated ${formatTimestamp(result.fetchedAt)}`;
    }
    case "unavailable":
      return "Zen: not available";
    case "error":
      return `Zen: ${result.message}`;
  }
}

function UsageSidebarSession(props: { readonly context: Context; readonly sessionID: string }) {
  const coordinator = createRefreshCoordinator(props.context, props.sessionID);
  const [state, setState] = createSignal<UsageSidebarState>(coordinator.getState());
  const [refreshing, setRefreshing] = createSignal(false);

  const unsubscribe = coordinator.subscribe(setState);

  async function refresh(): Promise<void> {
    setRefreshing(true);

    try {
      await coordinator.refreshNow();
    } finally {
      setRefreshing(false);
    }
  }

  onMount(() => {
    coordinator.start();
  });

  onCleanup(() => {
    unsubscribe();
    coordinator.stop();
  });

  return (
    <box flexDirection="column">
      <text>Usage</text>
      <For each={describeGo(state().go)}>{(line) => <text wrapMode="word">{line}</text>}</For>
      <text wrapMode="word">{describeZen(state().zen)}</text>
      <text wrapMode="word">Cache hit latest reply: {formatPercent(state().cache.latestReply)}</text>
      <text wrapMode="word">Cache hit session: {formatPercent(state().cache.session)}</text>
      <text onMouseDown={() => void refresh()}>{refreshing() ? "refreshing…" : "[refresh]"}</text>
    </box>
  );
}

export function UsageSidebar(props: { readonly context: Context; readonly sessionID: string }) {
  return (
    <Show keyed when={props.sessionID} fallback={<box flexDirection="column" />}>
      {(sessionID: string) => (
        <UsageSidebarSession context={props.context} sessionID={sessionID} />
      )}
    </Show>
  );
}
