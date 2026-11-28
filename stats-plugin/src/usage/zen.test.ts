import type { Context } from "@opencode/plugin/tui/context";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ZenRange } from "./types";
import { fetchZenUsage } from "./zen";

const UNAVAILABLE_REASON =
  "Zen usage is unavailable through the documented TUI authentication.";

const RANGES: readonly ZenRange[] = ["7d", "30d", "90d"];

function createContext() {
  const credentialList = vi.fn(async () => {
    throw new Error("credential access is not allowed");
  });
  const limits = vi.fn(async () => {
    throw new Error("provider requests are not expected");
  });

  const context = {
    client: {
      credential: { list: credentialList },
      experimental: { usage: { limits } },
    },
  } as unknown as Context;

  return { context, credentialList, limits };
}

describe("fetchZenUsage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(RANGES)(
    "returns unavailable for the %s range without calling the network or reading credentials",
    async (range) => {
      const { context, credentialList, limits } = createContext();
      const fetchSpy = vi.spyOn(globalThis, "fetch");

      await expect(fetchZenUsage(context, range)).resolves.toEqual({
        status: "unavailable",
        reason: UNAVAILABLE_REASON,
      });

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(credentialList).not.toHaveBeenCalled();
      expect(limits).not.toHaveBeenCalled();
    },
  );
});
