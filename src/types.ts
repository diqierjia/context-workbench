import type { PricingSource } from './pricing.js'

export interface WorkbenchConfig {
  /** Sidecar directory for archive files and workbench state (never mutates DSH native session logs). */
  dataDir: string
  enableOnlinePricing?: boolean
  /** Target context window budget in tokens (used for occupancy % and high-water warnings). */
  contextWindowTokens: number
  /** Threshold ratio (0-1) above which the usage line highlights the largest steps on the desk. */
  warnThresholdRatio: number
  /** Threshold ratio (0-1) for emergency compaction advisory. */
  compactionThresholdRatio: number
  /** Minimum tokens required to evict a range unless force=true. */
  minEvictTokens: number
  /** Idle seconds after which prompt cache is likely expired (enables zero-penalty tidy suggestion). */
  cacheTtlSeconds: number
  /** Whether to append the lightweight tail usage line on every model step. */
  showUsageLine: boolean
}

export const DEFAULT_CONFIG: WorkbenchConfig = {
  dataDir: '.dsh-workbench',
  enableOnlinePricing: true,
  contextWindowTokens: 256_000,
  warnThresholdRatio: 0.70,
  compactionThresholdRatio: 0.95,
  minEvictTokens: 1_000,
  cacheTtlSeconds: 300,
  showUsageLine: true,
}

export interface RoundRecord {
  /** Permanent monotonic step/round number (#s1, #s2, ...); never renumbered after eviction. */
  round: number
  createdAt: string
  messageCount: number
  tokens: number
  roleSummary: string
  archiveFile: string
  lineCount: number
  preview: string
  /** Exact DSH session event seqs belonging to this step (for native surfaceOp replacement). */
  seqs?: number[]
  startSeq?: number
  endSeq?: number
  turn?: number
  step?: number
  /** True when this step was shadowed by DSH 95% fallback compaction (original still on disk). */
  compacted?: boolean
}

export interface EvictNote {
  id: string
  fromRound: number
  toRound: number
  title: string
  note: string
  originalTokens: number
  noteTokens: number
  evictedAt: string
  evictedAtRound: number
  archiveFiles: string[]
  estimatedCacheRecomputeTokens: number
  /** Whether native DSH surfaceOp replace was committed to the session log. */
  surfaceApplied?: boolean
  /** Exact DSH event seq of the appended eviction note on the surface. */
  noteSeq?: number
  /** True if a later 95% fallback compaction compacted this note along with older history. */
  compacted?: boolean
  /** ID of the active or later note that consolidated this note. */
  mergedInto?: string
}

export interface PinBlock {
  id: string
  round: number
  lines?: string
  label: string
  content: string
  tokens: number
  pinnedAt: string
  archiveFile: string
}

export interface RetrievedRecord {
  round: number
  startLine?: number
  endLine?: number
  retrievedAt: string
  tokens: number
}

export interface CompactionPointerState {
  compactedThroughRound: number
  compactedAt: string
  pendingNotice: boolean
}

export type StepSegmentKey = 'system' | 'pin' | 'dialog' | 'tool' | 'note'

export interface StepSegmentItem {
  title: string
  subtitle?: string
  tag?: string
  tokens: number
  content: string
}

export interface StepDetail {
  turn: number
  conversationTurn?: number
  timestamp: string
  totalTokens: number
  /** True when synthesized from legacy state (pre-v0.1.6 snapshot without per-step archive). */
  fallback?: boolean
  segments: Record<StepSegmentKey, StepSegmentItem[]>
}

export interface DeskBreakdown {
  systemTokens: number
  pinTokens: number
  activeTurnTokens: number
  toolResultTokens: number
  noteTokens: number
  retrievedTokens: number
  usageLineTokens: number
  totalDeskTokens: number
  rawUnprojectedTokens: number
  savedTokens: number
  occupancyRatio: number
}

export interface StepUsageMetrics {
  pricingSource?: PricingSource
  model?: string
  provider?: string
  currency: 'CNY'
  pricingLabel: string
  inputPerMillion: number
  cacheReadPerMillion: number
  cacheWritePerMillion: number
  outputPerMillion: number
  uncachedInputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  totalPromptTokens: number
  cacheHitRate: number
  actualCostCny: number
  baselinePromptTokens: number
  baselineCacheReadTokens: number
  baselineCostCny: number
  baselineSkipped?: boolean
  source: 'api' | 'estimated'
}

export interface TurnSnapshot {
  /** Monotonic step / model-call index (1, 2, 3, ...). */
  turn: number
  /** Human conversation turn number (1, 2, 3, ...), used to draw vertical turn-divider lines in the chart. */
  conversationTurn?: number
  timestamp: string
  deskTokens: number
  rawTokens: number
  evictedRoundsCount: number
  pinCount: number
  cacheLikelyExpired: boolean
  breakdown: DeskBreakdown
  usage?: StepUsageMetrics
  isWorkbenchOnlyStep?: boolean
  workbenchOverheadTokens?: number
  wbOutputTokensEst?: number
  action?: {
    kind: 'evict' | 'pin' | 'unpin' | 'retrieve' | 'compact' | 'turn'
    summary: string
  }
}

export interface SessionCostSummary {
  displayModel?: string
  pricingKey: string
  pricingSource: PricingSource
  model?: string
  currency: 'CNY'
  pricingLabel: string
  inputPerMillion: number
  cacheReadPerMillion: number
  cacheWritePerMillion: number
  outputPerMillion: number
  totalPromptTokens: number
  totalCacheReadTokens: number
  totalCacheWriteTokens: number
  totalUncachedInputTokens: number
  totalOutputTokens: number
  overallCacheHitRate: number
  actualTotalCostCny: number
  baselineTotalCostCny: number
  savedCostCny: number
  savedCostRatio: number
  dshTotalsSynced?: boolean
  apiMeasuredSteps: number
  totalSteps: number
}

export interface WorkbenchSessionState {
  sessionId: string
  createdAt: string
  updatedAt: string
  lastModelCallAt?: string
  /** Last DSH session event seq consumed by the step tracker (for idempotent replay). */
  lastTrackedSeq?: number
  /** Compacted historical token offset so counterfactual rawTokens stays accurate after 95% compaction. */
  compactedTokensShadowed?: number
  compactionPointer?: CompactionPointerState
  rounds: Record<number, RoundRecord>
  evictions: EvictNote[]
  pins: PinBlock[]
  retrievals: RetrievedRecord[]
  snapshots: TurnSnapshot[]
  stats: {
    evictCount: number
    evictRejectedCount: number
    evictTokensSaved: number
    pinCount: number
    unpinCount: number
    retrieveCount: number
    compactCount: number
    totalModelCalls: number
  }
}
