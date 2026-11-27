/** @jsxImportSource @opentui/solid */
import type { UsageResult, UsageSidebarState } from "../usage/types";

const MISSING_VALUE = "—";

export const initialUsageSidebarState: UsageSidebarState = {
  go: { status: "loading" },
  zen: { status: "loading" },
  cache: { latestReply: null, session: null },
};

function describeResult<T>(result: UsageResult<T>, ready: (data: T) => string): string {
  switch (result.status) {
    case "loading":
      return "loading";
    case "ready":
      return ready(result.data);
    case "unavailable":
      return "not available";
    case "error":
      return "error";
  }
}

function formatPercent(value: number | null): string {
  return value === null ? MISSING_VALUE : `${value.toFixed(1)}%`;
}

export function UsageSidebar(props: { readonly state?: UsageSidebarState }) {
  const state = () => props.state ?? initialUsageSidebarState;

  return (
    <box flexDirection="column">
      <text>Usage</text>
      <text>Go: {describeResult(state().go, (go) => `${go.windows.length} windows`)}</text>
      <text>Zen: {describeResult(state().zen, (zen) => `${zen.range} report`)}</text>
      <text>Cache latest: {formatPercent(state().cache.latestReply)}</text>
      <text>Cache session: {formatPercent(state().cache.session)}</text>
    </box>
  );
}
