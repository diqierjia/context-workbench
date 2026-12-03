import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  DshContentBlock,
  DshGenerateOptions,
  DshMessage,
  DshPreStepDecision,
  DshPreStepPayload,
  DshSessionEvent,
  DshSessionLike,
  DshUserMessage,
} from './dsh-types.js'
import { sanitizeSessionId, SidecarArchiveStore } from './archive.js'
import {
  computeBaselineStepCostCny,
  computeUsageCostCny,
  normalizeRawUsage,
  PricingBook,
  formatDisplayModel,
  type NormalizedUsage,
} from './pricing.js'
import { buildWorkbenchSystemPrompt } from './prompts.js'
import { estimateMessageTokens, estimateTokens, extractMessageText, formatTokensK } from './tokens.js'
import {
  DEFAULT_CONFIG,
  type DeskBreakdown,
  type EvictNote,
  type PinBlock,
  type RoundRecord,
  type SessionCostSummary,
  type StepDetail,
  type StepSegmentItem,
  type StepSegmentKey,
  type StepUsageMetrics,
  type TurnSnapshot,
  type WorkbenchConfig,
  type WorkbenchSessionState,
} from './types.js'

export const WORKBENCH_SOURCE_KIND = 'context-workbench'
const PIN_SECTION_HEADER = '## Workbench Pinned Invariants (Protected from Evict & Compaction)'
const CONTEXT_SUMMARY_MAX_CHARS = 120

export interface EvictInput {
  sessionId: string
  from_round: number
  to_round: number
  title: string
  note: string
  dshSession?: DshSessionLike
}

export interface EvictResult {
  ok: boolean
  message: string
  note?: EvictNote
  largestRounds?: Array<{ round: number; tokens: number; preview: string }>
}

export interface PinInput {
  sessionId: string
  round: number
  lines?: string
  label?: string
}

export interface PinResult {
  ok: boolean
  message: string
  pin?: PinBlock
}

export interface UnpinInput {
  sessionId: string
  pin_id: string
}

export interface UnpinResult {
  ok: boolean
  message: string
}

export interface RetrieveInput {
  sessionId: string
  round: number
  start_line?: number
  end_line?: number
}

export interface RetrieveResult {
  ok: boolean
  message: string
  round?: number
  archiveFile?: string
  actualStart?: number
  actualEnd?: number
  totalLines?: number
  content?: string
}

export interface GroupedRound {
  round: number
  messages: DshMessage[]
  tokens: number
}

interface StepSpan {
  seqs: number[]
  startSeq: number
  endSeq: number
  turn?: number
  step?: number
}

interface SessionTracker {
  currentTurn: number
  currentStepInTurn: number
  currentRound: number
  inProgressRound: number | null
  hasCompletedAnyStep: boolean
  pendingHumanSeqs: number[]
  pendingHumanMessages: DshMessage[]
  roundSpans: Map<number, StepSpan>
  roundMessages: Map<number, DshMessage[]>
  seenSeqs: Set<number>
}

function boundSummary(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= CONTEXT_SUMMARY_MAX_CHARS) return oneLine
  return `${oneLine.slice(0, CONTEXT_SUMMARY_MAX_CHARS - 1)}…`
}

export function createWorkbenchUserMessage(
  text: string,
  summary: string,
  workbenchKind: 'evict-note' | 'usage-line' | 'compaction-pointer',
): DshUserMessage {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: {
      kind: WORKBENCH_SOURCE_KIND,
      form: 'notice',
      summary: boundSummary(summary),
      workbenchKind,
    },
  }
}

export function isWorkbenchMessage(msg: DshMessage | null | undefined): boolean {
  return Boolean(msg && msg.source && msg.source.kind === WORKBENCH_SOURCE_KIND)
}

function isWorkbenchEvictNoteMessage(msg: DshMessage | null | undefined): boolean {
  if (!msg) return false
  if (msg.source?.kind === WORKBENCH_SOURCE_KIND && msg.source.workbenchKind === 'evict-note') {
    return true
  }
  if (msg.role === 'user') {
    const txt = extractMessageText(msg)
    if (txt.startsWith('[WORKBENCH NOTE ')) return true
  }
  return false
}

function isWorkbenchUsageMessage(msg: DshMessage | null | undefined): boolean {
  if (!msg) return false
  if (
    msg.source?.kind === WORKBENCH_SOURCE_KIND &&
    (msg.source.workbenchKind === 'usage-line' || msg.source.workbenchKind === 'compaction-pointer')
  ) {
    return true
  }
  if (msg.role === 'user') {
    const txt = extractMessageText(msg)
    if (txt.startsWith('[Workbench | ') || txt.startsWith('[Workbench #s') || txt.startsWith('[Workbench Archive]')) {
      return true
    }
  }
  return false
}

function extractEventMessage(session: DshSessionLike | undefined, event: DshSessionEvent): DshMessage | null {
  if (session?.deriveEventMessage) {
    try {
      const derived = session.deriveEventMessage(event)
      if (derived) return derived
    } catch {
      // fall through to structural extraction
    }
  }
  const data = event.data
  if (!data || typeof data !== 'object') return null
  if (event.type === 'user/message') {
    if (typeof (data as { role?: unknown }).role === 'string') {
      return data as unknown as DshMessage
    }
    const nested = (data as { message?: DshMessage }).message
    return nested && typeof nested === 'object' ? nested : null
  }
  if (
    event.type === 'assistant/message' ||
    event.type === 'tool/result' ||
    event.type === 'system/message' ||
    event.type === 'developer/message'
  ) {
    const nested = (data as { message?: DshMessage }).message
    return nested && typeof nested === 'object' ? nested : null
  }
  return null
}

/**
 * Step-granularity grouping for standalone (non-DSH-session) message arrays:
 * - Leading human messages form #s0; each assistant message and its tool results form #s1, #s2, ... .
 * - Follow-up human `user` messages (after at least one assistant step) attach to the start of the
 *   immediately following step so multi-turn ranges remain contiguous.
 */
export function groupMessagesIntoRounds(messages: DshMessage[]): GroupedRound[] {
  const nonSystem = messages.filter(m => m.role !== 'system' && !isWorkbenchMessage(m))
  if (nonSystem.length === 0) return []

  const groups: GroupedRound[] = []
  let pendingFollowupUsers: DshMessage[] = []
  let current: DshMessage[] = []
  let sawAssistant = false
  let nextRound = 1

  const flushCurrent = () => {
    if (current.length === 0) return
    groups.push({
      round: nextRound++,
      messages: current,
      tokens: current.reduce((sum, m) => sum + estimateMessageTokens(m), 0),
    })
    current = []
  }

  for (const msg of nonSystem) {
    if (isWorkbenchEvictNoteMessage(msg)) {
      continue
    }
    if (msg.role === 'user') {
      if (!sawAssistant) {
        let initial = groups.find(g => g.round === 0)
        if (!initial) { initial = { round: 0, messages: [], tokens: 0 }; groups.push(initial) }
        initial.messages.push(msg)
        initial.tokens += estimateMessageTokens(msg)
        continue
      }
      flushCurrent()
      pendingFollowupUsers.push(msg)
      continue
    }
    if (msg.role === 'assistant') {
      sawAssistant = true
      flushCurrent()
      current = [...pendingFollowupUsers, msg]
      pendingFollowupUsers = []
      continue
    }
    if (msg.role === 'tool') {
      if (current.length > 0) {
        current.push(msg)
      } else {
        current = [...pendingFollowupUsers, msg]
        pendingFollowupUsers = []
      }
      continue
    }
    if (current.length > 0) {
      current.push(msg)
    }
  }

  flushCurrent()
  return groups
}

function formatRoundForArchive(round: number, messages: DshMessage[]): string {
  const sections: string[] = [`=== Step #s${round} ===`]
  for (const msg of messages) {
    const header = msg.name ? `[${msg.role}:${msg.name}]` : `[${msg.role}]`
    const body = extractMessageText(msg)
    sections.push(`${header}\n${body}`)
    if (msg.tool_calls && msg.tool_calls.length > 0) {
      sections.push(`[tool_calls]\n${JSON.stringify(msg.tool_calls, null, 2)}`)
    }
  }
  return sections.join('\n\n')
}

function parseLineRange(linesSpec?: string): { start?: number; end?: number } | { error: string } {
  if (!linesSpec || !linesSpec.trim()) return {}
  const trimmed = linesSpec.trim().replace(/^L/i, '')
  const single = /^(\d+)$/.exec(trimmed)
  if (single) {
    const n = Number(single[1])
    if (n < 1) return { error: 'Line number must be >= 1.' }
    return { start: n, end: n }
  }
  const range = /^(\d+)\s*[-:]\s*(\d+)$/.exec(trimmed)
  if (range) {
    const start = Number(range[1])
    const end = Number(range[2])
    if (start < 1 || end < start) {
      return { error: `Invalid line range "${linesSpec}". Expected start >= 1 and end >= start.` }
    }
    return { start, end }
  }
  return { error: `Could not parse lines "${linesSpec}". Use "10-45" or "12".` }
}

function formatRoundRanges(rounds: number[]): string {
  if (rounds.length === 0) return 'none'
  const sorted = [...rounds].sort((a, b) => a - b)
  const ranges: string[] = []
  let start = sorted[0]
  let prev = sorted[0]
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === prev + 1) {
      prev = sorted[i]
    } else {
      ranges.push(start === prev ? `#s${start}` : `#s${start}–#s${prev}`)
      start = sorted[i]
      prev = sorted[i]
    }
  }
  ranges.push(start === prev ? `#s${start}` : `#s${start}–#s${prev}`)
  return ranges.join(', ')
}

function extractSystemText(system: DshGenerateOptions['system'], messages: DshMessage[]): string {
  const parts: string[] = []
  if (typeof system === 'string' && system) {
    parts.push(system)
  } else if (Array.isArray(system)) {
    const joined = system.map(b => b.text || '').join('\n')
    if (joined) parts.push(joined)
  }
  for (const msg of messages) {
    if (msg.role === 'system') {
      const txt = extractMessageText(msg)
      if (txt) parts.push(txt)
    }
  }
  return parts.join('\n')
}

export class WorkbenchEngine {
  readonly config: WorkbenchConfig
  readonly store: SidecarArchiveStore
  readonly pricing: PricingBook
  private readonly sessions = new Map<string, WorkbenchSessionState>()
  private readonly liveSessions = new Map<string, DshSessionLike>()
  private readonly trackers = new Map<string, SessionTracker>()
  private readonly routedModels = new Map<string, { model?: string; provider?: string }>()
  private activeSessionId = 'default'

  constructor(partialConfig: Partial<WorkbenchConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...partialConfig }
    this.store = new SidecarArchiveStore(this.config.dataDir)
    this.pricing = new PricingBook(this.config.dataDir, { enableOnlinePricing: this.config.enableOnlinePricing })
  }

  setActiveSession(sessionId: string, dshSession?: DshSessionLike): void {
    if (sessionId && sessionId.trim()) {
      this.activeSessionId = sessionId.trim()
      if (dshSession) {
        this.liveSessions.set(this.activeSessionId, dshSession)
      }
    }
  }

  getActiveSessionId(): string {
    return this.activeSessionId
  }

  private getOrCreateTracker(sessionId: string): SessionTracker {
    let tracker = this.trackers.get(sessionId)
    if (!tracker) {
      const state = this.getOrCreateSession(sessionId)
      const roundNums = Object.keys(state.rounds).map(Number)
      const maxRound = roundNums.length > 0 ? Math.max(...roundNums) : 0
      const roundSpans = new Map<number, StepSpan>()
      for (const r of roundNums) {
        const rec = state.rounds[r]
        if (rec.seqs && rec.seqs.length > 0) {
          roundSpans.set(r, {
            seqs: [...rec.seqs],
            startSeq: rec.startSeq ?? rec.seqs[0],
            endSeq: rec.endSeq ?? rec.seqs[rec.seqs.length - 1],
            turn: rec.turn,
            step: rec.step,
          })
        } else if (rec.startSeq !== undefined && rec.endSeq !== undefined) {
          const seqs: number[] = []
          for (let q = rec.startSeq; q <= rec.endSeq; q++) seqs.push(q)
          roundSpans.set(r, {
            seqs,
            startSeq: rec.startSeq,
            endSeq: rec.endSeq,
            turn: rec.turn,
            step: rec.step,
          })
        }
      }
      tracker = {
        currentTurn: 0,
        currentStepInTurn: 0,
        currentRound: maxRound,
        inProgressRound: null,
        hasCompletedAnyStep: maxRound > 0,
        pendingHumanSeqs: [],
        pendingHumanMessages: [],
        roundSpans,
        roundMessages: new Map(),
        seenSeqs: new Set(),
      }
      this.trackers.set(sessionId, tracker)
    }
    return tracker
  }

  /** Lazily catch up tracker from a live/resumed DSH session log (idempotent per seq). */
  syncFromSession(session: DshSessionLike | undefined): void {
    if (!session?.id) return
    this.setActiveSession(String(session.id), session)
    const events = session.snapshotEvents
      ? session.snapshotEvents()
      : session.events
        ? [...session.events()]
        : []
    if (events.length === 0) return
    const state = this.getOrCreateSession(String(session.id))
    const lastTracked = state.lastTrackedSeq ?? -1
    for (const ev of events) {
      if (typeof ev.seq === 'number' && ev.seq > lastTracked) {
        this.acceptSessionEvent(session, ev)
      }
    }
  }

  private persistRoundFromTracker(sessionId: string, round: number, tracker: SessionTracker): void {
    const state = this.getOrCreateSession(sessionId)
    const span = tracker.roundSpans.get(round)
    const msgs = tracker.roundMessages.get(round) ?? []
    if (!span) return

    const existing = state.rounds[round]
    const nowIso = new Date().toISOString()
    const archiveText = msgs.length > 0
      ? formatRoundForArchive(round, msgs)
      : `=== Step #s${round} ===\n(seqs: ${span.seqs.join(', ')})`
    const { archiveFile, lineCount } = this.store.writeRoundArchive(sessionId, round, archiveText)
    const tokens = msgs.length > 0
      ? msgs.reduce((sum, m) => sum + estimateMessageTokens(m), 0)
      : existing?.tokens ?? 0
    const previewSource = msgs.find(m => extractMessageText(m).trim().length > 0) ?? msgs[0]
    const preview = previewSource
      ? extractMessageText(previewSource).replace(/\s+/g, ' ').trim().slice(0, 96) || '(empty)'
      : existing?.preview || '(step)'

    state.rounds[round] = {
      round,
      createdAt: existing?.createdAt || nowIso,
      messageCount: msgs.length || span.seqs.length,
      tokens,
      roleSummary: msgs.length > 0 ? msgs.map(m => m.role).join('→') : existing?.roleSummary || 'assistant',
      archiveFile,
      lineCount,
      preview,
      seqs: [...span.seqs],
      startSeq: span.startSeq,
      endSeq: span.endSeq,
      turn: span.turn,
      step: span.step,
      compacted: existing?.compacted,
    }
    state.updatedAt = nowIso
    this.store.saveState(state)
  }

  /** Tracks DSH native session events at step granularity + detects 95% fallback compaction. */
  acceptSessionEvent(session: DshSessionLike | undefined, event: DshSessionEvent | undefined): void {
    if (!session?.id) return
    const sessionId = String(session.id)
    this.setActiveSession(sessionId, session)
    if (!event || typeof event.seq !== 'number') return

    const tracker = this.getOrCreateTracker(sessionId)
    if (tracker.seenSeqs.has(event.seq)) return
    tracker.seenSeqs.add(event.seq)

    const state = this.getOrCreateSession(sessionId)
    if (state.lastTrackedSeq === undefined || event.seq > state.lastTrackedSeq) {
      state.lastTrackedSeq = event.seq
    }

    if (event.type === 'request/context') {
      const model = typeof event.data?.model === 'string' ? event.data.model : undefined
      const provider = typeof event.data?.provider === 'string' ? event.data.provider : undefined
      if (model || provider) {
        this.routedModels.set(sessionId, { model, provider })
      }
      return
    }

    if (event.type === 'turn/start') {
      const t = Number(event.data?.turn)
      tracker.currentTurn = Number.isFinite(t) && t > 0 ? t : tracker.currentTurn + 1
      tracker.currentStepInTurn = 0
      return
    }

    if (event.type === 'step/start') {
      const s = Number(event.data?.step)
      tracker.currentStepInTurn = Number.isFinite(s) && s > 0 ? s : tracker.currentStepInTurn + 1
      return
    }

    if (event.type === 'step/end' || event.type === 'turn/end') {
      tracker.inProgressRound = null
      return
    }

    // Handle external (non-workbench) surface replacement — e.g. DSH 95% fallback compaction
    if (
      event.type === 'user/message' &&
      event.surfaceOp &&
      event.surfaceOp !== 'append'
    ) {
      const msg = extractEventMessage(session, event)
      if (!isWorkbenchMessage(msg)) {
        this.recordExternalCompaction(state, event, msg)
      }
      return
    }

    if (event.surfaceOp !== 'append') return

    const msg = extractEventMessage(session, event)

    if (event.type === 'user/message') {
      if (isWorkbenchMessage(msg)) return
      if (tracker.currentTurn === 0) {
        tracker.currentTurn = tracker.hasCompletedAnyStep ? 2 : 1
      } else if (tracker.hasCompletedAnyStep && tracker.inProgressRound === null && tracker.pendingHumanSeqs.length === 0 && tracker.currentStepInTurn === 0) {
        // Fallback when host doesn't emit turn/start between human messages
        tracker.currentTurn++
      }
      if (!tracker.hasCompletedAnyStep) {
        const span = tracker.roundSpans.get(0)
        const seqs = [...(span?.seqs ?? []), event.seq]
        tracker.roundSpans.set(0, { seqs, startSeq: seqs[0], endSeq: event.seq, turn: tracker.currentTurn || undefined })
        const messages = tracker.roundMessages.get(0) ?? []
        if (msg) messages.push(msg)
        tracker.roundMessages.set(0, messages)
        this.persistRoundFromTracker(sessionId, 0, tracker)
        return
      }
      tracker.pendingHumanSeqs.push(event.seq)
      if (msg) tracker.pendingHumanMessages.push(msg)
      return
    }

    if (event.type === 'assistant/message') {
      const nextRound = ++tracker.currentRound
      tracker.hasCompletedAnyStep = true
      tracker.inProgressRound = nextRound

      const seqs = [...tracker.pendingHumanSeqs, event.seq]
      const msgs: DshMessage[] = [...tracker.pendingHumanMessages]
      if (msg) msgs.push(msg)
      tracker.pendingHumanSeqs = []
      tracker.pendingHumanMessages = []

      tracker.roundSpans.set(nextRound, {
        seqs,
        startSeq: seqs[0],
        endSeq: seqs[seqs.length - 1],
        turn: tracker.currentTurn || undefined,
        step: tracker.currentStepInTurn || undefined,
      })
      tracker.roundMessages.set(nextRound, msgs)
      this.persistRoundFromTracker(sessionId, nextRound, tracker)

      // Capture canonical DSH assistant/message usage & routed model if present
      const rawUsage = (event.data as { usage?: Record<string, unknown> } | undefined)?.usage
      const msgSource = (msg?.source as { model?: string; provider?: string } | undefined)
      if (msgSource?.model || msgSource?.provider) {
        this.routedModels.set(sessionId, {
          model: msgSource.model ?? this.routedModels.get(sessionId)?.model,
          provider: msgSource.provider ?? this.routedModels.get(sessionId)?.provider,
        })
      }
      if (rawUsage && typeof rawUsage === 'object') {
        // Match snapshot by step index when available (supports backfilling historical sessions on replay),
        // falling back to the latest snapshot if it has not yet received API usage from llm/stream.
        const byStep = state.snapshots.find(s => s.turn === nextRound)
        if (byStep) {
          if (!byStep.usage || byStep.usage.source !== 'api') {
            this.recordLlmUsage(sessionId, rawUsage, msgSource?.model, msgSource?.provider, byStep.turn)
          }
        } else {
          const latest = state.snapshots[state.snapshots.length - 1]
          if (latest && (!latest.usage || latest.usage.source !== 'api')) {
            this.recordLlmUsage(sessionId, rawUsage, msgSource?.model, msgSource?.provider, latest.turn)
          }
        }
      }
      return
    }

    if (event.type === 'tool/result') {
      if (tracker.currentRound === 0) {
        const nextRound = ++tracker.currentRound
        tracker.hasCompletedAnyStep = true
        tracker.inProgressRound = nextRound
        tracker.roundSpans.set(nextRound, {
          seqs: [event.seq],
          startSeq: event.seq,
          endSeq: event.seq,
          turn: tracker.currentTurn || undefined,
          step: tracker.currentStepInTurn || undefined,
        })
        tracker.roundMessages.set(nextRound, msg ? [msg] : [])
        this.persistRoundFromTracker(sessionId, nextRound, tracker)
        return
      }
      const r = tracker.currentRound
      const span = tracker.roundSpans.get(r)
      if (span) {
        if (!span.seqs.includes(event.seq)) span.seqs.push(event.seq)
        span.startSeq = Math.min(span.startSeq, event.seq)
        span.endSeq = Math.max(span.endSeq, event.seq)
      }
      const msgs = tracker.roundMessages.get(r) ?? []
      if (msg) msgs.push(msg)
      tracker.roundMessages.set(r, msgs)
      this.persistRoundFromTracker(sessionId, r, tracker)
    }
  }

  private recordExternalCompaction(
    state: WorkbenchSessionState,
    event: DshSessionEvent,
    summaryMsg: DshMessage | null,
  ): void {
    const shadowed = new Set<number>()
    if (Array.isArray(event.sourceEventSeqs) && event.sourceEventSeqs.length > 0) {
      for (const s of event.sourceEventSeqs) shadowed.add(s)
    } else if (event.surfaceOp && event.surfaceOp !== 'append') {
      for (let q = event.surfaceOp.startSeq; q <= event.surfaceOp.endSeq; q++) shadowed.add(q)
    }
    if (shadowed.size === 0) return

    let compactedOriginalSum = 0
    let maxCompactedRound = state.compactionPointer?.compactedThroughRound ?? 0
    let anyAffected = false

    // 1. Mark eviction notes whose noteSeq was shadowed by compaction (allows old notes to be compacted!)
    const evictedRoundsAlreadyCounted = new Set<number>()
    for (const ev of state.evictions) {
      if (ev.mergedInto) continue
      if (ev.compacted) {
        for (let r = ev.fromRound; r <= ev.toRound; r++) evictedRoundsAlreadyCounted.add(r)
        continue
      }
      const noteShadowed =
        (ev.noteSeq !== undefined && shadowed.has(ev.noteSeq)) ||
        Array.from({ length: ev.toRound - ev.fromRound + 1 }, (_, i) => ev.fromRound + i).some(r => {
          const rec = state.rounds[r]
          return rec?.seqs?.some(s => shadowed.has(s)) ?? false
        })
      if (noteShadowed) {
        ev.compacted = true
        anyAffected = true
        compactedOriginalSum += ev.originalTokens
        maxCompactedRound = Math.max(maxCompactedRound, ev.toRound)
        for (let r = ev.fromRound; r <= ev.toRound; r++) {
          evictedRoundsAlreadyCounted.add(r)
          if (state.rounds[r]) state.rounds[r].compacted = true
        }
      }
    }

    // 2. Mark active (non-evicted) rounds whose seqs were shadowed by compaction
    for (const rec of Object.values(state.rounds)) {
      if (rec.compacted || evictedRoundsAlreadyCounted.has(rec.round)) continue
      const isShadowed = rec.seqs
        ? rec.seqs.some(s => shadowed.has(s))
        : rec.startSeq !== undefined && rec.endSeq !== undefined
          ? Array.from(shadowed).some(s => s >= rec.startSeq! && s <= rec.endSeq!)
          : false
      if (isShadowed) {
        rec.compacted = true
        anyAffected = true
        compactedOriginalSum += rec.tokens
        maxCompactedRound = Math.max(maxCompactedRound, rec.round)
      }
    }

    if (!anyAffected) return

    const summaryTokens = summaryMsg ? estimateMessageTokens(summaryMsg) : 0
    state.compactedTokensShadowed = (state.compactedTokensShadowed ?? 0) + Math.max(0, compactedOriginalSum - summaryTokens)
    state.stats.compactCount = (state.stats.compactCount ?? 0) + 1
    const nowIso = new Date().toISOString()
    state.compactionPointer = {
      compactedThroughRound: maxCompactedRound,
      compactedAt: nowIso,
      pendingNotice: true,
    }
    state.updatedAt = nowIso
    this.store.saveState(state)
  }

  getOrCreateSession(sessionId: string): WorkbenchSessionState {
    const id = sessionId || this.activeSessionId || 'default'
    let state = this.sessions.get(id)
    if (!state) {
      const loaded = this.store.loadState(id)
      if (loaded) {
        state = loaded
        this.pruneZeroUsageRetrySnapshots(state)
      } else {
        const now = new Date().toISOString()
        state = {
          sessionId: id,
          createdAt: now,
          updatedAt: now,
          rounds: {},
          evictions: [],
          pins: [],
          retrievals: [],
          snapshots: [],
          stats: {
            evictCount: 0,
            evictRejectedCount: 0,
            evictTokensSaved: 0,
            pinCount: 0,
            unpinCount: 0,
            retrieveCount: 0,
            compactCount: 0,
            totalModelCalls: 0,
          },
        }
      }
      this.sessions.set(id, state)
    }
    return state
  }

  listSessions(): WorkbenchSessionState[] {
    const ids = new Set<string>([...this.sessions.keys(), ...this.store.listSessionIds()])
    return [...ids]
      .map(id => this.getOrCreateSession(id))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  private getLatestRoundNumber(state: WorkbenchSessionState): number {
    const nums = Object.keys(state.rounds).map(Number)
    return nums.length > 0 ? Math.max(...nums) : 0
  }

  private isRoundEvicted(state: WorkbenchSessionState, round: number): boolean {
    return state.evictions.some(e => !e.compacted && !e.mergedInto && round >= e.fromRound && round <= e.toRound)
  }

  private getActiveOnDeskRounds(state: WorkbenchSessionState): RoundRecord[] {
    return Object.values(state.rounds)
      .filter(rec => !rec.compacted && !this.isRoundEvicted(state, rec.round))
      .sort((a, b) => a.round - b.round)
  }

  getLargestActiveRounds(state: WorkbenchSessionState, limit = 3): Array<{ round: number; tokens: number; preview: string }> {
    return this.getActiveOnDeskRounds(state)
      .sort((a, b) => b.tokens - a.tokens)
      .slice(0, limit)
      .map(rec => ({ round: rec.round, tokens: rec.tokens, preview: rec.preview }))
  }

  evict(input: EvictInput): EvictResult {
    const liveSession = input.dshSession || this.liveSessions.get(input.sessionId)
    if (liveSession) {
      this.syncFromSession(liveSession)
    }

    const state = this.getOrCreateSession(input.sessionId)
    const tracker = this.trackers.get(state.sessionId)
    const fromRound = Math.floor(input.from_round)
    const toRound = Math.floor(input.to_round)
    const latestRound = this.getLatestRoundNumber(state)
    const protectedActiveRound = tracker?.inProgressRound ?? (latestRound > 0 ? latestRound : null)

    if (!Number.isFinite(fromRound) || !Number.isFinite(toRound) || fromRound < 0 || toRound < fromRound) {
      state.stats.evictRejectedCount++
      this.store.saveState(state)
      return {
        ok: false,
        message: `Invalid step range [${input.from_round}, ${input.to_round}]. Expected 0 <= from_round <= to_round.`,
        largestRounds: this.getLargestActiveRounds(state),
      }
    }

    if (protectedActiveRound !== null && toRound >= protectedActiveRound) {
      state.stats.evictRejectedCount++
      this.store.saveState(state)
      return {
        ok: false,
        message: `Cannot evict current active step #s${protectedActiveRound}. Evict completed steps up to #s${Math.max(0, protectedActiveRound - 1)}.`,
        largestRounds: this.getLargestActiveRounds(state),
      }
    }

    const overlapping = state.evictions.filter(e => !e.compacted && !e.mergedInto && !(toRound < e.fromRound || fromRound > e.toRound))
    const partial = overlapping.filter(e => e.fromRound < fromRound || e.toRound > toRound)
    if (partial.length > 0) {
      // Expand transitively so the suggestion does not partially overlap another active note.
      let lo = fromRound, hi = toRound
      let changed = true
      while (changed) {
        changed = false
        for (const e of state.evictions.filter(e => !e.compacted && !e.mergedInto)) {
          if (!(hi < e.fromRound || lo > e.toRound) && (e.fromRound < lo || e.toRound > hi)) {
            lo = Math.min(lo, e.fromRound); hi = Math.max(hi, e.toRound); changed = true
          }
        }
      }
      state.stats.evictRejectedCount++
      this.store.saveState(state)
      const e = partial[0]
      return {
        ok: false,
        message: `Range #s${fromRound}–#s${toRound} partially overlaps ${e.id} (#s${e.fromRound}–#s${e.toRound}). Expand your range to #s${lo}–#s${hi} to merge the notes cleanly.`,
        largestRounds: this.getLargestActiveRounds(state),
      }
    }

    let deskReplacedTokens = overlapping.reduce((sum, e) => sum + e.noteTokens, 0)
    let originalTokens = 0
    const archiveFiles: string[] = []
    let minSeq: number | undefined
    let maxSeq: number | undefined
    const fallbackSeqs: number[] = []

    for (let r = fromRound; r <= toRound; r++) {
      const rec = state.rounds[r]
      if (!rec) {
        state.stats.evictRejectedCount++
        this.store.saveState(state)
        return {
          ok: false,
          message: `Step #s${r} does not exist in archived history (latest archived step: #s${latestRound}).`,
          largestRounds: this.getLargestActiveRounds(state),
        }
      }
      if (rec.compacted) {
        state.stats.evictRejectedCount++
        this.store.saveState(state)
        return {
          ok: false,
          message: `Step #s${r} was already compacted by fallback compaction (original still archived in ${rec.archiveFile}).`,
          largestRounds: this.getLargestActiveRounds(state),
        }
      }
      originalTokens += rec.tokens
      archiveFiles.push(rec.archiveFile)
      if (overlapping.some(e => r >= e.fromRound && r <= e.toRound)) continue
      deskReplacedTokens += rec.tokens
      const span = tracker?.roundSpans.get(r)
      const seqs = span?.seqs ?? rec.seqs
      const sSeq = rec.startSeq ?? span?.startSeq ?? seqs?.[0]
      const eSeq = rec.endSeq ?? span?.endSeq ?? seqs?.[seqs.length - 1]
      if (sSeq !== undefined) minSeq = minSeq === undefined ? sSeq : Math.min(minSeq, sSeq)
      if (eSeq !== undefined) maxSeq = maxSeq === undefined ? eSeq : Math.max(maxSeq, eSeq)
      if (seqs && seqs.length > 0) {
        for (const q of seqs) fallbackSeqs.push(q)
      } else if (sSeq !== undefined && eSeq !== undefined) {
        for (let q = sSeq; q <= eSeq; q++) fallbackSeqs.push(q)
      }
    }

    for (const ev of overlapping) {
      if (ev.noteSeq === undefined && liveSession?.append) {
        return { ok: false, message: `Refused: active note ${ev.id} has no surface sequence; cannot safely consolidate it.` }
      }
      if (ev.noteSeq !== undefined) fallbackSeqs.push(ev.noteSeq)
    }
    if (liveSession?.surface && Array.isArray(liveSession.surface.nodes) && fallbackSeqs.length > 0) {
      const nodes = liveSession.surface.nodes
      const indices = fallbackSeqs.map(q => nodes.indexOf(q))
      if (indices.some(i => i < 0)) {
        return { ok: false, message: `Refused: some steps or notes in #s${fromRound}–#s${toRound} are no longer on the live surface.` }
      }
      const start = Math.min(...indices), end = Math.max(...indices)
      const selected = new Set(fallbackSeqs)
      // Other active rounds and notes must never be swept into the replacement.
      const foreign = Object.values(state.rounds).filter(rec => !rec.compacted && !this.isRoundEvicted(state, rec.round) && (rec.round < fromRound || rec.round > toRound)).flatMap(rec => rec.seqs ?? [])
        .concat(state.evictions.filter(e => !e.compacted && !e.mergedInto && !overlapping.includes(e)).flatMap(e => e.noteSeq === undefined ? [] : [e.noteSeq]))
      if (foreign.some(q => !selected.has(q) && nodes.indexOf(q) >= start && nodes.indexOf(q) <= end)) {
        return { ok: false, message: `Refused: range #s${fromRound}–#s${toRound} is not contiguous on the live surface.` }
      }
      minSeq = nodes[start]; maxSeq = nodes[end]
    } else if (overlapping.length > 0 && fallbackSeqs.length > 0) {
      minSeq = Math.min(...fallbackSeqs); maxSeq = Math.max(...fallbackSeqs)
    }

    let tokensAfterEvict = 0
    for (const rec of this.getActiveOnDeskRounds(state)) {
      if (rec.round > toRound) {
        tokensAfterEvict += rec.tokens
      }
    }

    const title = (input.title || `Steps #s${fromRound}-${toRound}`).trim()
    const note = (input.note || '').trim()
    if (!note) {
      state.stats.evictRejectedCount++
      this.store.saveState(state)
      return {
        ok: false,
        message: 'Refused: note cannot be empty. Summarize conclusions, exact paths/values, and ruled-out leads.',
      }
    }

    const noteId = `ev-${state.evictions.length + 1}`
    const nowIso = new Date().toISOString()
    const renderedNote = this.formatEvictNoteBlock({
      id: noteId,
      fromRound,
      toRound,
      title,
      note,
      originalTokens,
      noteTokens: 0,
      evictedAt: nowIso,
      evictedAtRound: latestRound,
      archiveFiles,
      estimatedCacheRecomputeTokens: 0,
    })
    const noteTokens = estimateTokens(renderedNote)

    // Apply native DSH surfaceOp replace when running inside a live DSH session
    let surfaceApplied = false
    let noteSeq: number | undefined

    if (liveSession?.append && minSeq !== undefined && maxSeq !== undefined) {
      let sourceEventSeqs: number[]
      if (liveSession.surface && Array.isArray(liveSession.surface.nodes)) {
        const nodes = liveSession.surface.nodes
        const startIdx = nodes.indexOf(minSeq)
        const endIdx = nodes.indexOf(maxSeq)
        if (startIdx === -1 || endIdx === -1 || startIdx > endIdx) {
          state.stats.evictRejectedCount++
          this.store.saveState(state)
          return {
            ok: false,
            message: `Refused: steps #s${fromRound}–#s${toRound} (seqs ${minSeq}–${maxSeq}) are no longer contiguous on the live session surface.`,
            largestRounds: this.getLargestActiveRounds(state),
          }
        }
        // Protect system/message at node 0
        if (startIdx === 0 && liveSession.eventAt?.(nodes[0])?.type === 'system/message') {
          state.stats.evictRejectedCount++
          this.store.saveState(state)
          return {
            ok: false,
            message: 'Refused: eviction range cannot include the protected system prompt at surface node 0.',
            largestRounds: this.getLargestActiveRounds(state),
          }
        }
        // Tool-pair boundary safety: never cut in the middle of assistant tool calls / tool results
        if (liveSession.eventAt?.(nodes[startIdx])?.type === 'tool/result') {
          state.stats.evictRejectedCount++
          this.store.saveState(state)
          return {
            ok: false,
            message: `Refused: start boundary #s${fromRound} begins inside a tool/result pair.`,
            largestRounds: this.getLargestActiveRounds(state),
          }
        }
        if (endIdx + 1 < nodes.length && liveSession.eventAt?.(nodes[endIdx + 1])?.type === 'tool/result') {
          state.stats.evictRejectedCount++
          this.store.saveState(state)
          return {
            ok: false,
            message: `Refused: end boundary #s${toRound} would split an assistant tool call from its tool/result.`,
            largestRounds: this.getLargestActiveRounds(state),
          }
        }
        sourceEventSeqs = nodes.slice(startIdx, endIdx + 1)
      } else {
        sourceEventSeqs = [...new Set(fallbackSeqs)].sort((a, b) => a - b)
      }

      const noteMessage = createWorkbenchUserMessage(
        renderedNote,
        `工作台便条 ${noteId}（#s${fromRound}–#s${toRound}）：${title}`,
        'evict-note',
      )

      try {
        const appended = liveSession.append('user/message', noteMessage, {
          surfaceOp: { op: 'replace', startSeq: minSeq, endSeq: maxSeq },
          sourceEventSeqs,
        })
        surfaceApplied = true
        if (appended && typeof appended.seq === 'number') {
          noteSeq = appended.seq
        }
      } catch (err) {
        state.stats.evictRejectedCount++
        this.store.saveState(state)
        return {
          ok: false,
          message: `Failed to commit eviction to DSH session surface: ${err instanceof Error ? err.message : String(err)}`,
          largestRounds: this.getLargestActiveRounds(state),
        }
      }
    }

    const evictNote: EvictNote = {
      id: noteId,
      fromRound,
      toRound,
      title,
      note,
      originalTokens,
      noteTokens,
      evictedAt: nowIso,
      evictedAtRound: latestRound,
      archiveFiles,
      estimatedCacheRecomputeTokens: tokensAfterEvict,
      surfaceApplied,
      noteSeq,
    }

    for (const ev of overlapping) ev.mergedInto = noteId
    state.evictions.push(evictNote)
    state.stats.evictCount++
    state.stats.evictTokensSaved += Math.max(0, deskReplacedTokens - noteTokens)
    state.updatedAt = nowIso
    this.store.saveState(state)

    const mergedCount = overlapping.length
    const netDelta = noteTokens - deskReplacedTokens
    const deltaStr = netDelta <= 0 ? `saved ${-netDelta}` : `+${netDelta}`
    return {
      ok: true,
      message: mergedCount > 0
        ? `Evicted #s${fromRound}–#s${toRound} as ${noteId} ("${title}"), merged ${mergedCount} prior note(s): ${deskReplacedTokens} -> ${noteTokens} tok (${deltaStr} tok/step; cache reset ~${tokensAfterEvict} tok; archive: ${archiveFiles.join(', ')}).`
        : `Evicted #s${fromRound}–#s${toRound} as ${noteId} ("${title}"): ${deskReplacedTokens} -> ${noteTokens} tok (${deltaStr} tok/step; cache reset ~${tokensAfterEvict} tok; archive: ${archiveFiles.join(', ')}).`,
      note: evictNote,
      largestRounds: this.getLargestActiveRounds(state),
    }
  }

  pin(input: PinInput): PinResult {
    const liveSession = this.liveSessions.get(input.sessionId)
    if (liveSession) this.syncFromSession(liveSession)

    const state = this.getOrCreateSession(input.sessionId)
    const round = Math.floor(input.round)
    const rec = state.rounds[round]
    if (!rec) {
      return { ok: false, message: `Step #s${round} not found in archive.` }
    }

    const parsed = parseLineRange(input.lines)
    if ('error' in parsed) {
      return { ok: false, message: parsed.error }
    }

    const read = this.store.readRoundLines(state.sessionId, round, parsed.start, parsed.end)
    if (!read) {
      return { ok: false, message: `Archive file for step #s${round} is missing on disk.` }
    }

    const pinId = `pin-${state.stats.pinCount + 1}`
    const label = (input.label || `Step #s${round}${input.lines ? ` L${input.lines}` : ''}`).trim()
    const pinBlock: PinBlock = {
      id: pinId,
      round,
      lines: input.lines?.trim() || undefined,
      label,
      content: read.text,
      tokens: estimateTokens(read.text),
      pinnedAt: new Date().toISOString(),
      archiveFile: read.archiveFile,
    }

    state.pins.push(pinBlock)
    state.stats.pinCount++
    state.updatedAt = pinBlock.pinnedAt
    this.store.saveState(state)

    return {
      ok: true,
      message: `Pinned ${pinId} (${label}, ${pinBlock.tokens} tok, L${read.actualStart}-${read.actualEnd}/${read.totalLines}). Protected from evict and compaction.`,
      pin: pinBlock,
    }
  }

  unpin(input: UnpinInput): UnpinResult {
    const state = this.getOrCreateSession(input.sessionId)
    const idx = state.pins.findIndex(p => p.id === input.pin_id)
    if (idx === -1) {
      const existing = state.pins.map(p => p.id).join(', ') || 'none'
      return { ok: false, message: `Pin "${input.pin_id}" not found. Active pins: ${existing}.` }
    }
    const [removed] = state.pins.splice(idx, 1)
    state.stats.unpinCount++
    state.updatedAt = new Date().toISOString()
    this.store.saveState(state)
    return {
      ok: true,
      message: `Unpinned ${removed.id} (${removed.label}, freed ${removed.tokens} tok from stable prefix).`,
    }
  }

  retrieve(input: RetrieveInput): RetrieveResult {
    const liveSession = this.liveSessions.get(input.sessionId)
    if (liveSession) this.syncFromSession(liveSession)

    const state = this.getOrCreateSession(input.sessionId)
    const round = Math.floor(input.round)
    const read = this.store.readRoundLines(state.sessionId, round, input.start_line, input.end_line)
    if (!read) {
      return { ok: false, message: `Step #s${round} not found in archive.` }
    }

    const tokens = estimateTokens(read.text)
    state.retrievals.push({
      round,
      startLine: read.actualStart,
      endLine: read.actualEnd,
      retrievedAt: new Date().toISOString(),
      tokens,
    })
    state.stats.retrieveCount++
    state.updatedAt = new Date().toISOString()
    this.store.saveState(state)

    return {
      ok: true,
      message: `Retrieved #s${round} (${read.archiveFile}, L${read.actualStart}-${read.actualEnd}/${read.totalLines}, ${tokens} tok).`,
      round,
      archiveFile: read.archiveFile,
      actualStart: read.actualStart,
      actualEnd: read.actualEnd,
      totalLines: read.totalLines,
      content: read.text,
    }
  }

  formatEvictNoteBlock(ev: EvictNote): string {
    return [
      `[WORKBENCH NOTE ${ev.id} | #s${ev.fromRound}–#s${ev.toRound} | ${ev.title}]`,
      ev.note,
      `(archived: ${ev.archiveFiles.join(', ')} | original: ${formatTokensK(ev.originalTokens)} tok | call wb_retrieve(round) to inspect verbatim)`,
    ].join('\n')
  }

  /**
   * Stable prefix section injected into `system-prompt/assemble`.
   * Contains ONLY pinned invariants (never per-step dynamic token counts!) so the
   * system prompt remains byte-identical across steps and preserves prompt cache.
   */
  buildPinnedPrefixBlock(state: WorkbenchSessionState): string {
    if (state.pins.length === 0) return ''
    const parts = [PIN_SECTION_HEADER]
    for (const pin of state.pins) {
      parts.push(`### [${pin.id}] ${pin.label} (#s${pin.round}, ${pin.archiveFile})`)
      parts.push(pin.content)
    }
    return parts.join('\n\n')
  }

  buildDynamicPromptSection(sessionId: string): string {
    const state = this.getOrCreateSession(sessionId)
    return this.buildPinnedPrefixBlock(state)
  }

  /**
   * Builds the compact 1-line tail usage & step-ID notice appended at the tail of each active step
   * (preserving prefix cache while keeping the model aware of step IDs, occupancy, and compaction).
   */
  buildTailUsageMessage(sessionId: string, dshSession?: DshSessionLike, incomingMessages: DshMessage[] = []): DshUserMessage | null {
    const state = this.getOrCreateSession(sessionId)
    const pendingCompaction = state.compactionPointer?.pendingNotice ? state.compactionPointer : undefined
    if (!this.config.showUsageLine && !pendingCompaction) return null

    const now = new Date()
    const cacheLikelyExpired = state.lastModelCallAt
      ? (now.getTime() - new Date(state.lastModelCallAt).getTime()) / 1000 >= this.config.cacheTtlSeconds
      : false

    const nextRound = Math.max(1, this.getLatestRoundNumber(state) + 1)
    const activeRounds = this.getActiveOnDeskRounds(state)
    const activeEvictions = state.evictions.filter(e => !e.compacted && !e.mergedInto)

    let estimatedDeskTokens = 0
    if (dshSession?.deriveMessages) {
      try {
        const derived = dshSession.deriveMessages()
        for (const m of derived) estimatedDeskTokens += estimateMessageTokens(m)
      } catch {
        estimatedDeskTokens = 0
      }
    }
    if (estimatedDeskTokens === 0) {
      const latestSnap = state.snapshots[state.snapshots.length - 1]
      estimatedDeskTokens =
        latestSnap?.deskTokens ??
        activeRounds.reduce((s, r) => s + r.tokens, 0) +
          activeEvictions.reduce((s, e) => s + e.noteTokens, 0) +
          state.pins.reduce((s, p) => s + p.tokens, 0)
    }
    for (const m of incomingMessages) {
      estimatedDeskTokens += estimateMessageTokens(m)
    }

    const contextWindowTokens = this.getSessionContextWindowTokens(sessionId)
    const occupancyRatio =
      contextWindowTokens > 0 ? estimatedDeskTokens / contextWindowTokens : 0
    const pct = Math.round(occupancyRatio * 100)

    const lines: string[] = []
    if (pendingCompaction) {
      lines.push(
        `[Workbench Archive] Earlier steps through #s${pendingCompaction.compactedThroughRound} (and any prior notes in that span) were compacted by 95% fallback; verbatim originals remain on disk (INDEX.md) — call wb_retrieve(round) anytime.`,
      )
      pendingCompaction.pendingNotice = false
      state.updatedAt = now.toISOString()
      this.store.saveState(state)
    }

    if (this.config.showUsageLine) {
      const parts = [
        `[Workbench | next #s${nextRound} | on desk: ${formatRoundRanges(activeRounds.map(r => r.round))}]`,
        `desk ~${formatTokensK(estimatedDeskTokens)} / ${formatTokensK(contextWindowTokens)} (${pct}%)`,
        `evicted: ${activeEvictions.length}`,
        `pins: ${state.pins.length}`,
      ]
      const latestSnap = state.snapshots[state.snapshots.length - 1]
      if (latestSnap?.usage?.source === 'api' && Number.isFinite(latestSnap.usage.cacheHitRate)) {
        parts.push(`last cache hit: ${Math.round(latestSnap.usage.cacheHitRate * 100)}%`)
      }
      if (cacheLikelyExpired) {
        parts.push('cache idle-expired')
      }
      if (occupancyRatio >= this.config.warnThresholdRatio) {
        const largest = this.getLargestActiveRounds(state, 3)
        if (largest.length > 0) {
          parts.push(`largest: ${largest.map(r => `#s${r.round}(${formatTokensK(r.tokens)})`).join(', ')}`)
        }
      }
      lines.push(parts.join(' | '))
    }

    const text = lines.join('\n')
    const summary = `工作台 #s${nextRound} · 占用 ${pct}%`
    return createWorkbenchUserMessage(
      text,
      summary,
      pendingCompaction && !this.config.showUsageLine ? 'compaction-pointer' : 'usage-line',
    )
  }

  /**
   * `agent/pre-step` handler: appends the lightweight tail usage + step-ID notice ONLY on steps
   * that are actually entering a model call (never when a turn is ending with empty inbox & no pending tool/result).
   */
  handlePreStep(payload: DshPreStepPayload, decision: DshPreStepDecision): DshPreStepDecision {
    if (decision.kind !== 'enter') return decision

    const dshSession = payload.agent?.session
    const sessionId = dshSession?.id || payload.agent?.sessionId || this.activeSessionId
    if (dshSession) {
      this.syncFromSession(dshSession)
    }
    if (typeof payload.turn === 'number' && Number.isFinite(payload.turn) && payload.turn > 0) {
      const tracker = this.getOrCreateTracker(String(sessionId))
      if (payload.turn > tracker.currentTurn) {
        tracker.currentTurn = payload.turn
      }
    }

    // Anti-infinite-loop guard: if no messages were claimed, only inject when continuing a tool loop
    // (i.e. the latest surface node is a tool/result waiting for the model's next step).
    let isToolLoopContinuation = false
    if (dshSession?.surface && dshSession.surface.nodes.length > 0 && dshSession.eventAt) {
      const lastSeq = dshSession.surface.nodes[dshSession.surface.nodes.length - 1]
      const lastEvent = dshSession.eventAt(lastSeq)
      isToolLoopContinuation = lastEvent?.type === 'tool/result'
    }

    if (decision.messages.length === 0 && !isToolLoopContinuation) {
      return decision
    }

    const tailMsg = this.buildTailUsageMessage(String(sessionId), dshSession, decision.messages)
    if (!tailMsg) return decision

    return {
      ...decision,
      messages: [...decision.messages, tailMsg],
    }
  }

  /**
   * Pure read-only observer safe for DSH's deep-frozen `llm/stream` options:
   * computes real desk breakdown & counterfactual rawTokens without mutating `options`
   * and without re-numbering already-tracked DSH session steps.
   */
  observeLlmCall(options: DshGenerateOptions, explicitSessionId?: string, skipRoundScan = false): {
    breakdown: DeskBreakdown
    snapshot: TurnSnapshot
  } {
    const sessionId =
      explicitSessionId ||
      options.sessionId ||
      options.session?.id ||
      this.activeSessionId ||
      'default'
    this.setActiveSession(sessionId)

    const liveSession = this.liveSessions.get(sessionId)
    if (liveSession) {
      this.syncFromSession(liveSession)
    }

    const state = this.getOrCreateSession(sessionId)
    const now = new Date()
    const nowIso = now.toISOString()
    const cacheLikelyExpired = state.lastModelCallAt
      ? (now.getTime() - new Date(state.lastModelCallAt).getTime()) / 1000 >= this.config.cacheTtlSeconds
      : false

    const rawMessages = Array.isArray(options.messages) ? options.messages : []

    // Only populate rounds from rawMessages when no live DSH session tracker owns this session
    // and no evictions/compactions have already reshaped the message list.
    if (!skipRoundScan && !liveSession && !this.trackers.has(sessionId) && state.evictions.length === 0) {
      const grouped = groupMessagesIntoRounds(rawMessages)
      for (const grp of grouped) {
        const existing = state.rounds[grp.round]
        if (!existing || existing.messageCount !== grp.messages.length || existing.tokens !== grp.tokens) {
          const archiveText = formatRoundForArchive(grp.round, grp.messages)
          const { archiveFile, lineCount } = this.store.writeRoundArchive(sessionId, grp.round, archiveText)
          const firstText = extractMessageText(grp.messages[0]).replace(/\s+/g, ' ').trim()
          state.rounds[grp.round] = {
            round: grp.round,
            createdAt: existing?.createdAt || nowIso,
            messageCount: grp.messages.length,
            tokens: grp.tokens,
            roleSummary: grp.messages.map(m => m.role).join('→'),
            archiveFile,
            lineCount,
            preview: firstText.slice(0, 96) || '(empty)',
          }
        }
      }
    }

    // Measure actual system prompt & pin tokens without double-counting, and collect 5-bucket step details
    const systemText = extractSystemText(options.system, rawMessages)
    const totalSystemTokens = estimateTokens(systemText)
    const pinBlock = this.buildPinnedPrefixBlock(state)
    const pinTokens = pinBlock ? estimateTokens(pinBlock) : 0
    const pinAlreadyInSystem = pinBlock.length > 0 && systemText.includes(PIN_SECTION_HEADER)
    const systemTokens = pinAlreadyInSystem ? Math.max(0, totalSystemTokens - pinTokens) : totalSystemTokens

    const segments: Record<StepSegmentKey, StepSegmentItem[]> = {
      system: [],
      pin: [],
      dialog: [],
      tool: [],
      note: [],
    }

    // 1. System prompt (with injected pin block cleanly separated out so there is no duplication)
    let cleanSystemText = systemText
    if (pinAlreadyInSystem) {
      if (pinBlock && cleanSystemText.includes(pinBlock)) {
        cleanSystemText = cleanSystemText.replace(pinBlock, '').trim()
      } else {
        const hdrIdx = cleanSystemText.indexOf(PIN_SECTION_HEADER)
        if (hdrIdx >= 0) {
          cleanSystemText = cleanSystemText.slice(0, hdrIdx).trim()
        }
      }
    }
    if (cleanSystemText.trim()) {
      segments.system.push({
        title: '系统提示词',
        subtitle: '固定规则与工具定义',
        tokens: systemTokens,
        content: cleanSystemText.trim(),
      })
    }

    // 2. Pinned invariants (only when actually present in system prompt sent to model)
    if (pinAlreadyInSystem) {
      if (state.pins.length > 0) {
        for (const p of state.pins) {
          segments.pin.push({
            title: p.label,
            subtitle: `来自第 ${p.round} 步${p.lines ? ` · L${p.lines}` : ''}`,
            tag: p.id,
            tokens: p.tokens,
            content: p.content,
          })
        }
      } else if (pinBlock) {
        segments.pin.push({
          title: '常驻固定内容',
          tokens: pinTokens,
          content: pinBlock,
        })
      }
    }

    let activeTurnTokens = 0
    let toolResultTokens = 0
    let noteTokens = 0
    let retrievedTokens = 0
    let usageLineTokens = 0
    let userMsgCount = 0
    let assistantMsgCount = 0
    let toolMsgCount = 0

    for (const msg of rawMessages) {
      if (msg.role === 'system') continue
      const tok = estimateMessageTokens(msg)
      const baseText = extractMessageText(msg)
      const toolCallsFormatted =
        Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0
          ? msg.tool_calls
              .map(rawTc => {
                const tc = rawTc as { name?: string; arguments?: unknown; function?: { name?: string; arguments?: unknown } } | null
                const fn = tc?.function
                const name = fn?.name || tc?.name || 'tool'
                const args = typeof fn?.arguments === 'string' ? fn.arguments : JSON.stringify(fn?.arguments ?? tc?.arguments ?? '')
                return `[调用工具 ${name}]\n${args}`
              })
              .join('\n\n')
          : ''
      const fullContent = [baseText.trim(), toolCallsFormatted.trim()].filter(Boolean).join('\n\n')

      if (isWorkbenchEvictNoteMessage(msg)) {
        noteTokens += tok
        const headerMatch = /^\[WORKBENCH NOTE\s+(ev-\d+)\s*\|\s*([^\]]+)\]/m.exec(fullContent)
        segments.note.push({
          title: headerMatch ? `语义便条 ${headerMatch[1]}` : '工作台语义便条',
          subtitle: headerMatch ? headerMatch[2].trim() : undefined,
          tag: '语义便条',
          tokens: tok,
          content: fullContent,
        })
      } else if (isWorkbenchUsageMessage(msg)) {
        usageLineTokens += tok
        segments.note.push({
          title: '工作台状态行',
          subtitle: '附加在请求末尾的步号与预算提示',
          tag: '状态行',
          tokens: tok,
          content: fullContent,
        })
      } else if (msg.role === 'tool') {
        toolMsgCount++
        if (baseText.includes('Retrieved #s')) {
          retrievedTokens += tok
          const retMatch = /Retrieved #s(\d+)(?:\s*\(([^)]+)\))?/.exec(baseText)
          segments.tool.push({
            title: retMatch ? `取回第 ${retMatch[1]} 步原文` : `取回归档原文 #${toolMsgCount}`,
            subtitle: retMatch?.[2] || (msg.toolCallId ? `call: ${msg.toolCallId}` : undefined),
            tag: '取回原文',
            tokens: tok,
            content: fullContent,
          })
        } else {
          toolResultTokens += tok
          const toolName = msg.name || (msg.source as { toolName?: string } | undefined)?.toolName
          segments.tool.push({
            title: toolName ? `工具输出 · ${toolName}` : `工具输出 #${toolMsgCount}`,
            subtitle: msg.toolCallId ? `call: ${msg.toolCallId}` : undefined,
            tokens: tok,
            content: fullContent || '(空输出)',
          })
        }
      } else {
        activeTurnTokens += tok
        if (msg.role === 'user') {
          userMsgCount++
          const isCompaction = (msg.source as { kind?: string } | undefined)?.kind === 'compaction'
          segments.dialog.push({
            title: isCompaction ? '兜底压缩摘要' : `用户消息 #${userMsgCount}`,
            tag: isCompaction ? '兜底摘要' : '用户',
            tokens: tok,
            content: fullContent || '(空消息)',
          })
        } else {
          assistantMsgCount++
          segments.dialog.push({
            title: `助手回复 #${assistantMsgCount}`,
            tag: '助手',
            tokens: tok,
            content: fullContent || '(空回复)',
          })
        }
      }
    }

    const totalDeskTokens =
      systemTokens +
      (pinAlreadyInSystem ? pinTokens : 0) +
      activeTurnTokens +
      toolResultTokens +
      noteTokens +
      retrievedTokens +
      usageLineTokens

    const activeEvictions = state.evictions.filter(e => !e.compacted && !e.mergedInto)
    const evictionNetSaved = activeEvictions.reduce(
      (sum, e) => sum + Math.max(0, e.originalTokens - e.noteTokens),
      0,
    )
    const rawUnprojectedTokens = totalDeskTokens + evictionNetSaved + (state.compactedTokensShadowed ?? 0)
    const savedTokens = Math.max(0, rawUnprojectedTokens - totalDeskTokens)
    const contextWindowTokens = this.getSessionContextWindowTokens(sessionId)
    const occupancyRatio =
      contextWindowTokens > 0 ? totalDeskTokens / contextWindowTokens : 0

    const breakdown: DeskBreakdown = {
      systemTokens,
      pinTokens: pinAlreadyInSystem ? pinTokens : 0,
      activeTurnTokens,
      toolResultTokens,
      noteTokens,
      retrievedTokens,
      usageLineTokens,
      totalDeskTokens,
      rawUnprojectedTokens,
      savedTokens,
      occupancyRatio,
    }

    state.stats.totalModelCalls++
    state.lastModelCallAt = nowIso
    state.updatedAt = nowIso

    const tracker = this.trackers.get(sessionId)
    let conversationTurn = tracker && tracker.currentTurn > 0 ? tracker.currentTurn : 0
    if (conversationTurn === 0) {
      const humanUsers = rawMessages.filter(
        m => m.role === 'user' && !isWorkbenchMessage(m) && !isWorkbenchEvictNoteMessage(m) && !isWorkbenchUsageMessage(m),
      ).length
      conversationTurn = Math.max(1, humanUsers)
    }

    const routed = this.routedModels.get(sessionId)
    const model = options.model || routed?.model
    const provider = options.provider || (options.model && options.model !== routed?.model ? undefined : routed?.provider)
    if (model || provider) {
      this.routedModels.set(sessionId, { model, provider })
    }

    const prevSnap = state.snapshots[state.snapshots.length - 1]
    const prevBaselinePrompt = prevSnap?.usage?.baselinePromptTokens ?? prevSnap?.rawTokens ?? 0
    const isFirstStep = state.snapshots.length === 0
    const pricing = this.pricing.resolve(model, provider)
    const estCacheRead =
      !isFirstStep && !cacheLikelyExpired && prevSnap
        ? Math.min(totalDeskTokens, prevSnap.deskTokens)
        : 0
    const estUncached = Math.max(0, totalDeskTokens - estCacheRead)
    const estUsage: NormalizedUsage = {
      uncachedInputTokens: estUncached,
      cacheReadTokens: estCacheRead,
      cacheWriteTokens: 0,
      outputTokens: 0,
      totalPromptTokens: totalDeskTokens,
      cacheHitRate: totalDeskTokens > 0 ? estCacheRead / totalDeskTokens : 0,
      source: 'estimated',
    }
    const baselinePromptTokens = Math.max(prevBaselinePrompt, rawUnprojectedTokens)
    const baselineCalc = computeBaselineStepCostCny({
      baselinePromptTokens,
      prevBaselinePromptTokens: prevBaselinePrompt,
      outputTokens: 0,
      cacheLikelyExpired,
      isFirstStep,
      pricing,
      actualUsedCacheWrite: false,
    })

    const stepUsage: StepUsageMetrics = {
      model,
      provider,
      currency: 'CNY',
      pricingLabel: pricing.label,
      pricingSource: pricing.source,
      inputPerMillion: pricing.inputPerMillion,
      cacheReadPerMillion: pricing.cacheReadPerMillion,
      cacheWritePerMillion: pricing.cacheWritePerMillion,
      outputPerMillion: pricing.outputPerMillion,
      uncachedInputTokens: estUsage.uncachedInputTokens,
      cacheReadTokens: estUsage.cacheReadTokens,
      cacheWriteTokens: estUsage.cacheWriteTokens,
      outputTokens: estUsage.outputTokens,
      totalPromptTokens: estUsage.totalPromptTokens,
      cacheHitRate: estUsage.cacheHitRate,
      actualCostCny: computeUsageCostCny(estUsage, pricing),
      baselinePromptTokens,
      baselineCacheReadTokens: baselineCalc.baselineCacheReadTokens,
      baselineCostCny: baselineCalc.baselineCostCny,
      source: 'estimated',
    }

    const snapshot: TurnSnapshot = {
      turn: state.stats.totalModelCalls,
      conversationTurn,
      timestamp: nowIso,
      deskTokens: totalDeskTokens,
      rawTokens: rawUnprojectedTokens,
      evictedRoundsCount: state.evictions.filter(e => !e.mergedInto).reduce((s, e) => s + (e.toRound - e.fromRound + 1), 0),
      pinCount: state.pins.length,
      cacheLikelyExpired,
      breakdown,
      usage: stepUsage,
      action: { kind: 'turn', summary: `Step ${state.stats.totalModelCalls} (${formatTokensK(totalDeskTokens)} desk)` },
    }
    state.snapshots.push(snapshot)
    if (state.snapshots.length > 500) {
      state.snapshots.splice(0, state.snapshots.length - 500)
    }

    this.store.writeStepDetail(sessionId, snapshot.turn, {
      turn: snapshot.turn,
      conversationTurn,
      timestamp: nowIso,
      totalTokens: totalDeskTokens,
      segments,
    })

    this.computeCostSummary(state, false)
    this.store.saveState(state)
    return { breakdown, snapshot }
  }

  /**
   * Returns per-category verbatim content sent to the model on a given step.
   * Falls back gracefully for legacy (pre-v0.1.6) snapshots that have no per-step archive file.
   */
  getStepDetail(sessionId: string, turn: number): StepDetail | null {
    const state = this.getOrCreateSession(sessionId)
    const snap = state.snapshots.find(s => s.turn === turn)
    if (!snap) return null

    const saved = this.store.readStepDetail(sessionId, turn)
    if (saved) return saved

    // Graceful fallback for older sessions recorded before v0.1.6
    const fallbackSegments: Record<StepSegmentKey, StepSegmentItem[]> = {
      system: [],
      pin: [],
      dialog: [],
      tool: [],
      note: [],
    }
    if (snap.breakdown.systemTokens > 0) {
      fallbackSegments.system.push({
        title: '系统提示词（旧版记录未存档原文）',
        tokens: snap.breakdown.systemTokens,
        content: '该步骤记录于 v0.1.6 之前，当时未按步存档完整请求原文。更新后的新对话步骤将展示发给模型的完整系统提示词。',
      })
    }
    if (snap.breakdown.pinTokens > 0 && state.pins.length > 0) {
      for (const p of state.pins) {
        fallbackSegments.pin.push({
          title: p.label,
          subtitle: `来自第 ${p.round} 步${p.lines ? ` · L${p.lines}` : ''}`,
          tag: p.id,
          tokens: p.tokens,
          content: p.content,
        })
      }
    }
    if (snap.breakdown.noteTokens + snap.breakdown.usageLineTokens > 0) {
      for (const ev of state.evictions) {
        if (ev.evictedAtRound < turn && !ev.compacted && !ev.mergedInto) {
          fallbackSegments.note.push({
            title: `语义便条 ${ev.id} · ${ev.title}`,
            subtitle: `第 ${ev.fromRound}–${ev.toRound} 步`,
            tag: '语义便条',
            tokens: ev.noteTokens,
            content: ev.note,
          })
        }
      }
    }
    if (snap.breakdown.activeTurnTokens > 0) {
      fallbackSegments.dialog.push({
        title: '对话内容（旧版记录未存档原文）',
        tokens: snap.breakdown.activeTurnTokens,
        content: '该步骤记录于 v0.1.6 之前，未单独存档每步发给模型的对话消息列表。新跑的对话步骤将逐条展示完整提问与回复。',
      })
    }
    if (snap.breakdown.toolResultTokens + snap.breakdown.retrievedTokens > 0) {
      fallbackSegments.tool.push({
        title: '工具输出（旧版记录未存档原文）',
        tokens: snap.breakdown.toolResultTokens + snap.breakdown.retrievedTokens,
        content: '该步骤记录于 v0.1.6 之前，未单独存档每步发给模型的工具输出明细。新跑的对话步骤将逐条展示完整工具输出与取回原文。',
      })
    }

    return {
      turn: snap.turn,
      conversationTurn: snap.conversationTurn,
      timestamp: snap.timestamp,
      totalTokens: snap.deskTokens,
      fallback: true,
      segments: fallbackSegments,
    }
  }

  /** Collects compact step details for self-contained HTML replay export (truncating very large items). */
  getStepDetailsForReplay(sessionId: string, maxCharsPerItem = 6000): Record<number, StepDetail> {
    const state = this.getOrCreateSession(sessionId)
    const out: Record<number, StepDetail> = {}
    for (const snap of state.snapshots) {
      const detail = this.getStepDetail(sessionId, snap.turn)
      if (!detail) continue
      const trimmed: Record<StepSegmentKey, StepSegmentItem[]> = {
        system: [],
        pin: [],
        dialog: [],
        tool: [],
        note: [],
      }
      for (const key of ['system', 'pin', 'dialog', 'tool', 'note'] as StepSegmentKey[]) {
        trimmed[key] = (detail.segments[key] || []).map(item => ({
          ...item,
          content:
            item.content.length > maxCharsPerItem
              ? `${item.content.slice(0, maxCharsPerItem)}\n\n…（离线回放已截断，完整共 ${item.content.length} 字符）`
              : item.content,
        }))
      }
      out[snap.turn] = { ...detail, segments: trimmed }
    }
    return out
  }

  discardObservedLlmCall(sessionId: string, targetTurn: number): void {
    const state = this.getOrCreateSession(sessionId)
    const idx = state.snapshots.findIndex(s => s.turn === targetTurn)
    if (idx < 0) return
    const latest = idx === state.snapshots.length - 1
    state.snapshots.splice(idx, 1)
    if (latest) {
      state.stats.totalModelCalls = Math.max(0, state.stats.totalModelCalls - 1)
      state.lastModelCallAt = state.snapshots.at(-1)?.timestamp
    }
    this.store.deleteStepDetail(sessionId, targetTurn)
    state.updatedAt = new Date().toISOString()
    this.store.saveState(state)
  }

  private pruneZeroUsageRetrySnapshots(state: WorkbenchSessionState): void {
    const original = state.snapshots
    const kept = original.filter(s => !(s.usage?.source === 'api' && s.usage.totalPromptTokens === 0 && s.usage.outputTokens === 0))
    if (kept.length === original.length) return
    // Read all details before deleting old names so overlapping renames cannot overwrite them.
    const details = kept.map(s => this.store.readStepDetail(state.sessionId, s.turn))
    for (const snap of original) this.store.deleteStepDetail(state.sessionId, snap.turn)
    kept.forEach((snap, i) => {
      snap.turn = i + 1
      if (i > 0) {
        const gapSec = (Date.parse(snap.timestamp) - Date.parse(kept[i - 1].timestamp)) / 1000
        if (Number.isFinite(gapSec) && gapSec >= this.config.cacheTtlSeconds) {
          snap.cacheLikelyExpired = true
        }
      } else {
        snap.cacheLikelyExpired = false
      }
      const detail = details[i]
      if (detail) this.store.writeStepDetail(state.sessionId, snap.turn, { ...detail, turn: snap.turn })
    })
    state.snapshots = kept
    state.stats.totalModelCalls = kept.length
    state.lastModelCallAt = kept.at(-1)?.timestamp
    state.updatedAt = new Date().toISOString()
    this.store.saveState(state)
  }

  /** Reconstruct workbench-only output and prior self-chatter from the immutable round archives. */
  private analyzeRoundWorkbenchMeta(sessionId: string, state: WorkbenchSessionState): void {
    let cumulative = 0
    const archivedUsage = new Map<number, number>()
    for (const [index, snap] of state.snapshots.entries()) {
      let calls: Array<{ name?: string; function?: { name?: string } }> = []
      let text = ''
      let results = 0
      let resultIndex = 0
      const rec = Object.values(state.rounds).find(r => r.round === snap.turn)
      if (rec) {
        try {
          const raw = readFileSync(join(this.config.dataDir, sanitizeSessionId(sessionId), 'rounds', `s${rec.round}.txt`), 'utf8')
          const sections = raw.split(/\n\n(?=\[(?:assistant|tool|user|tool_calls)(?::[^\]]+)?\])/)
          for (const section of sections) {
            if (/^\[assistant(?:[:\]])/.test(section)) {
              const body = section.replace(/^\[[^\]]+\]\s*/, '')
              for (const line of body.split('\n')) {
                try {
                  const obj = JSON.parse(line)
                  if (obj && (obj.type === 'tool-call' || obj.type === 'tool_call')) { calls.push(obj); continue }
                } catch { /* normal text */ }
                text += line.trim()
              }
            } else if (section.startsWith('[tool_calls]')) {
              try { const parsed = JSON.parse(section.slice('[tool_calls]'.length)); if (Array.isArray(parsed)) calls.push(...parsed) } catch { /* incomplete archive */ }
            } else if (/^\[user(?:[:\]])/.test(section)) {
              const body = section.replace(/^\[[^\]]+\]\s*/, '').trim()
              if (/^\[Workbench (?:\||#s)/.test(body)) archivedUsage.set(rec.round, (archivedUsage.get(rec.round) ?? 0) + estimateTokens(body))
            } else if (/^\[tool(?:[:\]])/.test(section)) {
              const call = calls[resultIndex++]
              if (/^wb_(evict|pin|unpin|retrieve)$/.test(call?.function?.name || call?.name || '')) {
                results += estimateTokens(section.replace(/^\[[^\]]+\]\s*/, ''))
              }
            }
          }
        } catch { /* older sessions may have no archive */ }
      }
      // A step detail is the request before its response. If a round archive is absent,
      // infer the response from newly appended assistant items in the next request only
      // when the previous dialog is an unchanged prefix; otherwise do not guess.
      if (!calls.length && index + 1 < state.snapshots.length) {
        const before = this.store.readStepDetail(sessionId, snap.turn)
        const after = this.store.readStepDetail(sessionId, state.snapshots[index + 1].turn)
        const a = before?.segments.dialog ?? []
        const b = after?.segments.dialog ?? []
        if (before && after && a.length <= b.length && a.every((item, i) => item.tag === b[i].tag && item.content === b[i].content)) {
          const additions = b.slice(a.length).filter(item => item.tag === '助手')
          for (const item of additions) {
            const parts = item.content.split(/(?=\[调用工具 [^\]]+\])/)
            for (const part of parts) {
              const match = /^\[调用工具 ([^\]]+)\]\s*([\s\S]*)$/.exec(part)
              if (match) { calls.push({ name: match[1], arguments: match[2] } as { name: string }); continue }
              for (const line of part.split('\n')) {
                try {
                  const obj = JSON.parse(line)
                  if (obj && (obj.type === 'tool-call' || obj.type === 'tool_call')) { calls.push(obj); continue }
                } catch { /* text */ }
                text += line.trim()
              }
            }
          }
          const oldTools = before.segments.tool
          const newTools = after.segments.tool
          if (oldTools.length <= newTools.length && oldTools.every((item, i) => item.content === newTools[i].content)) {
            const addedTools = newTools.slice(oldTools.length)
            calls.forEach((call, i) => {
              if (/^wb_(evict|pin|unpin|retrieve)$/.test(call.function?.name || call.name || '') && addedTools[i]) results += addedTools[i].tokens
            })
          }
        }
      }
      const wbCalls = calls.filter(c => /^wb_(evict|pin|unpin|retrieve)$/.test(c.function?.name || c.name || ''))
      const wbCallTokens = wbCalls.reduce((sum, c) => sum + estimateTokens(JSON.stringify(c)), 0)
      if (calls.length) {
        snap.isWorkbenchOnlyStep = wbCalls.length === calls.length && wbCalls.length > 0 && text.length === 0
        snap.wbOutputTokensEst = wbCallTokens
      }
      const detail = this.store.readStepDetail(sessionId, snap.turn)
      const system = detail?.segments.system.map(item => item.content).join('\n') || ''
      const start = system.indexOf('## Context Workbench')
      const protocol = start >= 0 ? system.slice(start).split(/\n(?=## (?!Context Workbench))/)[0] : ''
      const protocolTokens = protocol ? estimateTokens(protocol) : snap.breakdown.systemTokens > 0 ? estimateTokens(buildWorkbenchSystemPrompt(this.config)) : 0
      const evictedUsage = [...archivedUsage].reduce((sum, [round, tokens]) => sum + (state.evictions.some(e => e.evictedAtRound < snap.turn && round >= e.fromRound && round <= e.toRound) ? tokens : 0), 0)
      snap.workbenchOverheadTokens = protocolTokens + snap.breakdown.pinTokens + snap.breakdown.usageLineTokens + snap.breakdown.retrievedTokens + cumulative + evictedUsage
      cumulative += wbCallTokens + results
    }
  }

  getSessionContextWindowTokens(sessionId: string): number {
    const state = this.getOrCreateSession(sessionId)
    const contextWindow = this.readDshProjCache(sessionId).contextWindow
    if (contextWindow !== undefined) state.contextWindowTokens = contextWindow
    return state.contextWindowTokens && Number.isFinite(state.contextWindowTokens) && state.contextWindowTokens > 0
      ? state.contextWindowTokens : this.config.contextWindowTokens
  }

  private readDshProjCache(sessionId: string): { totals: NormalizedUsage | null; model?: string; bucketCost?: number; contextWindow?: number } {
    try {
      // Only use a safe filename; never allow a session ID to escape the native sessions directory.
      const file = join(dirname(this.config.dataDir), 'storages', 'session_projcache', 'sessions', `${sanitizeSessionId(sessionId)}.json`)
      const rows = JSON.parse(readFileSync(file, 'utf8'))?.record?.rows
      const rawWindow = rows?.contextPressure?.val?.contextWindow
      const contextWindow = typeof rawWindow === 'number' && Number.isFinite(rawWindow) && Math.round(rawWindow) > 0 ? Math.round(rawWindow) : undefined
      const model =
        (typeof rows?.modelSelection?.val?.lastUsed?.model === 'string' && rows.modelSelection.val.lastUsed.model) ||
        (typeof rows?.contextTimeline?.val?.model === 'string' && rows.contextTimeline.val.model) ||
        undefined
      let bucketCost: number | undefined
      const bucketTotals = { uncachedInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 }
      const buckets = rows?.contextTimeline?.val?.cost
      if (buckets && typeof buckets === 'object' && !Array.isArray(buckets)) {
        let sum = 0, count = 0, valid = true
        for (const [provider, models] of Object.entries(buckets)) {
          if (!models || typeof models !== 'object' || Array.isArray(models)) { valid = false; break }
          for (const [modelName, periods] of Object.entries(models)) {
            if (!periods || typeof periods !== 'object' || Array.isArray(periods)) { valid = false; break }
            for (const bucket of Object.values(periods)) {
              if (!bucket || typeof bucket !== 'object') { valid = false; break }
              const b = bucket as Record<string, unknown>
              const vals = [b.uncached, b.cacheRead, b.cacheWrite, b.output]
              if (!vals.every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0)) { valid = false; break }
              const [uncachedInputTokens, cacheReadTokens, cacheWriteTokens, outputTokens] = vals as number[]
              const totalPromptTokens = uncachedInputTokens + cacheReadTokens + cacheWriteTokens
              bucketTotals.uncachedInputTokens += uncachedInputTokens
              bucketTotals.cacheReadTokens += cacheReadTokens
              bucketTotals.cacheWriteTokens += cacheWriteTokens
              bucketTotals.outputTokens += outputTokens
              sum += computeUsageCostCny({ uncachedInputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, totalPromptTokens, cacheHitRate: 0, source: 'api' }, this.pricing.resolve(modelName, provider))
              count++
            }
          }
        }
        if (valid && count) bucketCost = sum
      }
      const totals = rows?.tokenUsage?.val?.totals ?? (bucketCost !== undefined ? bucketTotals : undefined)
      const keys = ['uncachedInputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens'] as const
      if (!totals || !keys.every(k => typeof totals[k] === 'number' && Number.isFinite(totals[k]) && totals[k] >= 0)) {
        return { totals: null, model, bucketCost, contextWindow }
      }
      const totalPromptTokens = totals.uncachedInputTokens + totals.cacheReadTokens + totals.cacheWriteTokens
      return {
        model,
        bucketCost,
        contextWindow,
        totals: { ...totals, totalPromptTokens, cacheHitRate: totalPromptTokens ? totals.cacheReadTokens / totalPromptTokens : 0, source: 'api' },
      }
    } catch { return { totals: null } }
  }

  /**
   * Attaches real API usage (uncached input, cache read, cache write, output) to the matching
   * TurnSnapshot and computes both actual step cost and counterfactual no-workbench baseline cost.
   */
  private isStepCacheExpired(snap: TurnSnapshot, prev: TurnSnapshot | undefined, usage?: Pick<NormalizedUsage, 'cacheReadTokens' | 'totalPromptTokens'>): boolean {
    if (!prev) return false
    const modified = snap.evictedRoundsCount !== prev.evictedRoundsCount || snap.pinCount !== prev.pinCount || snap.breakdown.noteTokens !== prev.breakdown.noteTokens
    if (!modified && usage) {
      if (usage.cacheReadTokens > 0) return false
      if (usage.totalPromptTokens > 0) return true
    }
    const gapSec = (Date.parse(snap.timestamp) - Date.parse(prev.timestamp)) / 1000
    return (Number.isFinite(gapSec) && gapSec >= this.config.cacheTtlSeconds) || snap.cacheLikelyExpired
  }

  recordLlmUsage(
    sessionId: string,
    rawUsage: Record<string, unknown> | undefined,
    model?: string,
    provider?: string,
    targetTurn?: number,
  ): StepUsageMetrics | null {
    const normalized = normalizeRawUsage(rawUsage)
    if (!normalized) return null

    const state = this.getOrCreateSession(sessionId)
    if (state.snapshots.length === 0) return null

    const idx =
      targetTurn !== undefined
        ? state.snapshots.findIndex(s => s.turn === targetTurn)
        : state.snapshots.length - 1
    if (idx < 0) return null

    const snap = state.snapshots[idx]
    const prevSnap = idx > 0 ? state.snapshots[idx - 1] : undefined
    const routed = this.routedModels.get(sessionId)
    const effectiveModel = model || snap.usage?.model || routed?.model
    const effectiveProvider = provider || snap.usage?.provider || (model && model !== routed?.model ? undefined : routed?.provider)
    if (effectiveModel || effectiveProvider) {
      this.routedModels.set(sessionId, { model: effectiveModel, provider: effectiveProvider })
    }

    const pricing = this.pricing.resolve(effectiveModel, effectiveProvider)
    const actualCostCny = computeUsageCostCny(normalized, pricing)

    // Add savedTokens directly (do NOT scale by totalPrompt/deskTokens, which would inflate savedTokens
    // by fixed tool-schema overhead whenever deskTokens shrinks after eviction).
    const prevBaselinePrompt = prevSnap?.usage?.baselinePromptTokens ?? prevSnap?.rawTokens ?? 0
    const baselinePromptTokens = Math.max(
      prevBaselinePrompt,
      normalized.totalPromptTokens + snap.breakdown.savedTokens,
    )

    const baselineCalc = computeBaselineStepCostCny({
      baselinePromptTokens,
      prevBaselinePromptTokens: prevBaselinePrompt,
      outputTokens: normalized.outputTokens,
      cacheLikelyExpired: this.isStepCacheExpired(snap, prevSnap, normalized),
      isFirstStep: idx === 0,
      pricing,
      actualUsedCacheWrite: normalized.cacheWriteTokens > 0,
    })

    const metrics: StepUsageMetrics = {
      model: effectiveModel,
      provider: effectiveProvider,
      currency: 'CNY',
      pricingLabel: pricing.label,
      pricingSource: pricing.source,
      inputPerMillion: pricing.inputPerMillion,
      cacheReadPerMillion: pricing.cacheReadPerMillion,
      cacheWritePerMillion: pricing.cacheWritePerMillion,
      outputPerMillion: pricing.outputPerMillion,
      uncachedInputTokens: normalized.uncachedInputTokens,
      cacheReadTokens: normalized.cacheReadTokens,
      cacheWriteTokens: normalized.cacheWriteTokens,
      outputTokens: normalized.outputTokens,
      totalPromptTokens: normalized.totalPromptTokens,
      cacheHitRate: normalized.cacheHitRate,
      actualCostCny,
      baselinePromptTokens,
      baselineCacheReadTokens: baselineCalc.baselineCacheReadTokens,
      baselineCostCny: baselineCalc.baselineCostCny,
      source: 'api',
    }

    snap.usage = metrics
    this.computeCostSummary(state, false)
    state.updatedAt = new Date().toISOString()
    this.store.saveState(state)
    return metrics
  }

  /** Aggregates session-wide cache hit rate, actual cost (RMB), and counterfactual no-workbench baseline cost (RMB). */
  computeCostSummary(state: WorkbenchSessionState, pruneRetries = true): SessionCostSummary {
    if (pruneRetries) this.pruneZeroUsageRetrySnapshots(state)
    const routed = this.routedModels.get(state.sessionId)
    const projCache = this.readDshProjCache(state.sessionId)
    // Pre-resolve the session model BEFORE iterating snapshots so earlier legacy steps
    // are never mispriced with the expensive fallback default rate.
    let latestModel =
      routed?.model ||
      [...state.snapshots].reverse().find(s => s.usage?.model)?.usage?.model ||
      projCache.model
    let latestProvider = routed?.provider || [...state.snapshots].reverse().find(s => s.usage?.provider)?.usage?.provider
    const sessionPricing = this.pricing.resolve(latestModel, latestProvider)

    let totalPromptTokens = 0
    let totalCacheReadTokens = 0
    let totalCacheWriteTokens = 0
    let totalUncachedInputTokens = 0
    let totalOutputTokens = 0
    let actualTotalCostCny = 0
    let baselineTotalCostCny = 0
    let apiMeasuredSteps = 0
    let apiPromptSum = 0
    let apiCacheReadSum = 0
    let apiOutputSum = 0
    let apiUncachedSum = 0
    let apiWriteSum = 0
    let apiActualCost = 0
    let apiBaselineCost = 0
    let estimatedBaselineCost = 0
    let estPromptSum = 0
    let estimatedWorkbenchOutput = 0

    this.analyzeRoundWorkbenchMeta(state.sessionId, state)
    let prevBaselinePrompt = 0
    let prevKeptIndex = -1
    for (let i = 0; i < state.snapshots.length; i++) {
      const snap = state.snapshots[i]
      const prevKept = prevKeptIndex < 0 ? undefined : state.snapshots[prevKeptIndex]
      const telemetry = snap.usage?.source === 'api' ? snap.usage : undefined
      const modified = prevKept && (snap.evictedRoundsCount !== prevKept.evictedRoundsCount || snap.pinCount !== prevKept.pinCount || snap.breakdown.noteTokens !== prevKept.breakdown.noteTokens)
      const gap = prevKept ? (Date.parse(snap.timestamp) - Date.parse(prevKept.timestamp)) / 1000 : 0
      const stepCacheExpired = !prevKept ? false : telemetry?.cacheReadTokens ? false : telemetry && !modified && prevKeptIndex === i - 1 && telemetry.totalPromptTokens > 0 ? true : Number.isFinite(gap) && gap >= this.config.cacheTtlSeconds
      const skipped = snap.isWorkbenchOnlyStep === true
      if (!snap.usage || snap.usage.source !== 'api') estimatedWorkbenchOutput += snap.wbOutputTokensEst ?? 0

      if (snap.usage) {
        if (snap.usage.model && snap.usage.model !== latestModel) latestProvider = undefined
        if (snap.usage.model) latestModel = snap.usage.model
        if (snap.usage.provider) latestProvider = snap.usage.provider
        const pricing = this.pricing.resolve(snap.usage.model || latestModel, snap.usage.provider || latestProvider)
        const basePrompt = skipped ? prevBaselinePrompt : Math.max(0, snap.usage.totalPromptTokens + snap.breakdown.savedTokens - (snap.workbenchOverheadTokens ?? 0))
        const norm: NormalizedUsage = {
          uncachedInputTokens: snap.usage.uncachedInputTokens,
          cacheReadTokens: snap.usage.cacheReadTokens,
          cacheWriteTokens: snap.usage.cacheWriteTokens,
          outputTokens: snap.usage.outputTokens,
          totalPromptTokens: snap.usage.totalPromptTokens,
          cacheHitRate: snap.usage.cacheHitRate,
          source: snap.usage.source,
        }
        const baseCalc = computeBaselineStepCostCny({
          baselinePromptTokens: basePrompt,
          prevBaselinePromptTokens: prevBaselinePrompt,
          outputTokens: Math.max(0, snap.usage.outputTokens - (snap.wbOutputTokensEst ?? 0)),
          cacheLikelyExpired: stepCacheExpired,
          isFirstStep: !prevKept,
          pricing,
          actualUsedCacheWrite: snap.usage.cacheWriteTokens > 0,
        })
        if (skipped) { baseCalc.baselineCostCny = 0; baseCalc.baselineCacheReadTokens = 0 }
        const stepActualCny = computeUsageCostCny(norm, pricing)

        // Keep snapshot usage fields fresh and consistent with current CNY pricing & real timestamp gaps
        snap.cacheLikelyExpired = stepCacheExpired
        snap.usage.currency = 'CNY'
        snap.usage.pricingLabel = pricing.label
        snap.usage.pricingSource = pricing.source
        snap.usage.inputPerMillion = pricing.inputPerMillion
        snap.usage.cacheReadPerMillion = pricing.cacheReadPerMillion
        snap.usage.cacheWritePerMillion = pricing.cacheWritePerMillion
        snap.usage.outputPerMillion = pricing.outputPerMillion
        snap.usage.actualCostCny = stepActualCny
        snap.usage.baselinePromptTokens = basePrompt
        snap.usage.baselineCacheReadTokens = baseCalc.baselineCacheReadTokens
        snap.usage.baselineCostCny = baseCalc.baselineCostCny
        snap.usage.baselineSkipped = skipped

        totalPromptTokens += snap.usage.totalPromptTokens
        totalCacheReadTokens += snap.usage.cacheReadTokens
        totalCacheWriteTokens += snap.usage.cacheWriteTokens
        totalUncachedInputTokens += snap.usage.uncachedInputTokens
        totalOutputTokens += snap.usage.outputTokens
        actualTotalCostCny += stepActualCny
        baselineTotalCostCny += baseCalc.baselineCostCny
        if (snap.usage.source === 'api') {
          apiMeasuredSteps++
          apiPromptSum += snap.usage.totalPromptTokens
          apiCacheReadSum += snap.usage.cacheReadTokens
          apiOutputSum += snap.usage.outputTokens
          apiUncachedSum += snap.usage.uncachedInputTokens
          apiWriteSum += snap.usage.cacheWriteTokens
          apiActualCost += stepActualCny
          apiBaselineCost += baseCalc.baselineCostCny
        } else {
          estPromptSum += snap.usage.totalPromptTokens
          estimatedBaselineCost += baseCalc.baselineCostCny
        }
        if (!skipped) { prevBaselinePrompt = basePrompt; prevKeptIndex = i }
      } else {
        // Graceful fallback for legacy snapshots recorded before v0.1.4 — always priced with resolved sessionPricing
        const prevDesk = i > 0 ? state.snapshots[i - 1].deskTokens : 0
        const estCacheRead = i > 0 && !stepCacheExpired ? Math.min(snap.deskTokens, prevDesk) : 0
        const estUncached = Math.max(0, snap.deskTokens - estCacheRead)
        const estUsage: NormalizedUsage = {
          uncachedInputTokens: estUncached,
          cacheReadTokens: estCacheRead,
          cacheWriteTokens: 0,
          outputTokens: 0,
          totalPromptTokens: snap.deskTokens,
          cacheHitRate: snap.deskTokens > 0 ? estCacheRead / snap.deskTokens : 0,
          source: 'estimated',
        }
        const basePrompt = skipped ? prevBaselinePrompt : Math.max(0, snap.deskTokens + snap.breakdown.savedTokens - (snap.workbenchOverheadTokens ?? 0))
        const baseCalc = computeBaselineStepCostCny({
          baselinePromptTokens: basePrompt,
          prevBaselinePromptTokens: prevBaselinePrompt,
          outputTokens: 0,
          cacheLikelyExpired: stepCacheExpired,
          isFirstStep: !prevKept,
          pricing: sessionPricing,
          actualUsedCacheWrite: false,
        })
        if (skipped) { baseCalc.baselineCostCny = 0; baseCalc.baselineCacheReadTokens = 0 }
        estPromptSum += estUsage.totalPromptTokens
        estimatedBaselineCost += baseCalc.baselineCostCny
        totalPromptTokens += estUsage.totalPromptTokens
        totalCacheReadTokens += estUsage.cacheReadTokens
        totalUncachedInputTokens += estUsage.uncachedInputTokens
        actualTotalCostCny += computeUsageCostCny(estUsage, sessionPricing)
        baselineTotalCostCny += baseCalc.baselineCostCny
        if (!skipped) { prevBaselinePrompt = basePrompt; prevKeptIndex = i }
      }
    }

    const pricing = this.pricing.resolve(latestModel, latestProvider)
    let dshTotalsSynced = false
    const native = apiMeasuredSteps < state.snapshots.length ? projCache.totals : null
    if (native && native.totalPromptTokens > 0) {
      const missingOutputTokens = Math.max(0, native.outputTokens - apiOutputSum - estimatedWorkbenchOutput)
      const missingOutputCost = (missingOutputTokens * pricing.outputPerMillion) / 1_000_000
      baselineTotalCostCny = apiBaselineCost + estimatedBaselineCost + missingOutputCost
      totalPromptTokens = native.totalPromptTokens
      totalCacheReadTokens = native.cacheReadTokens
      totalCacheWriteTokens = native.cacheWriteTokens
      totalUncachedInputTokens = native.uncachedInputTokens
      totalOutputTokens = native.outputTokens
      actualTotalCostCny = apiActualCost + computeUsageCostCny({
        ...native,
        uncachedInputTokens: Math.max(0, native.uncachedInputTokens - apiUncachedSum),
        cacheReadTokens: Math.max(0, native.cacheReadTokens - apiCacheReadSum),
        cacheWriteTokens: Math.max(0, native.cacheWriteTokens - apiWriteSum),
        outputTokens: Math.max(0, native.outputTokens - apiOutputSum),
      }, pricing)
      if (projCache.bucketCost !== undefined) actualTotalCostCny = projCache.bucketCost
      dshTotalsSynced = true
    }
    const overallCacheHitRate = !dshTotalsSynced && apiMeasuredSteps > 0 && apiMeasuredSteps < state.snapshots.length
      ? (apiPromptSum > 0 ? apiCacheReadSum / apiPromptSum : 0)
      : (totalPromptTokens > 0 ? totalCacheReadTokens / totalPromptTokens : 0)
    const savedCostCny = baselineTotalCostCny - actualTotalCostCny
    const savedCostRatio = baselineTotalCostCny > 0 ? savedCostCny / baselineTotalCostCny : 0

    return {
      model: latestModel,
      ...formatDisplayModel(latestModel, latestProvider),
      currency: 'CNY',
      pricingLabel: pricing.label,
      pricingSource: pricing.source,
      inputPerMillion: pricing.inputPerMillion,
      cacheReadPerMillion: pricing.cacheReadPerMillion,
      cacheWritePerMillion: pricing.cacheWritePerMillion,
      outputPerMillion: pricing.outputPerMillion,
      totalPromptTokens,
      totalCacheReadTokens,
      totalCacheWriteTokens,
      totalUncachedInputTokens,
      totalOutputTokens,
      overallCacheHitRate,
      actualTotalCostCny,
      baselineTotalCostCny,
      savedCostCny,
      savedCostRatio,
      dshTotalsSynced,
      apiMeasuredSteps,
      totalSteps: state.snapshots.length,
    }
  }

  /**
   * Standalone non-destructive request projection (used by unit tests or non-DSH callers
   * that supply raw unprojected messages and want a projected copy back).
   */
  projectRequest(options: DshGenerateOptions, explicitSessionId?: string): {
    options: DshGenerateOptions
    breakdown: DeskBreakdown
    snapshot: TurnSnapshot
  } {
    const sessionId =
      explicitSessionId ||
      options.sessionId ||
      options.session?.id ||
      this.activeSessionId ||
      'default'
    this.setActiveSession(sessionId)

    const state = this.getOrCreateSession(sessionId)
    const now = new Date()
    const nowIso = now.toISOString()
    const rawMessages = Array.isArray(options.messages) ? options.messages : []
    const systemMessages = rawMessages.filter(m => m.role === 'system')
    const groupedRounds = groupMessagesIntoRounds(rawMessages)

    // 1. Archive steps to sidecar store
    for (const grp of groupedRounds) {
      const existing = state.rounds[grp.round]
      if (!existing || existing.messageCount !== grp.messages.length || existing.tokens !== grp.tokens) {
        const archiveText = formatRoundForArchive(grp.round, grp.messages)
        const { archiveFile, lineCount } = this.store.writeRoundArchive(sessionId, grp.round, archiveText)
        const firstText = extractMessageText(grp.messages[0]).replace(/\s+/g, ' ').trim()
        state.rounds[grp.round] = {
          round: grp.round,
          createdAt: existing?.createdAt || nowIso,
          messageCount: grp.messages.length,
          tokens: grp.tokens,
          roleSummary: grp.messages.map(m => m.role).join('→'),
          archiveFile,
          lineCount,
          preview: firstText.slice(0, 96) || '(empty)',
        }
      }
    }

    // 2. Replace evicted steps, including the initial request, with notes.
    const activeEvictions = state.evictions.filter(e => !e.compacted && !e.mergedInto)
    const projectedMessages: DshMessage[] = [...systemMessages]

    const emittedEvictionIds = new Set<string>()
    for (const grp of groupedRounds) {
      const ev = activeEvictions.find(e => grp.round >= e.fromRound && grp.round <= e.toRound)
      if (ev) {
        if (!emittedEvictionIds.has(ev.id)) {
          emittedEvictionIds.add(ev.id)
          projectedMessages.push(
            createWorkbenchUserMessage(
              this.formatEvictNoteBlock(ev),
              `工作台便条 ${ev.id}（#s${ev.fromRound}–#s${ev.toRound}）：${ev.title}`,
              'evict-note',
            ),
          )
        }
        continue
      }
      for (const msg of grp.messages) {
        projectedMessages.push(msg)
      }
    }

    // A new human request has no step until the next assistant message arrives.
    // Keep it visible in the request instead of dropping it during grouping.
    const groupedMessages = new Set(groupedRounds.flatMap(grp => grp.messages))
    for (const msg of rawMessages) {
      if (msg.role === 'user' && !groupedMessages.has(msg) && !isWorkbenchUsageMessage(msg) && !isWorkbenchEvictNoteMessage(msg)) {
        projectedMessages.push(msg)
      }
    }

    // 3. Inject pinned invariants into stable system prefix
    const pinBlock = this.buildPinnedPrefixBlock(state)
    let nextSystem = options.system
    if (pinBlock) {
      if (typeof options.system === 'string') {
        nextSystem = `${options.system}\n\n${pinBlock}`
      } else if (Array.isArray(options.system)) {
        nextSystem = [...options.system, { type: 'text', text: pinBlock }]
      } else {
        nextSystem = pinBlock
      }
    }

    // 4. Append tail usage line
    const tailMsg = this.buildTailUsageMessage(sessionId)
    if (tailMsg) {
      projectedMessages.push(tailMsg)
    }

    const projectedOptions: DshGenerateOptions = {
      ...options,
      system: nextSystem,
      messages: projectedMessages,
    }
    const { breakdown, snapshot } = this.observeLlmCall(projectedOptions, sessionId, true)

    return {
      options: projectedOptions,
      breakdown,
      snapshot,
    }
  }
}
