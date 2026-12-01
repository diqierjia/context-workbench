/**
 * Model pricing table (RMB / CNY per 1M tokens) and cost calculation helpers.
 * DeepSeek uses official RMB rates (¥2.00 input / ¥0.20 cache read / ¥3.00 output per 1M tokens).
 * USD-billed models are converted to RMB at a transparent reference rate (1 USD = 7.2 CNY).
 */

export const USD_TO_CNY = 7.2

export interface ModelPricing {
  label: string
  currency: 'CNY'
  /** Uncached input tokens (¥ / 1M). */
  inputPerMillion: number
  /** Cached input read tokens (¥ / 1M). */
  cacheReadPerMillion: number
  /** Cache creation/write tokens (¥ / 1M). */
  cacheWritePerMillion: number
  /** Output tokens (¥ / 1M). */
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

function usdToCny(usd: number): number {
  return Math.round(usd * USD_TO_CNY * 100) / 100
}

const PRICING_RULES: Array<{ match: RegExp; pricing: ModelPricing }> = [
  {
    match: /deepseek/i,
    pricing: {
      label: 'DeepSeek',
      currency: 'CNY',
      inputPerMillion: 2.0,
      cacheReadPerMillion: 0.2,
      cacheWritePerMillion: 2.0,
      outputPerMillion: 3.0,
      usesCacheWriteSurcharge: false,
    },
  },
  {
    match: /claude[-_ ]?opus[-_ ]?5/i,
    pricing: {
      label: 'Claude Opus 5.x',
      currency: 'CNY',
      inputPerMillion: usdToCny(4.0),
      cacheReadPerMillion: usdToCny(0.2),
      cacheWritePerMillion: usdToCny(5.0),
      outputPerMillion: usdToCny(20.0),
      usesCacheWriteSurcharge: true,
    },
  },
  {
    match: /claude[-_ ]?opus/i,
    pricing: {
      label: 'Claude Opus',
      currency: 'CNY',
      inputPerMillion: usdToCny(5.0),
      cacheReadPerMillion: usdToCny(0.5),
      cacheWritePerMillion: usdToCny(6.25),
      outputPerMillion: usdToCny(25.0),
      usesCacheWriteSurcharge: true,
    },
  },
  {
    match: /claude[-_ ]?sonnet/i,
    pricing: {
      label: 'Claude Sonnet',
      currency: 'CNY',
      inputPerMillion: usdToCny(3.0),
      cacheReadPerMillion: usdToCny(0.3),
      cacheWritePerMillion: usdToCny(3.75),
      outputPerMillion: usdToCny(15.0),
      usesCacheWriteSurcharge: true,
    },
  },
  {
    match: /claude[-_ ]?haiku/i,
    pricing: {
      label: 'Claude Haiku',
      currency: 'CNY',
      inputPerMillion: usdToCny(0.8),
      cacheReadPerMillion: usdToCny(0.08),
      cacheWritePerMillion: usdToCny(1.0),
      outputPerMillion: usdToCny(4.0),
      usesCacheWriteSurcharge: true,
    },
  },
  {
    match: /gpt[-_ ]?(5|6).*(mini|nano|astra)/i,
    pricing: {
      label: 'GPT Mini/Astra',
      currency: 'CNY',
      inputPerMillion: usdToCny(0.5),
      cacheReadPerMillion: usdToCny(0.05),
      cacheWritePerMillion: usdToCny(0.5),
      outputPerMillion: usdToCny(2.0),
      usesCacheWriteSurcharge: false,
    },
  },
  {
    match: /gpt[-_ ]?(5|6)/i,
    pricing: {
      label: 'GPT-5/6',
      currency: 'CNY',
      inputPerMillion: usdToCny(2.5),
      cacheReadPerMillion: usdToCny(0.25),
      cacheWritePerMillion: usdToCny(2.5),
      outputPerMillion: usdToCny(10.0),
      usesCacheWriteSurcharge: false,
    },
  },
  {
    match: /gpt[-_ ]?4o[-_ ]?mini/i,
    pricing: {
      label: 'GPT-4o mini',
      currency: 'CNY',
      inputPerMillion: usdToCny(0.15),
      cacheReadPerMillion: usdToCny(0.075),
      cacheWritePerMillion: usdToCny(0.15),
      outputPerMillion: usdToCny(0.6),
      usesCacheWriteSurcharge: false,
    },
  },
  {
    match: /gpt[-_ ]?4o/i,
    pricing: {
      label: 'GPT-4o',
      currency: 'CNY',
      inputPerMillion: usdToCny(2.5),
      cacheReadPerMillion: usdToCny(1.25),
      cacheWritePerMillion: usdToCny(2.5),
      outputPerMillion: usdToCny(10.0),
      usesCacheWriteSurcharge: false,
    },
  },
  {
    match: /gemini/i,
    pricing: {
      label: 'Gemini',
      currency: 'CNY',
      inputPerMillion: usdToCny(1.25),
      cacheReadPerMillion: usdToCny(0.125),
      cacheWritePerMillion: usdToCny(1.25),
      outputPerMillion: usdToCny(5.0),
      usesCacheWriteSurcharge: false,
    },
  },
]

const DEFAULT_PRICING: ModelPricing = {
  label: '默认估算',
  currency: 'CNY',
  inputPerMillion: usdToCny(2.0),
  cacheReadPerMillion: usdToCny(0.2),
  cacheWritePerMillion: usdToCny(2.5),
  outputPerMillion: usdToCny(8.0),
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

export function computeUsageCostCny(usage: NormalizedUsage, pricing: ModelPricing): number {
  const cost =
    (usage.uncachedInputTokens * pricing.inputPerMillion +
      usage.cacheReadTokens * pricing.cacheReadPerMillion +
      usage.cacheWriteTokens * pricing.cacheWritePerMillion +
      usage.outputTokens * pricing.outputPerMillion) /
    1_000_000
  return Math.max(0, cost)
}

/**
 * Computes counterfactual baseline (no-workbench append-only) cost (in RMB / CNY) for one step:
 * - On step 1 or after an idle cache expiry, baseline pays full uncached/write cost for its full prompt.
 * - On continuous steps, baseline keeps its entire previous prompt byte-identical in cache
 *   (`prevBaselinePromptTokens` hits cache read) and pays uncached/write only for the newly appended delta.
 */
export function computeBaselineStepCostCny(params: {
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
  baselineCostCny: number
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

  const baselineCostCny =
    (cacheHit * pricing.cacheReadPerMillion +
      freshTokens * freshRate +
      outputTokens * pricing.outputPerMillion) /
    1_000_000

  return {
    baselineCacheReadTokens: cacheHit,
    baselineUncachedTokens: freshTokens,
    baselineCostCny: Math.max(0, baselineCostCny),
  }
}
