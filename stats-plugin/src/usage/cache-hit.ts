import type { PromptUsage } from "./types";

export function cacheHitPercent(usage: PromptUsage | undefined): number | null {
  if (usage === undefined) {
    return null;
  }

  const promptTokens = usage.input + usage.cache.read + usage.cache.write;

  if (promptTokens === 0) {
    return null;
  }

  return (usage.cache.read / promptTokens) * 100;
}
