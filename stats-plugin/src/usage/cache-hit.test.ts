import { describe, expect, it } from "vitest";

import { cacheHitPercent } from "./cache-hit";
import type { PromptUsage } from "./types";

const usage = (overrides: Partial<PromptUsage> = {}): PromptUsage => ({
  input: 200,
  output: 0,
  reasoning: 0,
  cache: { read: 700, write: 100 },
  ...overrides,
});

describe("cacheHitPercent", () => {
  it("returns the cached share of prompt tokens as an unrounded percentage", () => {
    expect(cacheHitPercent(usage())).toBe(70);
  });

  it("excludes output and reasoning tokens from the denominator", () => {
    const result = cacheHitPercent(
      usage({ output: 9_000, reasoning: 4_000 }),
    );

    expect(result).toBe(70);
  });

  it("returns null when the prompt token denominator is zero", () => {
    const result = cacheHitPercent(
      usage({
        input: 0,
        output: 500,
        reasoning: 250,
        cache: { read: 0, write: 0 },
      }),
    );

    expect(result).toBeNull();
  });

  it("returns null when usage is unavailable", () => {
    expect(cacheHitPercent(undefined)).toBeNull();
  });

  it("does not round the percentage", () => {
    const result = cacheHitPercent(
      usage({ input: 2, cache: { read: 1, write: 0 } }),
    );

    expect(result).toBe((1 / 3) * 100);
  });
});
