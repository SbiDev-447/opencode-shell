import type { Context, SlotClaim } from "@opencode/plugin/tui/context";
import { testRender } from "@opentui/solid";
import { describe, expect, it, vi } from "vitest";

import type { GoUsage } from "../usage/types";
import plugin from "./index";
import { describeGo } from "./UsageSidebar";

const SESSION_ID = "session-smoke";
const BUN_RUNTIME = (process.versions as NodeJS.ProcessVersions & { readonly bun?: string }).bun;
const HEADLESS_TUI_AVAILABLE = typeof BUN_RUNTIME === "string";

type SidebarClaim = SlotClaim<"sidebar.content">;
type EventHandler = (event: unknown) => void;

interface PromptTokens {
  readonly input: number;
  readonly output: number;
  readonly reasoning: number;
  readonly cache: { readonly read: number; readonly write: number };
}

function promptTokens(input: number, read: number, write: number): PromptTokens {
  return {
    input,
    output: 999,
    reasoning: 999,
    cache: { read, write },
  };
}

function goResponse(rollingPercent: number): unknown {
  return {
    location: { directory: "/workspace" },
    data: {
      go: {
        rolling: { percent: rollingPercent, limited: false, resetsAt: Date.UTC(2026, 10, 27, 20, 0) },
        weekly: { percent: 24, limited: false, resetsAt: Date.UTC(2026, 11, 1, 0, 0) },
        monthly: { percent: 41.5, limited: false, resetsAt: Date.UTC(2026, 11, 31, 0, 0) },
      },
      budgets: [
        {
          id: "team",
          limit: 20,
          spent: 4,
          scope: "combined",
          coverage: "all",
          resetsAt: Date.UTC(2026, 11, 1, 0, 0),
        },
      ],
    },
  };
}

function budgetOnlyResponse(): unknown {
  return {
    location: { directory: "/workspace" },
    data: {
      budgets: [
        {
          id: "team-budget",
          limit: 20,
          spent: 4,
          scope: "combined",
          coverage: "all",
          resetsAt: Date.UTC(2026, 11, 1, 0, 0),
        },
      ],
    },
  };
}

function createMockContext(limits: ReturnType<typeof vi.fn>) {
  let claim: SidebarClaim | null = null;
  const handlers = new Map<string, Set<EventHandler>>();

  const context = {
    location: { directory: "/workspace" },
    client: {
      experimental: {
        usage: {
          limits,
        },
      },
      session: {
        get: vi.fn(async () => ({
          tokens: promptTokens(100, 300, 100),
        })),
        message: {
          get: vi.fn(async () => ({
            type: "assistant",
            tokens: promptTokens(50, 25, 25),
          })),
        },
      },
      message: {
        list: vi.fn(async () => ({
          data: [{ type: "assistant", id: "assistant-latest", tokens: promptTokens(200, 700, 100) }],
          cursor: {},
        })),
      },
    },
    data: {
      on: vi.fn((type: string, handler: EventHandler) => {
        const existing = handlers.get(type) ?? new Set<EventHandler>();
        existing.add(handler);
        handlers.set(type, existing);

        return () => {
          existing.delete(handler);
        };
      }),
    },
    storage: {
      memory: vi.fn(
        <Value extends object>(_key: string, options: { readonly initial: Value }) =>
          [
            options.initial,
            (mutation: (draft: Value) => void) => {
              mutation(options.initial);
            },
          ] as const,
      ),
    },
    ui: {
      slot: vi.fn((next: SlotClaim) => {
        claim = next as SidebarClaim;
        return () => {};
      }),
    },
  } as unknown as Context;

  return {
    context,
    getClaim(): SidebarClaim {
      if (claim === null) {
        throw new Error("Plugin did not register a sidebar claim");
      }

      return claim;
    },
  };
}

describe("usage sidebar line formatting", () => {
  it("labels budget-only data as Go unavailable while keeping the Console budget", () => {
    const data: GoUsage = {
      windows: [],
      consoleBudgets: [
        {
          id: "team-budget",
          limitUSD: 20,
          spentUSD: 4,
          scope: "combined",
          coverage: "all",
          resetsAt: null,
        },
      ],
    };

    expect(describeGo({ status: "ready", data, fetchedAt: Date.UTC(2026, 10, 27) })).toEqual([
      "Go",
      "Go: not available",
      "Console budget team-budget: $4.00 / $20.00 (combined, all)",
    ]);
  });
});

describe.skipIf(!HEADLESS_TUI_AVAILABLE)("usage sidebar TUI smoke", () => {
  it("renders the assigned sidebar slot, mocked usage, both cache rates, and refreshes on click", async () => {
    const limits = vi
      .fn()
      .mockResolvedValueOnce(goResponse(12.3))
      .mockResolvedValue(goResponse(55.5));
    const { context, getClaim } = createMockContext(limits);

    const cleanup = await plugin.setup(context);

    expect(context.ui.slot).toHaveBeenCalledTimes(1);
    expect(getClaim().append).toBe("sidebar.content");

    const testSetup = await testRender(
      () => getClaim().render({ sessionID: SESSION_ID }),
      { width: 120, height: 30 },
    );

    try {
      const frame = await testSetup.waitForFrame(
        (current) =>
          current.includes("5h window") &&
          current.includes("Used: 12.3%") &&
          current.includes("Reset: 2026-11-27 20:00Z") &&
          current.includes("Weekly") &&
          current.includes("Used: 24.0%") &&
          current.includes("Reset: 2026-12-01 00:00Z") &&
          current.includes("Monthly") &&
          current.includes("Used: 41.5%") &&
          current.includes("Reset: 2026-12-31 00:00Z") &&
          current.includes("Console budget team: $4.00 / $20.00 (combined, all)") &&
          current.includes("Zen: not available") &&
          current.includes("Cache hit latest reply: 70.0%") &&
          current.includes("Cache hit session: 60.0%"),
      );

      expect(frame).toContain("Usage");
      expect(frame).toContain("[refresh]");
      expect(limits).toHaveBeenCalledTimes(1);

      const lines = frame.split("\n");
      const refreshRow = lines.findIndex((line) => line.includes("[refresh]"));
      expect(refreshRow).toBeGreaterThanOrEqual(0);

      const refreshColumn = lines[refreshRow].indexOf("[refresh]") + 2;
      await testSetup.mockMouse.click(refreshColumn, refreshRow);

      const refreshedFrame = await testSetup.waitForFrame((current) =>
        current.includes("Used: 55.5%"),
      );

      expect(refreshedFrame).toContain("Used: 55.5%");
      expect(limits).toHaveBeenCalledTimes(2);
    } finally {
      await testSetup.dispose();
      cleanup?.();
    }
  });

  it("renders Go as unavailable when the response only contains Console budgets", async () => {
    const limits = vi.fn().mockResolvedValue(budgetOnlyResponse());
    const { context, getClaim } = createMockContext(limits);

    const cleanup = await plugin.setup(context);
    const testSetup = await testRender(
      () => getClaim().render({ sessionID: SESSION_ID }),
      { width: 120, height: 30 },
    );

    try {
      const frame = await testSetup.waitForFrame(
        (current) =>
          current.includes("Go: not available") &&
          current.includes("Console budget team-budget: $4.00 / $20.00 (combined, all)"),
      );

      expect(frame).toContain("Go: not available");
      expect(frame).toContain(
        "Console budget team-budget: $4.00 / $20.00 (combined, all)",
      );
    } finally {
      await testSetup.dispose();
      cleanup?.();
    }
  });
});
