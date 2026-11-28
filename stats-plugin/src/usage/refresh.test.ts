import type { Context } from "@opencode/plugin/tui/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FRESHNESS_WINDOW_MS,
  POLL_INTERVAL_MS,
  createRefreshCoordinator,
  type RefreshCoordinator,
} from "./refresh";
import type { UsageSidebarState } from "./types";

const SESSION_ID = "session-1";

type RequestOptions = { readonly signal?: AbortSignal };

type LimitsMock = (input: unknown, options?: RequestOptions) => Promise<unknown>;
type SessionGetMock = (input: { sessionID: string }, options?: RequestOptions) => Promise<unknown>;
type MessageListMock = (input: unknown, options?: RequestOptions) => Promise<unknown>;
type MessageGetMock = (
  input: { sessionID: string; messageID: string },
  options?: RequestOptions,
) => Promise<unknown>;

interface HarnessOptions {
  readonly limits?: LimitsMock;
  readonly sessionGet?: SessionGetMock;
  readonly messageList?: MessageListMock;
  readonly messageGet?: MessageGetMock;
  readonly location?: { readonly directory: string };
  readonly memory?: Map<string, object>;
}

function promptTokens(input: number, read: number, write: number) {
  return {
    input,
    output: 0,
    reasoning: 0,
    cache: { read, write },
  };
}

function goResponse(percent = 10): unknown {
  return {
    location: { directory: "/workspace" },
    data: {
      workspace: { id: "workspace-1", usageURL: "https://example.test/usage" },
      go: {
        rolling: { percent, limited: false, resetsAt: 111 },
        weekly: { percent: 20, limited: false, resetsAt: 222 },
        monthly: { percent: 30, limited: false, resetsAt: 333 },
      },
      budgets: [],
    },
  };
}

function defaultLimits(): Promise<unknown> {
  return Promise.resolve(goResponse());
}

function defaultSessionGet(): Promise<unknown> {
  return Promise.resolve({ tokens: promptTokens(100, 300, 100) });
}

function defaultMessageList(): Promise<unknown> {
  return Promise.resolve({
    data: [{ type: "assistant", id: "assistant-1", tokens: promptTokens(200, 700, 100) }],
    cursor: {},
  });
}

function defaultMessageGet(): Promise<unknown> {
  return Promise.resolve({ type: "assistant", tokens: promptTokens(50, 25, 25) });
}

function createHarness(options: HarnessOptions = {}) {
  const handlers = new Map<string, Set<(event: unknown) => void>>();
  const memoryValues = options.memory ?? new Map<string, object>();
  const location = options.location ?? { directory: "/workspace" };

  const limits = vi.fn<LimitsMock>(options.limits ?? defaultLimits);
  const sessionGet = vi.fn<SessionGetMock>(options.sessionGet ?? defaultSessionGet);
  const messageList = vi.fn<MessageListMock>(options.messageList ?? defaultMessageList);
  const messageGet = vi.fn<MessageGetMock>(options.messageGet ?? defaultMessageGet);

  const context = {
    location,
    data: {
      location: { default: () => location },
      on: (type: string, handler: (event: unknown) => void) => {
        const registered = handlers.get(type) ?? new Set<(event: unknown) => void>();
        registered.add(handler);
        handlers.set(type, registered);

        return () => {
          registered.delete(handler);
        };
      },
    },
    client: {
      experimental: { usage: { limits } },
      session: {
        get: sessionGet,
        message: { get: messageGet },
      },
      message: { list: messageList },
    },
    storage: {
      memory: <Value extends object>(key: string, memoryOptions: { readonly initial: Value }) => {
        let stored = memoryValues.get(key) as Value | undefined;

        if (stored === undefined) {
          stored = memoryOptions.initial;
          memoryValues.set(key, stored);
        }

        const update = (mutation: (draft: Value) => void) => {
          mutation(stored as Value);
        };

        return [stored, update] as const;
      },
    },
  } as unknown as Context;

  function emit(type: string, event: unknown): void {
    for (const handler of handlers.get(type) ?? []) {
      handler(event);
    }
  }

  return { context, limits, sessionGet, messageList, messageGet, emit };
}

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

function readyFetchedAt(state: UsageSidebarState): number {
  if (state.go.status !== "ready") {
    throw new Error(`Expected ready Go usage, received ${state.go.status}`);
  }

  return state.go.fetchedAt;
}

describe("createRefreshCoordinator", () => {
  const coordinators: RefreshCoordinator[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    for (const coordinator of coordinators.splice(0)) {
      coordinator.stop();
    }
    vi.useRealTimers();
  });

  function create(context: Context, sessionID = SESSION_ID): RefreshCoordinator {
    const coordinator = createRefreshCoordinator(context, sessionID);
    coordinators.push(coordinator);
    return coordinator;
  }

  it("refreshes every 180 seconds while started and stops polling after stop", async () => {
    const harness = createHarness();
    const coordinator = create(harness.context);

    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(harness.limits).not.toHaveBeenCalled();

    coordinator.start();
    await settle();

    expect(harness.limits).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(harness.limits).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(harness.limits).toHaveBeenCalledTimes(3);

    coordinator.stop();

    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2);
    expect(harness.limits).toHaveBeenCalledTimes(3);
  });

  it("reuses a provider snapshot younger than 15 seconds when remounting", async () => {
    const harness = createHarness();

    const first = create(harness.context);
    first.start();
    await settle();
    first.stop();

    expect(harness.limits).toHaveBeenCalledTimes(1);

    const second = create(harness.context);
    expect(second.getState().go.status).toBe("ready");

    second.start();
    await settle();

    expect(harness.limits).toHaveBeenCalledTimes(1);
    expect(harness.sessionGet).toHaveBeenCalledTimes(2);
    expect(second.getState().go.status).toBe("ready");
    expect(second.getState().zen.status).toBe("unavailable");

    second.stop();
    await vi.advanceTimersByTimeAsync(FRESHNESS_WINDOW_MS);

    const third = create(harness.context);
    expect(third.getState().go.status).toBe("stale");

    third.start();
    await settle();

    expect(harness.limits).toHaveBeenCalledTimes(2);
    expect(third.getState().go.status).toBe("ready");
  });

  it("refreshes on demand even when the snapshot is still fresh", async () => {
    const harness = createHarness();
    const coordinator = create(harness.context);

    coordinator.start();
    await settle();

    expect(harness.limits).toHaveBeenCalledTimes(1);
    expect(coordinator.getState().go.status).toBe("ready");

    await coordinator.refreshNow();

    expect(harness.limits).toHaveBeenCalledTimes(2);
  });

  it("coalesces duplicate in-flight refresh requests", async () => {
    let release: (value: unknown) => void = () => undefined;
    const pending = new Promise<unknown>((resolve) => {
      release = resolve;
    });
    const harness = createHarness({ limits: () => pending });
    const coordinator = create(harness.context);

    coordinator.start();

    const first = coordinator.refreshNow();
    const second = coordinator.refreshNow();

    expect(first).toBe(second);
    expect(harness.limits).toHaveBeenCalledTimes(1);

    release(goResponse());
    await first;

    expect(coordinator.getState().go.status).toBe("ready");
  });

  it("aborts in-flight requests and detaches listeners on stop", async () => {
    let requestSignal: AbortSignal | undefined;
    const harness = createHarness({
      limits: (_input, options) => {
        requestSignal = options?.signal;

        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        });
      },
    });
    const coordinator = create(harness.context);
    const listener = vi.fn();

    coordinator.subscribe(listener);
    coordinator.start();

    expect(requestSignal?.aborted).toBe(false);

    coordinator.stop();

    expect(requestSignal?.aborted).toBe(true);

    await settle();
    harness.emit("session.usage.updated", {
      data: { sessionID: SESSION_ID, tokens: promptTokens(100, 900, 0), cost: 0 },
    });

    expect(listener).not.toHaveBeenCalled();
    expect(coordinator.getState().go.status).toBe("loading");
  });

  it("retains the last successful snapshot as stale after a refresh error", async () => {
    let attempt = 0;
    const harness = createHarness({
      limits: async () => {
        attempt += 1;

        if (attempt === 1) {
          return goResponse(12);
        }

        throw new Error("network down");
      },
    });
    const coordinator = create(harness.context);

    coordinator.start();
    await settle();

    const fetchedAt = readyFetchedAt(coordinator.getState());
    const readyState = coordinator.getState();

    await coordinator.refreshNow();

    const staleState = coordinator.getState();

    expect(staleState.go.status).toBe("stale");

    if (staleState.go.status !== "stale") {
      throw new Error("Expected stale Go usage");
    }

    expect(staleState.go.data).toEqual(readyState.go.status === "ready" ? readyState.go.data : null);
    expect(staleState.go.fetchedAt).toBe(fetchedAt);
    expect(staleState.go.reason).toContain("Go usage");
    expect(staleState.zen.status).toBe("unavailable");
  });

  it("restores an expired snapshot as stale and keeps it after a failed refresh", async () => {
    let attempt = 0;
    const harness = createHarness({
      limits: async () => {
        attempt += 1;

        if (attempt === 1) {
          return goResponse(12);
        }

        throw new Error("network down");
      },
    });

    const first = create(harness.context);
    first.start();
    await settle();

    const readyState = first.getState().go;

    if (readyState.status !== "ready") {
      throw new Error(`Expected ready Go usage, received ${readyState.status}`);
    }

    const originalData = readyState.data;
    const fetchedAt = readyState.fetchedAt;
    first.stop();

    await vi.advanceTimersByTimeAsync(FRESHNESS_WINDOW_MS + 1);

    const second = create(harness.context);
    const restored = second.getState().go;

    expect(restored.status).toBe("stale");

    if (restored.status !== "stale") {
      throw new Error("Expected a stale restored snapshot");
    }

    expect(restored.data).toEqual(originalData);
    expect(restored.fetchedAt).toBe(fetchedAt);

    second.start();
    await settle();

    const failed = second.getState().go;

    expect(failed.status).toBe("stale");

    if (failed.status !== "stale") {
      throw new Error("Expected stale Go usage after the failed refresh");
    }

    expect(failed.data).toEqual(originalData);
    expect(failed.fetchedAt).toBe(fetchedAt);
    expect(failed.reason).toContain("Go usage");
    expect(harness.limits).toHaveBeenCalledTimes(2);
  });

  it("clears the cached snapshot when a provider reports unavailable", async () => {
    let unavailable = false;
    const harness = createHarness({
      limits: async () =>
        unavailable
          ? { location: { directory: "/workspace" }, data: null }
          : goResponse(12),
    });
    const first = create(harness.context);

    first.start();
    await settle();

    expect(first.getState().go.status).toBe("ready");

    unavailable = true;
    await first.refreshNow();

    expect(first.getState().go.status).toBe("unavailable");
    first.stop();

    const second = create(harness.context);

    expect(second.getState().go.status).toBe("loading");

    second.start();
    await settle();

    expect(harness.limits).toHaveBeenCalledTimes(3);
    expect(second.getState().go.status).toBe("unavailable");
  });

  it("does not reuse provider memory across different location directories", async () => {
    const memory = new Map<string, object>();
    const workspaceHarness = createHarness({
      memory,
      location: { directory: "/workspace" },
    });
    const workspaceCoordinator = create(workspaceHarness.context);

    workspaceCoordinator.start();
    await settle();
    workspaceCoordinator.stop();

    expect(workspaceHarness.limits).toHaveBeenCalledTimes(1);

    const secondaryHarness = createHarness({
      memory,
      location: { directory: "/secondary" },
    });
    const secondaryCoordinator = create(secondaryHarness.context);

    expect(secondaryCoordinator.getState().go.status).toBe("loading");

    secondaryCoordinator.start();
    await settle();

    expect(secondaryHarness.limits).toHaveBeenCalledTimes(1);
    expect(secondaryHarness.limits).toHaveBeenCalledWith(
      { location: { directory: "/secondary" } },
      { signal: expect.any(AbortSignal) },
    );

    const workspaceRemountHarness = createHarness({
      memory,
      location: { directory: "/workspace" },
    });
    const workspaceRemount = create(workspaceRemountHarness.context);

    expect(workspaceRemount.getState().go.status).toBe("ready");
  });

  it("reports an error when a refresh fails before any usable snapshot exists", async () => {
    const harness = createHarness({
      limits: async () => {
        throw new Error("network down");
      },
    });
    const coordinator = create(harness.context);

    coordinator.start();
    await settle();

    expect(coordinator.getState().go).toEqual({
      status: "error",
      message: "Unable to load Go usage.",
    });
  });

  it("initializes both cache rates on mount and ignores other sessions' events", async () => {
    const harness = createHarness({
      sessionGet: () => Promise.resolve({ tokens: promptTokens(100, 300, 100) }),
      messageList: () =>
        Promise.resolve({
          data: [
            { type: "assistant", id: "without-tokens" },
            { type: "assistant", id: "with-tokens", tokens: promptTokens(200, 700, 100) },
          ],
          cursor: {},
        }),
    });
    const coordinator = create(harness.context);

    coordinator.start();
    await settle();

    expect(harness.sessionGet).toHaveBeenCalledWith(
      { sessionID: SESSION_ID },
      { signal: expect.any(AbortSignal) },
    );
    expect(harness.messageList).toHaveBeenCalledWith(
      { sessionID: SESSION_ID, type: "assistant", order: "desc", limit: 200 },
      { signal: expect.any(AbortSignal) },
    );
    expect(coordinator.getState().cache).toEqual({
      latestReply: 70,
      session: 60,
    });

    harness.emit("session.usage.updated", {
      data: { sessionID: "other-session", tokens: promptTokens(100, 900, 0), cost: 0 },
    });
    harness.emit("session.step.ended", {
      data: { sessionID: "other-session", assistantMessageID: "other-message" },
    });

    expect(coordinator.getState().cache).toEqual({
      latestReply: 70,
      session: 60,
    });
    expect(harness.messageGet).not.toHaveBeenCalled();

    harness.emit("session.usage.updated", {
      data: { sessionID: SESSION_ID, tokens: promptTokens(100, 900, 0), cost: 0 },
    });

    expect(coordinator.getState().cache.session).toBe(90);

    harness.emit("session.step.ended", {
      data: { sessionID: SESSION_ID, assistantMessageID: "assistant-2" },
    });
    await settle();

    expect(harness.messageGet).toHaveBeenCalledWith(
      { sessionID: SESSION_ID, messageID: "assistant-2" },
      { signal: expect.any(AbortSignal) },
    );
    expect(coordinator.getState().cache.latestReply).toBe(25);
  });

  it("clears the session cache rate when a matching usage event has no valid tokens", async () => {
    const harness = createHarness();
    const coordinator = create(harness.context);

    coordinator.start();
    await settle();

    expect(coordinator.getState().cache.session).toBe(60);

    harness.emit("session.usage.updated", {
      data: { sessionID: SESSION_ID, tokens: promptTokens(100, 900, 0), cost: 0 },
    });

    expect(coordinator.getState().cache.session).toBe(90);

    harness.emit("session.usage.updated", {
      data: { sessionID: SESSION_ID, tokens: undefined, cost: 0 },
    });

    expect(coordinator.getState().cache.session).toBeNull();

    harness.emit("session.usage.updated", {
      data: { sessionID: SESSION_ID, tokens: promptTokens(100, 900, 0), cost: 0 },
    });

    expect(coordinator.getState().cache.session).toBe(90);

    harness.emit("session.usage.updated", {
      data: {
        sessionID: SESSION_ID,
        tokens: {
          input: 100,
          output: 0,
          reasoning: 0,
          cache: { read: Number.NaN, write: 0 },
        },
        cost: 0,
      },
    });

    expect(coordinator.getState().cache.session).toBeNull();
  });

  it("clears the latest-reply rate on step end and publishes a valid lookup", async () => {
    let resolveLookup: (value: unknown) => void = () => undefined;
    const harness = createHarness({
      messageGet: () =>
        new Promise((resolve) => {
          resolveLookup = resolve;
        }),
    });
    const coordinator = create(harness.context);

    coordinator.start();
    await settle();

    expect(coordinator.getState().cache.latestReply).toBe(70);

    harness.emit("session.step.ended", {
      data: { sessionID: SESSION_ID, assistantMessageID: "assistant-2" },
    });

    expect(coordinator.getState().cache.latestReply).toBeNull();

    resolveLookup({ type: "assistant", tokens: promptTokens(50, 25, 25) });
    await settle();

    expect(coordinator.getState().cache.latestReply).toBe(25);
  });

  it("leaves the latest-reply rate missing when a lookup has no tokens or fails", async () => {
    const lookups: Array<{
      resolve: (value: unknown) => void;
      reject: (reason: unknown) => void;
    }> = [];
    const harness = createHarness({
      messageGet: () =>
        new Promise((resolve, reject) => {
          lookups.push({ resolve, reject });
        }),
    });
    const coordinator = create(harness.context);

    coordinator.start();
    await settle();

    expect(coordinator.getState().cache.latestReply).toBe(70);

    harness.emit("session.step.ended", {
      data: { sessionID: SESSION_ID, assistantMessageID: "assistant-without-tokens" },
    });

    expect(coordinator.getState().cache.latestReply).toBeNull();

    lookups[0]?.resolve({ type: "assistant" });
    await settle();

    expect(coordinator.getState().cache.latestReply).toBeNull();

    harness.emit("session.step.ended", {
      data: { sessionID: SESSION_ID, assistantMessageID: "assistant-lookup-failure" },
    });

    expect(coordinator.getState().cache.latestReply).toBeNull();

    lookups[1]?.reject(new Error("lookup failed"));
    await settle();

    expect(coordinator.getState().cache.latestReply).toBeNull();
  });

  it("ignores a late message lookup from an earlier step", async () => {
    const pending: Array<{
      readonly messageID: string;
      readonly resolve: (value: unknown) => void;
    }> = [];
    const harness = createHarness({
      messageGet: (input) =>
        new Promise((resolve) => {
          pending.push({ messageID: input.messageID, resolve });
        }),
    });
    const coordinator = create(harness.context);

    coordinator.start();
    await settle();

    harness.emit("session.step.ended", {
      data: { sessionID: SESSION_ID, assistantMessageID: "older-reply" },
    });
    harness.emit("session.step.ended", {
      data: { sessionID: SESSION_ID, assistantMessageID: "newer-reply" },
    });

    expect(pending.map((lookup) => lookup.messageID)).toEqual([
      "older-reply",
      "newer-reply",
    ]);

    pending[1]?.resolve({ type: "assistant", tokens: promptTokens(50, 25, 25) });
    await settle();

    expect(coordinator.getState().cache.latestReply).toBe(25);

    pending[0]?.resolve({ type: "assistant", tokens: promptTokens(100, 900, 0) });
    await settle();

    expect(coordinator.getState().cache.latestReply).toBe(25);
  });

  it("shows a missing cache rate when the prompt token denominator is zero", async () => {
    const harness = createHarness({
      sessionGet: () => Promise.resolve({ tokens: promptTokens(0, 0, 0) }),
      messageList: () =>
        Promise.resolve({
          data: [{ type: "assistant", id: "assistant-1", tokens: promptTokens(0, 0, 0) }],
          cursor: {},
        }),
    });
    const coordinator = create(harness.context);

    coordinator.start();
    await settle();

    expect(coordinator.getState().cache).toEqual({
      latestReply: null,
      session: null,
    });
  });

  it("notifies subscribers and stops after they unsubscribe", async () => {
    const harness = createHarness();
    const coordinator = create(harness.context);
    const listener = vi.fn();

    const unsubscribe = coordinator.subscribe(listener);
    coordinator.start();
    await settle();

    expect(listener).toHaveBeenCalled();
    expect(listener).toHaveBeenLastCalledWith(coordinator.getState());

    const calls = listener.mock.calls.length;
    unsubscribe();
    await coordinator.refreshNow();

    expect(listener).toHaveBeenCalledTimes(calls);
  });
});
