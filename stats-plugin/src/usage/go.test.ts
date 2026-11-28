import type { Context } from "@opencode/plugin/tui/context";
import { describe, expect, it, vi } from "vitest";

import { fetchGoUsage } from "./go";
import type { GoUsage, UsageResult } from "./types";

const DEFAULT_LOCATION = { directory: "/workspace" };
const SECONDARY_LOCATION = { directory: "/secondary" };

type LimitsMock = (input: unknown) => Promise<unknown>;

function createContext(
  limits: LimitsMock,
  options: { readonly location?: { readonly directory: string } } = {},
): Context {
  return {
    location: options.location,
    data: {
      location: {
        default: () => DEFAULT_LOCATION,
      },
    },
    client: {
      experimental: {
        usage: {
          limits,
        },
      },
    },
  } as unknown as Context;
}

function limitsResponse(data: unknown): unknown {
  return { location: DEFAULT_LOCATION, data };
}

function meter(
  overrides: Partial<{ percent: unknown; limited: unknown; resetsAt: unknown }> = {},
) {
  return {
    percent: 10,
    limited: false,
    resetsAt: 1_700_000_000_000,
    ...overrides,
  };
}

function ready(result: UsageResult<GoUsage>): Extract<UsageResult<GoUsage>, { status: "ready" }> {
  if (result.status !== "ready") {
    throw new Error(`Expected a ready result, received ${result.status}`);
  }

  return result;
}

describe("fetchGoUsage", () => {
  it("maps rolling, weekly, and monthly windows from the official usage limits response", async () => {
    const limits = vi.fn<LimitsMock>(async () =>
      limitsResponse({
        workspace: { id: "workspace-1", usageURL: "https://example.test/usage" },
        go: {
          rolling: meter({ percent: 12.5, limited: false, resetsAt: 111 }),
          weekly: meter({ percent: 40, limited: true, resetsAt: 222 }),
          monthly: meter({ percent: 0, limited: false, resetsAt: 333 }),
        },
        budgets: [],
      }),
    );

    const result = await fetchGoUsage(createContext(limits));

    expect(limits).toHaveBeenCalledWith({ location: DEFAULT_LOCATION }, { signal: undefined });
    expect(ready(result).data.windows).toEqual([
      { kind: "rolling", usedPercent: 12.5, limited: false, resetsAt: 111 },
      { kind: "weekly", usedPercent: 40, limited: true, resetsAt: 222 },
      { kind: "monthly", usedPercent: 0, limited: false, resetsAt: 333 },
    ]);
  });

  it("retains official Console budgets separately without inventing a balance", async () => {
    const limits = vi.fn<LimitsMock>(async () =>
      limitsResponse({
        workspace: { id: "workspace-1", usageURL: "https://example.test/usage" },
        go: {
          rolling: meter(),
          weekly: meter(),
          monthly: meter(),
        },
        budgets: [
          {
            id: "budget-1",
            limit: 20,
            spent: 5,
            scope: "combined",
            per: "set",
            coverage: "all",
            models: [],
            vendors: [],
            picked: true,
            shared: false,
            resetsAt: 444,
          },
        ],
      }),
    );

    const result = ready(await fetchGoUsage(createContext(limits)));

    expect(result.data.consoleBudgets).toEqual([
      {
        id: "budget-1",
        limitUSD: 20,
        spentUSD: 5,
        scope: "combined",
        coverage: "all",
        resetsAt: 444,
      },
    ]);
    expect(Object.keys(result.data)).toEqual(["windows", "consoleBudgets"]);
    expect(result.data).not.toHaveProperty("balance");
    expect(result.data).not.toHaveProperty("credit");
  });

  it("skips malformed budgets and keeps the valid ones", async () => {
    const limits = vi.fn<LimitsMock>(async () =>
      limitsResponse({
        workspace: { id: "workspace-1", usageURL: "https://example.test/usage" },
        go: {
          rolling: meter(),
          weekly: meter(),
          monthly: meter(),
        },
        budgets: [
          { id: "missing-limit", spent: 5, scope: "combined", coverage: "all", resetsAt: 1 },
          { id: "bad-limit", limit: "20", spent: 5, scope: "each", coverage: "all", resetsAt: 2 },
          { id: "", limit: 20, spent: 5, scope: "each", coverage: "all", resetsAt: 3 },
          null,
          { id: "bad-spent", limit: 20, spent: Number.NaN, scope: "each", coverage: "all" },
          {
            id: "budget-kept",
            limit: 10,
            spent: 2.5,
            scope: "each",
            coverage: "models",
            resetsAt: 999,
          },
          { id: "budget-without-optional-fields", limit: 0, spent: 0 },
        ],
      }),
    );

    const result = ready(await fetchGoUsage(createContext(limits)));

    expect(result.data.consoleBudgets).toEqual([
      {
        id: "budget-kept",
        limitUSD: 10,
        spentUSD: 2.5,
        scope: "each",
        coverage: "models",
        resetsAt: 999,
      },
      {
        id: "budget-without-optional-fields",
        limitUSD: 0,
        spentUSD: 0,
        scope: null,
        coverage: null,
        resetsAt: null,
      },
    ]);
  });

  it("sanitizes budget identifiers and accepts only documented scope and coverage values", async () => {
    const longId = "x".repeat(100);
    const limits = vi.fn<LimitsMock>(async () =>
      limitsResponse({
        workspace: { id: "workspace-1", usageURL: "https://example.test/usage" },
        go: {
          rolling: meter(),
          weekly: meter(),
          monthly: meter(),
        },
        budgets: [
          {
            id: "\u001b[31m team \u001b[0m\n",
            limit: 10,
            spent: 1,
            scope: "each",
            coverage: "all",
          },
          {
            id: `  ${longId}  `,
            limit: 20,
            spent: 2,
            scope: "workspace",
            coverage: "monthly",
          },
          {
            id: "\u0000\u0007",
            limit: 30,
            spent: 3,
            scope: "each",
            coverage: "all",
          },
        ],
      }),
    );

    const result = ready(await fetchGoUsage(createContext(limits)));

    expect(result.data.consoleBudgets).toEqual([
      {
        id: "team",
        limitUSD: 10,
        spentUSD: 1,
        scope: "each",
        coverage: "all",
        resetsAt: null,
      },
      {
        id: longId.slice(0, 80),
        limitUSD: 20,
        spentUSD: 2,
        scope: null,
        coverage: null,
        resetsAt: null,
      },
    ]);
  });

  it("returns budget-only data when no Go windows are available", async () => {
    const limits = vi.fn<LimitsMock>(async () =>
      limitsResponse({
        workspace: { id: "workspace-1", usageURL: "https://example.test/usage" },
        budgets: [
          {
            id: "budget-only",
            limit: 50,
            spent: 12,
            scope: "each",
            coverage: "all",
            resetsAt: 555,
          },
        ],
      }),
    );

    const result = ready(await fetchGoUsage(createContext(limits)));

    expect(result.data.windows).toEqual([]);
    expect(result.data.consoleBudgets).toEqual([
      {
        id: "budget-only",
        limitUSD: 50,
        spentUSD: 12,
        scope: "each",
        coverage: "all",
        resetsAt: 555,
      },
    ]);
  });

  it("passes the abort signal as the client request option", async () => {
    const controller = new AbortController();
    const limits = vi.fn<LimitsMock>(async () => limitsResponse(null));

    await fetchGoUsage(createContext(limits), controller.signal);

    expect(limits).toHaveBeenCalledWith(
      { location: DEFAULT_LOCATION },
      { signal: controller.signal },
    );
  });

  it("uses the context location when present and falls back to the default location", async () => {
    const inputs: unknown[] = [];
    const limits = vi.fn<LimitsMock>(async (input) => {
      inputs.push(input);
      return limitsResponse(null);
    });

    await fetchGoUsage(createContext(limits, { location: SECONDARY_LOCATION }));
    await fetchGoUsage(createContext(limits));

    expect(inputs).toEqual([
      { location: SECONDARY_LOCATION },
      { location: DEFAULT_LOCATION },
    ]);
  });

  it("reports unavailable when the response contains no data", async () => {
    const limits = vi.fn<LimitsMock>(async () => limitsResponse(null));

    await expect(fetchGoUsage(createContext(limits))).resolves.toEqual({
      status: "unavailable",
      reason: "Go usage is not available for this workspace.",
    });
  });

  it("reports unavailable when the data has no Go section", async () => {
    const limits = vi.fn<LimitsMock>(async () =>
      limitsResponse({
        workspace: { id: "workspace-1", usageURL: "https://example.test/usage" },
        budgets: [],
      }),
    );

    await expect(fetchGoUsage(createContext(limits))).resolves.toEqual({
      status: "unavailable",
      reason: "Go usage is not available for this workspace.",
    });
  });

  it("reports unavailable when the Go section has no usable windows", async () => {
    const limits = vi.fn<LimitsMock>(async () =>
      limitsResponse({
        workspace: { id: "workspace-1", usageURL: "https://example.test/usage" },
        go: {
          rolling: { limited: false },
          weekly: null,
          monthly: { percent: "not-a-number", limited: true, resetsAt: 333 },
        },
        budgets: [],
      }),
    );

    await expect(fetchGoUsage(createContext(limits))).resolves.toEqual({
      status: "unavailable",
      reason: "Go usage is not available for this workspace.",
    });
  });

  it("keeps the windows a partial response provides", async () => {
    const limits = vi.fn<LimitsMock>(async () =>
      limitsResponse({
        workspace: { id: "workspace-1", usageURL: "https://example.test/usage" },
        go: {
          rolling: meter({ percent: 25, limited: undefined, resetsAt: null }),
          weekly: { percent: 44, limited: true },
        },
        budgets: [],
      }),
    );

    const result = ready(await fetchGoUsage(createContext(limits)));

    expect(result.data.windows).toEqual([
      { kind: "rolling", usedPercent: 25, limited: false, resetsAt: null },
      { kind: "weekly", usedPercent: 44, limited: true, resetsAt: null },
    ]);
  });

  it("returns a generic error state for request failures", async () => {
    const failure = new Error("401 Unauthorized: Bearer sk-secret-token");
    const limits = vi.fn<LimitsMock>(async () => {
      throw failure;
    });

    const result = await fetchGoUsage(createContext(limits));

    expect(result).toEqual({
      status: "error",
      message: "Unable to load Go usage.",
    });
    expect(JSON.stringify(result)).not.toContain("sk-secret-token");
  });

  it("treats non-Error rejections as request failures", async () => {
    const limits = vi.fn<LimitsMock>(async () => {
      throw "network down";
    });

    await expect(fetchGoUsage(createContext(limits))).resolves.toEqual({
      status: "error",
      message: "Unable to load Go usage.",
    });
  });
});
