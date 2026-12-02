import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  DshContextLike,
  DshGenerateOptions,
  DshPreStepDecision,
  DshPreStepPayload,
  DshPromptPresentation,
  DshSessionEvent,
  DshSessionLike,
  DshStreamChunk,
} from './dsh-types.js'
import { normalizeRawUsage } from './pricing.js'
import { WorkbenchEngine } from './engine.js'
import { buildWorkbenchSystemPrompt } from './prompts.js'
import { registerWorkbenchTools } from './tools.js'
import { registerWorkbenchRoutes } from './web.js'
import { DEFAULT_CONFIG, type WorkbenchConfig } from './types.js'

export const name = 'context-workbench'
export const inject = ['tools', 'systemPrompt']

export { WorkbenchEngine, createWorkbenchUserMessage, WORKBENCH_SOURCE_KIND } from './engine.js'
export { SidecarArchiveStore } from './archive.js'
export { renderWorkbenchReplayHtml } from './replay.js'
export { buildWorkbenchSystemPrompt } from './prompts.js'
export { handleWorkbenchRequest, registerWorkbenchRoutes } from './web.js'
export * from './types.js'
export { PricingBook, formatDisplayModel, stripModelRoutingPrefix } from './pricing.js'
export type { CustomPricingEntry, PricingSource } from './pricing.js'

function resolvePluginConfig(raw?: Partial<WorkbenchConfig>): WorkbenchConfig {
  const defaultDataDir = join(homedir(), '.dsh', 'context-workbench')
  return {
    ...DEFAULT_CONFIG,
    dataDir: raw?.dataDir || defaultDataDir,
    ...(raw || {}),
  }
}

export function apply(ctx: DshContextLike, rawConfig?: Partial<WorkbenchConfig>): () => void {
  const config = resolvePluginConfig(rawConfig)
  const engine = new WorkbenchEngine(config)
  const disposers: Array<() => void> = []

  // 1. Register concise static Workbench protocol in DSH system prompt
  if (ctx.systemPrompt?.section) {
    disposers.push(
      ctx.systemPrompt.section({
        name: 'tool:context-workbench',
        order: 112,
        text: buildWorkbenchSystemPrompt(config),
      }),
    )
  }

  // 2. Register the 4 Workbench tools (wb_evict / wb_pin / wb_unpin / wb_retrieve)
  disposers.push(...registerWorkbenchTools(ctx, engine))

  if (ctx.on) {
    // 3. Inject ONLY pinned invariants into system prompt (never per-step changing counts!)
    // so the system prompt prefix stays byte-identical and preserves prompt cache.
    disposers.push(
      ctx.on(
        'system-prompt/assemble',
        async (
          assembly: DshPromptPresentation,
          context: { agent?: { session?: DshSessionLike }; sessionId?: string } | undefined,
          next: () => Promise<DshPromptPresentation>,
        ) => {
          const dshSession = context?.agent?.session
          if (dshSession) engine.syncFromSession(dshSession)
          const sid = dshSession?.id || context?.sessionId || engine.getActiveSessionId()
          const pinText = engine.buildDynamicPromptSection(String(sid))
          if (pinText && Array.isArray(assembly?.sections)) {
            assembly.sections.push({
              name: 'tool:context-workbench-pins',
              order: 113,
              text: pinText,
              interpolate: false,
            })
          }
          return next()
        },
      ),
    )

    // 4. Append compact per-step tail usage line + step IDs (+ 1-line compaction archive pointer)
    // via agent/pre-step, guarded so it never triggers an infinite loop when a turn closes.
    disposers.push(
      ctx.on(
        'agent/pre-step',
        async (payload: DshPreStepPayload, next: () => Promise<DshPreStepDecision>) => {
          const decision = await next()
          return engine.handlePreStep(payload, decision)
        },
      ),
    )

    // 5. Track step-granularity DSH session events, verbatim archiving & 95% fallback compaction
    disposers.push(
      ctx.on('session/event', (session: DshSessionLike | undefined, event: DshSessionEvent | undefined) => {
        engine.acceptSessionEvent(session, event)
      }),
    )

    // 6. Read-only llm/stream observer (respects DSH deep-frozen options & zero-arg next())
    // Captures final chunk.usage for exact cache-hit and cost tracking without mutating options.
    disposers.push(
      ctx.on(
        'llm/stream',
        async function* (
          options: DshGenerateOptions,
          next: () => AsyncIterable<DshStreamChunk>,
        ) {
          let observedTurn: number | undefined
          let sid: string | undefined
          if (!options?.purpose) {
            sid = options.sessionId || options.session?.id || engine.getActiveSessionId()
            const { snapshot } = engine.observeLlmCall(options, sid)
            observedTurn = snapshot.turn
          }
          let latestUsage: Record<string, unknown> | undefined
          let hasMeaningfulOutput = false
          try {
            for await (const chunk of next()) {
              if (chunk && typeof chunk === 'object') {
                if (chunk.usage && typeof chunk.usage === 'object') latestUsage = chunk.usage as Record<string, unknown>
                const meaningful = (value: unknown): boolean => {
                  if (typeof value === 'string') return value.length > 0
                  if (Array.isArray(value)) return value.some(meaningful)
                  if (value && typeof value === 'object') return Object.entries(value).some(([key, val]) => key !== 'type' && meaningful(val))
                  return false
                }
                if (!/error/i.test(String(chunk.type || ''))) {
                  hasMeaningfulOutput ||= ['text', 'delta', 'reasoning', 'toolCall', 'toolCalls', 'tool_call', 'content'].some(key => meaningful(chunk[key])) || (/tool[-_/]?call/i.test(String(chunk.type || '')) && ['id', 'name', 'arguments', 'input'].some(key => meaningful(chunk[key])))
                }
              }
              yield chunk
            }
          } catch (err) {
            if (!options?.purpose && sid && observedTurn !== undefined) engine.discardObservedLlmCall(sid, observedTurn)
            throw err
          }
          if (!options?.purpose && sid && observedTurn !== undefined && latestUsage) {
            const usage = normalizeRawUsage(latestUsage)
            if (usage && usage.totalPromptTokens === 0 && usage.outputTokens === 0 && !hasMeaningfulOutput) {
              engine.discardObservedLlmCall(sid, observedTurn)
            } else {
              engine.recordLlmUsage(sid, latestUsage, options.model, options.provider, observedTurn)
            }
          }
        },
      ),
    )
  }

  // 7. Register live Web UI API + HTML replay routes on DSH webServer
  const disposeWeb = registerWorkbenchRoutes(ctx, engine)
  if (disposeWeb) disposers.push(disposeWeb)

  return () => {
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        // ignore teardown errors
      }
    }
  }
}

export default { name, inject, apply }
