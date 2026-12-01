/**
 * Model pricing table (USD per 1M tokens) and cost calculation helpers.
 * Covers models commonly used in DeepSeek Harness and aligns Opus 5.5 rates
 * with the original Context Workbench benchmark reports.
 */

export interface ModelPricing {
  label: string
  /** Uncached input tokens ($ / 1M). */
  inputPerMillion: number
  /** Cached input read tokens ($ / 1M). */
  cacheReadPerMillion: number
  /** Cache creation/write tokens ($ / 1M). */
  cacheWritePerMillion: number
  /** Output tokens ($ / 1M). */
  outputPerMillion: number
  /** Whether this provider family bills cache writes separately from uncached input. */
  usesCacheWriteSurcharge: boolean
}

export interface NormalizedUsage {
  uncachedInputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  totalPromptTokens: number
  cacheHitRate: number
  source: 'api' | 'estimated'
}

const PRICING_RULES: Array<{ match: RegExp; pricing: ModelPricing }> = [
  {
    match: /deepseek/i,
    pricing: {
      label: 'DeepSeek',
      inputPerMillion: 0.28,
      cacheReadPerMillion: 0.028,
      cacheWritePerMillion: 0.28,
      outputPerMillion: 0.42,
      usesCacheWriteSurcharge: false,
    },
  },
  {
    match: /claude[-_ ]?opus[-_ ]?5/i,
    pricing: {
      label: 'Claude Opus 5.x',
      inputPerMillion: 4.0,
      cacheReadPerMillion: 0.2,
      cacheWritePerMillion: 5.0,
      outputPerMillion: 20.0,
      usesCacheWriteSurcharge: true,
    },
  },
  {
    match: /claude[-_ ]?opus/i,
    pricing: {
      label: 'Claude Opus',
      inputPerMillion: 5.0,
      cacheReadPerMillion: 0.5,
      cacheWritePerMillion: 6.25,
      outputPerMillion: 25.0,
      usesCacheWriteSurcharge: true,
    },
  },
  {
    match: /claude[-_ ]?sonnet/i,
    pricing: {
      label: 'Claude Sonnet',
      inputPerMillion: 3.0,
      cacheReadPerMillion: 0.3,
      cacheWritePerMillion: 3.75,
      outputPerMillion: 15.0,
      usesCacheWriteSurcharge: true,
    },
  },
  {
    match: /claude[-_ ]?haiku/i,
    pricing: {
      label: 'Claude Haiku',
      inputPerMillion: 0.8,
      cacheReadPerMillion: 0.08,
      cacheWritePerMillion: 1.0,
      outputPerMillion: 4.0,
      usesCacheWriteSurcharge: true,
    },
  },
  {
    match: /gpt[-_ ]?(5|6).*(mini|nano|astra)/i,
    pricing: {
      label: 'GPT Mini/Astra',
      inputPerMillion: 0.5,
      cacheReadPerMillion: 0.05,
      cacheWritePerMillion: 0.5,
      outputPerMillion: 2.0,
      usesCacheWriteSurcharge: false,
    },
  },
  {
    match: /gpt[-_ ]?(5|6)/i,
    pricing: {
      label: 'GPT-5/6',
      inputPerMillion: 2.5,
      cacheReadPerMillion: 0.25,
      cacheWritePerMillion: 2.5,
      outputPerMillion: 10.0,
      usesCacheWriteSurcharge: false,
    },
  },
  {
    match: /gpt[-_ ]?4o[-_ ]?mini/i,
    pricing: {
      label: 'GPT-4o mini',
      inputPerMillion: 0.15,
      cacheReadPerMillion: 0.075,
      cacheWritePerMillion: 0.15,
      outputPerMillion: 0.6,
      usesCacheWriteSurcharge: false,
    },
  },
  {
    match: /gpt[-_ ]?4o/i,
    pricing: {
      label: 'GPT-4o',
      inputPerMillion: 2.5,
      cacheReadPerMillion: 1.25,
      cacheWritePerMillion: 2.5,
      outputPerMillion: 10.0,
      usesCacheWriteSurcharge: false,
    },
  },
  {
    match: /gemini/i,
    pricing: {
      label: 'Gemini',
      inputPerMillion: 1.25,
      cacheReadPerMillion: 0.125,
      cacheWritePerMillion: 1.25,
      outputPerMillion: 5.0,
      usesCacheWriteSurcharge: false,
    },
  },
]

const DEFAULT_PRICING: ModelPricing = {
  label: '默认估算',
  inputPerMillion: 2.0,
  cacheReadPerMillion: 0.2,
  cacheWritePerMillion: 2.5,
  outputPerMillion: 8.0,
  usesCacheWriteSurcharge: false,
}

export function resolveModelPricing(model?: string): ModelPricing {
  if (!model || !model.trim()) return DEFAULT_PRICING
  for (const rule of PRICING_RULES) {
    if (rule.match.test(model)) return rule.pricing
  }
  return DEFAULT_PRICING
}

function finiteNonNeg(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : null
}

/**
 * Normalizes DSH canonical TokenUsage (`inputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `outputTokens`)
 * as well as raw OpenAI/Anthropic shapes (`input_tokens`, `prompt_tokens`, `cache_read_input_tokens`, etc.).
 *
 * In DSH canonical TokenUsage, `inputTokens` is the uncached input portion, so total prompt is
 * `inputTokens + cacheReadTokens + cacheWriteTokens`.
 */
export function normalizeRawUsage(raw: Record<string, unknown> | undefined): NormalizedUsage | null {
  if (!raw || typeof raw !== 'object') return null

  const dshInput = finiteNonNeg(raw.inputTokens)
  const dshCacheRead = finiteNonNeg(raw.cacheReadTokens)
  const dshCacheWrite = finiteNonNeg(raw.cacheWriteTokens)
  const dshOutput = finiteNonNeg(raw.outputTokens)

  if (dshInput !== null || dshCacheRead !== null || dshCacheWrite !== null || dshOutput !== null) {
    const uncachedInputTokens = dshInput ?? 0
    const cacheReadTokens = dshCacheRead ?? 0
    const cacheWriteTokens = dshCacheWrite ?? 0
    const outputTokens = dshOutput ?? 0
    const totalPromptTokens = uncachedInputTokens + cacheReadTokens + cacheWriteTokens
    const cacheHitRate = totalPromptTokens > 0 ? cacheReadTokens / totalPromptTokens : 0
    return {
      uncachedInputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      outputTokens,
      totalPromptTokens,
      cacheHitRate,
      source: 'api',
    }
  }

  // Fallback for Anthropic / OpenAI snake_case payloads
  const snakeInput = finiteNonNeg(raw.input_tokens) ?? finiteNonNeg(raw.prompt_tokens)
  const snakeCacheRead = finiteNonNeg(raw.cache_read_input_tokens) ?? finiteNonNeg(raw.cached_tokens) ?? 0
  const snakeCacheWrite = finiteNonNeg(raw.cache_creation_input_tokens) ?? 0
  const snakeOutput = finiteNonNeg(raw.output_tokens) ?? finiteNonNeg(raw.completion_tokens) ?? 0

  if (snakeInput !== null) {
    // OpenAI prompt_tokens includes cached_tokens; Anthropic input_tokens excludes cache_read/cache_creation
    const isOpenAiPrompt = raw.prompt_tokens !== undefined && raw.input_tokens === undefined
    const uncachedInputTokens = isOpenAiPrompt
      ? Math.max(0, snakeInput - snakeCacheRead - snakeCacheWrite)
      : snakeInput
    const totalPromptTokens = uncachedInputTokens + snakeCacheRead + snakeCacheWrite
    const cacheHitRate = totalPromptTokens > 0 ? snakeCacheRead / totalPromptTokens : 0
    return {
      uncachedInputTokens,
      cacheReadTokens: snakeCacheRead,
      cacheWriteTokens: snakeCacheWrite,
      outputTokens: snakeOutput,
      totalPromptTokens,
      cacheHitRate,
      source: 'api',
    }
  }

  return null
}

export function computeUsageCostUsd(usage: NormalizedUsage, pricing: ModelPricing): number {
  const cost =
    (usage.uncachedInputTokens * pricing.inputPerMillion +
      usage.cacheReadTokens * pricing.cacheReadPerMillion +
      usage.cacheWriteTokens * pricing.cacheWritePerMillion +
      usage.outputTokens * pricing.outputPerMillion) /
    1_000_000
  return Math.max(0, cost)
}

/**
 * Computes counterfactual baseline (no-workbench append-only) cost for one step:
 * - On step 1 or after an idle cache expiry, baseline pays full uncached/write cost for its full prompt.
 * - On continuous steps, baseline keeps its entire previous prompt byte-identical in cache
 *   (`prevBaselinePromptTokens` hits cache read) and pays uncached/write only for the newly appended delta.
 */
export function computeBaselineStepCostUsd(params: {
  baselinePromptTokens: number
  prevBaselinePromptTokens: number
  outputTokens: number
  cacheLikelyExpired: boolean
  isFirstStep: boolean
  pricing: ModelPricing
  actualUsedCacheWrite: boolean
}): {
  baselineCacheReadTokens: number
  baselineUncachedTokens: number
  baselineCostUsd: number
} {
  const {
    baselinePromptTokens,
    prevBaselinePromptTokens,
    outputTokens,
    cacheLikelyExpired,
    isFirstStep,
    pricing,
    actualUsedCacheWrite,
  } = params

  const cacheHit = !isFirstStep && !cacheLikelyExpired ? Math.min(baselinePromptTokens, prevBaselinePromptTokens) : 0
  const freshTokens = Math.max(0, baselinePromptTokens - cacheHit)
  const freshRate =
    actualUsedCacheWrite || pricing.usesCacheWriteSurcharge
      ? pricing.cacheWritePerMillion
      : pricing.inputPerMillion

  const baselineCostUsd =
    (cacheHit * pricing.cacheReadPerMillion +
      freshTokens * freshRate +
      outputTokens * pricing.outputPerMillion) /
    1_000_000

  return {
    baselineCacheReadTokens: cacheHit,
    baselineUncachedTokens: freshTokens,
    baselineCostUsd: Math.max(0, baselineCostUsd),
  }
}
