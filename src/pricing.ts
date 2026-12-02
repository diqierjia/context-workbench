import { mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

/**
 * Model pricing table (RMB / CNY per 1M tokens) and cost calculation helpers.
 * DeepSeek uses official RMB rates (¥2.00 input / ¥0.20 cache read / ¥3.00 output per 1M tokens).
 * USD-billed models are converted to RMB at a transparent reference rate (1 USD = 7.2 CNY).
 */

export const USD_TO_CNY = 7.2

export type PricingSource = 'custom' | 'catalog' | 'builtin' | 'fallback'

export interface ModelPricing {
  source: PricingSource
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
  return Math.round(usd * USD_TO_CNY * 1e6) / 1e6
}

const PRICING_RULES: Array<{ match: RegExp; pricing: ModelPricing }> = [
  {
    match: /deepseek/i,
    pricing: {
      label: 'DeepSeek',
      source: 'builtin',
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
      source: 'builtin',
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
      source: 'builtin',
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
      source: 'builtin',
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
      source: 'builtin',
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
      source: 'builtin',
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
      source: 'builtin',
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
      source: 'builtin',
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
      source: 'builtin',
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
      source: 'builtin',
      currency: 'CNY',
      inputPerMillion: usdToCny(1.25),
      cacheReadPerMillion: usdToCny(0.125),
      cacheWritePerMillion: usdToCny(1.25),
      outputPerMillion: usdToCny(5.0),
      usesCacheWriteSurcharge: false,
    },
  },
]

const chineseRules: Array<[RegExp, string, number, number, number]> = [
  [/qwen[-_]?max/i, 'Qwen Max', 2.4, 0.48, 9.6],
  [/qwen3|qwen[-_]?plus|qwen/i, 'Qwen', 0.8, 0.16, 2],
  [/kimi|moonshot/i, 'Kimi / Moonshot', 4, 1, 16],
  [/glm|zhipu/i, 'GLM', 4, 0.8, 16],
  [/doubao/i, '豆包', 0.8, 0.16, 2],
  [/minimax/i, 'MiniMax', 2, 0.2, 8],
]
for (const [match, label, input, read, output] of chineseRules) {
  PRICING_RULES.push({ match, pricing: { source: 'builtin', label, currency: 'CNY', inputPerMillion: input, cacheReadPerMillion: read, cacheWritePerMillion: input, outputPerMillion: output, usesCacheWriteSurcharge: false } })
}

const DEFAULT_PRICING: ModelPricing = {
  label: '默认估算',
  source: 'fallback',
  currency: 'CNY',
  inputPerMillion: usdToCny(2.0),
  cacheReadPerMillion: usdToCny(0.2),
  cacheWritePerMillion: usdToCny(2.5),
  outputPerMillion: usdToCny(8.0),
  usesCacheWriteSurcharge: false,
}

export function resolveModelPricing(model?: string, _provider?: string): ModelPricing {
  if (!model || !model.trim()) return DEFAULT_PRICING
  for (const rule of PRICING_RULES) {
    if (rule.match.test(model)) return rule.pricing
  }
  return DEFAULT_PRICING
}

export interface CustomPricingEntry {
  key: string
  label?: string
  inputPerMillion: number
  cacheReadPerMillion: number
  cacheWritePerMillion?: number
  outputPerMillion: number
  updatedAt?: string
}

interface CatalogEntry {
  providerId: string
  providerName: string
  modelId: string
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export function stripModelRoutingPrefix(model?: string): string {
  return (model || '').trim().split('/').pop()?.trim() || ''
}

export function formatDisplayModel(model?: string, provider?: string): { displayModel?: string; pricingKey: string } {
  const clean = stripModelRoutingPrefix(model)
  const pricingKey = clean.toLowerCase() || 'default'
  if (!clean) return { pricingKey }
  const prefix = /maas-aliyuncs|dashscope|bailian/i.test(model || '') || /aliyun|dashscope|bailian/i.test(provider || '') ? '百炼'
    : /volces|ark|volcengine/i.test(model || '') || /volc|ark/i.test(provider || '') ? '火山方舟'
      : /openrouter/i.test(model || '') || /openrouter/i.test(provider || '') ? 'OpenRouter' : ''
  return { displayModel: prefix ? `${prefix} · ${clean}` : clean, pricingKey }
}

function providerAliases(value: string): string[] {
  const p = value.toLowerCase()
  if (/maas-aliyuncs|aliyun|bailian|dashscope|alibaba/.test(p)) return ['alibaba', 'alibaba-cn', 'dashscope']
  if (/volces|volcengine|volc|ark/.test(p)) return ['volcengine', 'volcengine-cn']
  if (/openrouter/.test(p)) return ['openrouter']
  if (/moonshot|kimi/.test(p)) return ['moonshotai', 'moonshotai-cn']
  if (/zhipu|glm/.test(p)) return ['zhipuai', 'zhipuai-coding-plan']
  return p ? [p] : []
}

function makerForModel(model: string): string[] {
  if (/^deepseek/.test(model)) return ['deepseek']
  if (/^claude/.test(model)) return ['anthropic']
  if (/^(gpt|o[134])/.test(model)) return ['openai']
  if (/^gemini/.test(model)) return ['google']
  if (/^qwen/.test(model)) return ['alibaba', 'alibaba-cn']
  if (/^(kimi|moonshot)/.test(model)) return ['moonshotai', 'moonshotai-cn']
  if (/^glm/.test(model)) return ['zhipuai']
  if (/^minimax/.test(model)) return ['minimax']
  if (/^doubao/.test(model)) return ['volcengine']
  return []
}

function readJson(path: string): unknown {
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return undefined }
}
function atomicWrite(path: string, value: unknown): void {
  const temp = `${path}.${randomUUID()}.tmp`
  try { writeFileSync(temp, JSON.stringify(value), 'utf8'); renameSync(temp, path) }
  finally { try { unlinkSync(temp) } catch { /* already renamed */ } }
}
function validEntry(entry: CustomPricingEntry): boolean {
  return typeof entry.key === 'string' && !!entry.key.trim() && [entry.inputPerMillion, entry.cacheReadPerMillion, entry.cacheWritePerMillion ?? entry.inputPerMillion, entry.outputPerMillion].every(n => finiteNonNeg(n) !== null)
}

export class PricingBook {
  private custom: Record<string, CustomPricingEntry> = Object.create(null)
  private entries: CatalogEntry[] = []
  private fetchedAt = 0
  private retryAt = 0
  private pending?: Promise<void>
  private readonly customPath: string
  private readonly cachePath: string
  private readonly fetchImpl: typeof fetch
  constructor(dataDir: string, options: { fetchImpl?: typeof fetch; enableOnlinePricing?: boolean } = {}) {
    mkdirSync(dataDir, { recursive: true })
    this.customPath = join(dataDir, 'custom-pricing.json')
    this.cachePath = join(dataDir, 'models-dev-cache.json')
    this.fetchImpl = options.fetchImpl ?? fetch
    this.enabled = options.enableOnlinePricing !== false
    const custom = readJson(this.customPath)
    if (custom && typeof custom === 'object' && !Array.isArray(custom)) {
      for (const entry of Object.values(custom)) {
        if (entry && typeof entry === 'object' && validEntry(entry as CustomPricingEntry)) {
          const item = entry as CustomPricingEntry
          this.custom[item.key.trim().toLowerCase()] = item
        }
      }
    }
    const cache = readJson(this.cachePath) as { fetchedAt?: unknown; entries?: unknown } | undefined
    if (cache && typeof cache.fetchedAt === 'number' && Number.isFinite(cache.fetchedAt) && Array.isArray(cache.entries)) {
      this.entries = cache.entries.filter((e: CatalogEntry) => e && typeof e.providerId === 'string' && typeof e.providerName === 'string' && typeof e.modelId === 'string' && [e.input, e.output, e.cacheRead, e.cacheWrite].every(n => finiteNonNeg(n) !== null))
      this.fetchedAt = cache.fetchedAt
    }
  }
  private readonly enabled: boolean
  setCustomPricing(entry: CustomPricingEntry): CustomPricingEntry {
    if (!validEntry(entry)) throw new Error('Invalid custom pricing')
    const key = entry.key.trim().toLowerCase()
    const saved = { ...entry, key, cacheWritePerMillion: entry.cacheWritePerMillion ?? entry.inputPerMillion, updatedAt: new Date().toISOString() }
    const next = { ...this.custom, [key]: saved }
    atomicWrite(this.customPath, next)
    this.custom = next
    return { ...saved }
  }
  deleteCustomPricing(key: string): void {
    const next = { ...this.custom }
    delete next[key.trim().toLowerCase()]
    atomicWrite(this.customPath, next)
    this.custom = next
  }
  getCustomPricing(key: string): CustomPricingEntry | undefined {
    const normalized = key.trim().toLowerCase()
    const item = Object.hasOwn(this.custom, normalized) ? this.custom[normalized] : undefined
    return item ? { ...item } : undefined
  }
  listCustomPricing(): CustomPricingEntry[] { return Object.values(this.custom).map(item => ({ ...item })) }
  isCatalogReady(): boolean { return this.fetchedAt > 0 }
  getCatalogFetchedAt(): number | null { return this.fetchedAt || null }
  ensureCatalogFresh(): Promise<void> {
    if (!this.enabled || Date.now() < this.retryAt || Date.now() - this.fetchedAt < 3_600_000) return Promise.resolve()
    if (this.pending) return this.pending
    this.pending = (async () => {
      try {
        const response = await this.fetchImpl('https://models.dev/api.json', { signal: AbortSignal.timeout(8000) })
        if (!response.ok) throw new Error(`Catalog HTTP ${response.status}`)
        const raw: unknown = await response.json()
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid catalog')
        const entries: CatalogEntry[] = []
        for (const [key, value] of Object.entries(raw)) {
          if (!value || typeof value !== 'object') continue
          const provider = value as { id?: unknown; name?: unknown; models?: unknown }
          if (!provider.models || typeof provider.models !== 'object' || Array.isArray(provider.models)) continue
          const providerId = typeof provider.id === 'string' ? provider.id : key
          const providerName = typeof provider.name === 'string' ? provider.name : providerId
          for (const [modelKey, item] of Object.entries(provider.models)) {
            if (!item || typeof item !== 'object') continue
            const model = item as { id?: unknown; cost?: { input?: unknown; output?: unknown; cache_read?: unknown; cache_write?: unknown } }
            const cost = model.cost
            if (!cost || finiteNonNeg(cost.input) === null || finiteNonNeg(cost.output) === null) continue
            const input = cost.input as number
            entries.push({ providerId: providerId.toLowerCase(), providerName, modelId: (typeof model.id === 'string' ? model.id : modelKey).toLowerCase(), input, output: cost.output as number, cacheRead: finiteNonNeg(cost.cache_read) ?? input, cacheWrite: finiteNonNeg(cost.cache_write) ?? input })
          }
        }
        if (!entries.length) throw new Error('Empty catalog')
        const fetchedAt = Date.now()
        atomicWrite(this.cachePath, { fetchedAt, entries })
        this.entries = entries
        this.fetchedAt = fetchedAt
        this.retryAt = 0
      } catch { this.retryAt = Date.now() + 60_000 }
    })().finally(() => { this.pending = undefined })
    return this.pending
  }
  resolve(model?: string, provider?: string): ModelPricing {
    const full = (model || '').trim().toLowerCase()
    const clean = stripModelRoutingPrefix(model).toLowerCase()
    const custom = this.getCustomPricing(full) || this.getCustomPricing(clean || 'default')
    if (custom) return { source: 'custom', label: custom.label || custom.key, currency: 'CNY', inputPerMillion: custom.inputPerMillion, cacheReadPerMillion: custom.cacheReadPerMillion, cacheWritePerMillion: custom.cacheWritePerMillion ?? custom.inputPerMillion, outputPerMillion: custom.outputPerMillion, usesCacheWriteSurcharge: (custom.cacheWritePerMillion ?? custom.inputPerMillion) > custom.inputPerMillion }
    const exact = this.entries.filter(e => e.modelId === clean)
    const prefix = full.includes('/') ? full.slice(0, full.lastIndexOf('/')) : ''
    const aliases = [...providerAliases(provider || ''), ...providerAliases(prefix)]
    let match = aliases.map(alias => exact.find(e => e.providerId === alias)).find(Boolean)
    const undated = clean.replace(/-(?:\d{4}|\d{8})$/, '')
    const candidates = this.entries.filter(e => e.modelId === clean || (undated !== clean && e.modelId === undated))
    if (!match) match = makerForModel(clean).map(maker => candidates.find(e => e.providerId === maker && e.modelId === clean) || candidates.find(e => e.providerId === maker)).find(Boolean)
    if (!match && candidates.length && candidates.every(e => e.input === candidates[0].input && e.output === candidates[0].output && e.cacheRead === candidates[0].cacheRead && e.cacheWrite === candidates[0].cacheWrite)) match = candidates[0]
    if (match) return { source: 'catalog', label: `models.dev · ${match.providerName}`, currency: 'CNY', inputPerMillion: usdToCny(match.input), cacheReadPerMillion: usdToCny(match.cacheRead), cacheWritePerMillion: usdToCny(match.cacheWrite), outputPerMillion: usdToCny(match.output), usesCacheWriteSurcharge: match.cacheWrite > match.input }
    return resolveModelPricing(model, provider)
  }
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
  const snakeCacheRead = finiteNonNeg(raw.cache_read_input_tokens) ?? finiteNonNeg(raw.cached_tokens) ?? finiteNonNeg((raw.prompt_tokens_details as Record<string, unknown> | undefined)?.cached_tokens) ?? finiteNonNeg((raw.input_tokens_details as Record<string, unknown> | undefined)?.cached_tokens) ?? 0
  const snakeCacheWrite = finiteNonNeg(raw.cache_creation_input_tokens) ?? 0
  const snakeOutput = finiteNonNeg(raw.output_tokens) ?? finiteNonNeg(raw.completion_tokens) ?? 0

  if (snakeInput !== null) {
    // OpenAI prompt_tokens includes cached_tokens; Anthropic input_tokens excludes cache_read/cache_creation
    const isOpenAiPrompt = (raw.prompt_tokens !== undefined && raw.input_tokens === undefined) || raw.input_tokens_details !== undefined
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
    actualUsedCacheWrite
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
