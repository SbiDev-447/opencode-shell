import type { Context } from "@opencode/plugin/tui/context";

import { cacheHitPercent } from "./cache-hit";
import { fetchGoUsage, resolveLocation } from "./go";
import type {
  CacheHitMetrics,
  GoUsage,
  PromptUsage,
  UsageResult,
  UsageSidebarState,
  ZenRange,
  ZenUsageReport,
} from "./types";
import { fetchZenUsage } from "./zen";

export const POLL_INTERVAL_MS = 180_000;
export const FRESHNESS_WINDOW_MS = 15_000;

const MEMORY_KEY_PREFIX = "usage-sidebar";
const MESSAGE_SCAN_LIMIT = 200;
const ZEN_RANGE: ZenRange = "30d";
const STALE_REFRESH_PENDING_REASON = "Refreshing usage.";
const GO_REFRESH_ERROR_REASON = "Unable to refresh Go usage.";
const ZEN_REFRESH_ERROR_REASON = "Unable to refresh Zen usage.";

interface ProviderSnapshot<T> {
  data: T;
  fetchedAt: number;
}

interface UsageMemory {
  go: ProviderSnapshot<GoUsage> | null;
  zen: ProviderSnapshot<ZenUsageReport> | null;
}

export interface RefreshCoordinator {
  start(): void;
  stop(): void;
  refreshNow(): Promise<void>;
  getState(): UsageSidebarState;
  subscribe(listener: (state: UsageSidebarState) => void): () => void;
}

function isFresh(snapshot: ProviderSnapshot<unknown>, now: number): boolean {
  return (
    Number.isFinite(snapshot.fetchedAt) &&
    now - snapshot.fetchedAt < FRESHNESS_WINDOW_MS
  );
}

function toPromptUsage(tokens: PromptUsage | null | undefined): PromptUsage | undefined {
  if (tokens === null || tokens === undefined) {
    return undefined;
  }

  const numbers = [
    tokens.input,
    tokens.output,
    tokens.reasoning,
    tokens.cache?.read,
    tokens.cache?.write,
  ];

  if (!numbers.every((value) => typeof value === "number" && Number.isFinite(value))) {
    return undefined;
  }

  return tokens;
}

function cacheRate(tokens: PromptUsage | null | undefined): number | null {
  return cacheHitPercent(toPromptUsage(tokens));
}

function withStaleFallback<T>(
  previous: UsageResult<T>,
  next: UsageResult<T>,
  reason: string,
): UsageResult<T> {
  if (next.status !== "error") {
    return next;
  }

  if (previous.status === "ready" || previous.status === "stale") {
    return {
      status: "stale",
      data: previous.data,
      fetchedAt: previous.fetchedAt,
      reason,
    };
  }

  return next;
}

function initialProviderResult<T>(
  snapshot: ProviderSnapshot<T> | null,
  now: number,
): UsageResult<T> {
  if (snapshot === null) {
    return { status: "loading" };
  }

  if (isFresh(snapshot, now)) {
    return { status: "ready", data: snapshot.data, fetchedAt: snapshot.fetchedAt };
  }

  // An expired snapshot is still the last known value: show it as stale while
  // the coordinator starts a refresh instead of discarding it for "loading".
  return {
    status: "stale",
    data: snapshot.data,
    fetchedAt: snapshot.fetchedAt,
    reason: STALE_REFRESH_PENDING_REASON,
  };
}

export function createRefreshCoordinator(
  context: Context,
  sessionID: string,
): RefreshCoordinator {
  const location = resolveLocation(context);
  const [memory, updateMemory] = context.storage.memory<UsageMemory>(
    `${MEMORY_KEY_PREFIX}:${location.directory}`,
    {
      initial: { go: null, zen: null },
    },
  );

  let state: UsageSidebarState = {
    go: initialProviderResult(memory.go, Date.now()),
    zen: initialProviderResult(memory.zen, Date.now()),
    cache: { latestReply: null, session: null },
  };

  const listeners = new Set<(state: UsageSidebarState) => void>();
  const subscriptionClosers: Array<() => void> = [];

  let started = false;
  let interval: ReturnType<typeof setInterval> | null = null;
  let lifecycle: AbortController | null = null;
  let inFlight: Promise<void> | null = null;
  let cacheInitialization: Promise<void> | null = null;
  let sessionMetricsFromEvent = false;
  let latestReplyFromEvent = false;
  let latestReplyGeneration = 0;

  function publish(next: UsageSidebarState): void {
    state = next;
    for (const listener of listeners) {
      listener(state);
    }
  }

  function setCache(partial: Partial<CacheHitMetrics>): void {
    publish({ ...state, cache: { ...state.cache, ...partial } });
  }

  function hasFreshSnapshot<T>(snapshot: ProviderSnapshot<T> | null): boolean {
    return snapshot !== null && isFresh(snapshot, Date.now());
  }

  function persistProviderResults(
    go: UsageResult<GoUsage>,
    zen: UsageResult<ZenUsageReport>,
  ): void {
    updateMemory((draft) => {
      if (go.status === "ready") {
        draft.go = { data: go.data, fetchedAt: go.fetchedAt };
      } else if (go.status === "unavailable") {
        draft.go = null;
      }
      if (zen.status === "ready") {
        draft.zen = { data: zen.data, fetchedAt: zen.fetchedAt };
      } else if (zen.status === "unavailable") {
        draft.zen = null;
      }
    });
  }

  async function loadLatestReply(messageID: string, generation: number): Promise<void> {
    const controller = lifecycle;

    if (controller === null) {
      return;
    }

    const signal = controller.signal;

    try {
      const message = await context.client.session.message.get(
        { sessionID, messageID },
        { signal },
      );

      if (generation !== latestReplyGeneration || signal.aborted || !started) {
        return;
      }

      const usage = message.type === "assistant" ? toPromptUsage(message.tokens) : undefined;
      setCache({ latestReply: cacheHitPercent(usage) });
    } catch {
      // The step already cleared the rate; keep it missing and ignore late failures.
    }
  }

  async function initializeCache(): Promise<void> {
    const controller = lifecycle;

    if (controller === null) {
      return;
    }

    const signal = controller.signal;

    if (cacheInitialization !== null) {
      return cacheInitialization;
    }

    const run = (async () => {
      // Cache metrics are best-effort: a failed lookup leaves the metric missing
      // instead of hiding provider usage or the other metric.
      const [sessionResult, messagesResult] = await Promise.allSettled([
        context.client.session.get({ sessionID }, { signal }),
        context.client.message.list(
          { sessionID, type: "assistant", order: "desc", limit: MESSAGE_SCAN_LIMIT },
          { signal },
        ),
      ]);

      if (signal.aborted || !started) {
        return;
      }

      if (sessionResult.status === "fulfilled" && !sessionMetricsFromEvent) {
        setCache({ session: cacheRate(sessionResult.value.tokens) });
      }

      if (messagesResult.status === "fulfilled" && !latestReplyFromEvent) {
        for (const message of messagesResult.value.data) {
          if (message.type !== "assistant") {
            continue;
          }

          const usage = toPromptUsage(message.tokens);

          if (usage === undefined) {
            continue;
          }

          setCache({ latestReply: cacheHitPercent(usage) });
          break;
        }
      }
    })();

    const tracked = run.finally(() => {
      if (cacheInitialization === tracked) {
        cacheInitialization = null;
      }
    });

    cacheInitialization = tracked;

    return tracked;
  }

  function refresh(force: boolean): Promise<void> {
    if (!started || lifecycle === null) {
      return Promise.resolve();
    }

    if (inFlight !== null) {
      return inFlight;
    }

    const fetchGo = force || !hasFreshSnapshot(memory.go);
    const fetchZen = force || !hasFreshSnapshot(memory.zen);

    if (!fetchGo && !fetchZen) {
      return Promise.resolve();
    }

    const controller = lifecycle;
    const signal = controller.signal;
    const previousGo = state.go;
    const previousZen = state.zen;

    const run = (async () => {
      const [goResult, zenResult] = await Promise.allSettled([
        fetchGo
          ? fetchGoUsage(context, signal, location)
          : Promise.resolve<UsageResult<GoUsage> | null>(null),
        fetchZen
          ? fetchZenUsage(context, ZEN_RANGE)
          : Promise.resolve<UsageResult<ZenUsageReport> | null>(null),
      ]);

      if (signal.aborted || !started) {
        return;
      }

      const go: UsageResult<GoUsage> | null =
        goResult.status === "fulfilled"
          ? goResult.value
          : { status: "error", message: GO_REFRESH_ERROR_REASON };
      const zen: UsageResult<ZenUsageReport> | null =
        zenResult.status === "fulfilled"
          ? zenResult.value
          : { status: "error", message: ZEN_REFRESH_ERROR_REASON };

      const nextGo =
        go === null ? state.go : withStaleFallback(previousGo, go, GO_REFRESH_ERROR_REASON);
      const nextZen =
        zen === null
          ? state.zen
          : withStaleFallback(previousZen, zen, ZEN_REFRESH_ERROR_REASON);

      persistProviderResults(nextGo, nextZen);
      publish({ ...state, go: nextGo, zen: nextZen });
    })();

    const tracked = run.finally(() => {
      if (inFlight === tracked) {
        inFlight = null;
      }
    });

    inFlight = tracked;

    return tracked;
  }

  function start(): void {
    if (started) {
      return;
    }

    started = true;
    lifecycle = new AbortController();

    subscriptionClosers.push(
      context.data.on("session.usage.updated", (event) => {
        if (event.data.sessionID !== sessionID) {
          return;
        }

        sessionMetricsFromEvent = true;
        setCache({ session: cacheRate(event.data.tokens) });
      }),
      context.data.on("session.step.ended", (event) => {
        if (event.data.sessionID !== sessionID) {
          return;
        }

        latestReplyFromEvent = true;
        latestReplyGeneration += 1;
        const generation = latestReplyGeneration;

        setCache({ latestReply: null });
        void loadLatestReply(event.data.assistantMessageID, generation);
      }),
    );

    interval = setInterval(() => {
      void refreshNow();
    }, POLL_INTERVAL_MS);

    void initializeCache();
    void refresh(false);
  }

  function stop(): void {
    started = false;

    if (interval !== null) {
      clearInterval(interval);
      interval = null;
    }

    for (const close of subscriptionClosers.splice(0)) {
      close();
    }

    lifecycle?.abort();
    lifecycle = null;
    inFlight = null;
    cacheInitialization = null;
  }

  function refreshNow(): Promise<void> {
    return refresh(true);
  }

  function getState(): UsageSidebarState {
    return state;
  }

  function subscribe(listener: (state: UsageSidebarState) => void): () => void {
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  }

  return { start, stop, refreshNow, getState, subscribe };
}
