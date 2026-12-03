import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, isAbsolute } from 'node:path'
import { sanitizeSessionId } from '../src/archive.js'
import { handleWorkbenchRequest } from '../src/web.js'
import { renderWorkbenchReplayHtml } from '../src/replay.js'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { apply, createWorkbenchUserMessage, WorkbenchEngine, SidecarArchiveStore } from '../src/index.js'
import {
  computeBaselineStepCostCny,
  computeUsageCostCny,
  normalizeRawUsage,
  resolveModelPricing,
} from '../src/pricing.js'
import type {
  DshContextLike,
  DshGenerateOptions,
  DshMessage,
  DshPreStepDecision,
  DshPromptPresentation,
  DshSessionEvent,
  DshSessionLike,
  DshToolDefinition,
  DshWebServerRoute,
} from '../src/dsh-types.js'

function createMockRes() {
  let body = ''
  const headers: Record<string, string> = {}
  const res = {
    statusCode: 200,
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = v
    },
    end(chunk?: string) {
      if (chunk) body += chunk
    },
    getBody: () => body,
    getHeaders: () => headers,
  }
  return res as unknown as ServerResponse & { getBody: () => string; getHeaders: () => Record<string, string> }
}

function createMockReq(method: string, url: string, jsonBody?: unknown): IncomingMessage {
  const payload = jsonBody ? JSON.stringify(jsonBody) : ''
  const stream = Readable.from(payload ? [Buffer.from(payload)] : [])
  return Object.assign(stream, { method, url }) as unknown as IncomingMessage
}

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === 'object') {
    Object.freeze(obj)
    for (const val of Object.values(obj as Record<string, unknown>)) {
      deepFreeze(val)
    }
  }
  return obj
}

test('client omits the largest active steps card', () => {
  assert.doesNotMatch(readFileSync(join(process.cwd(), 'src/client.js'), 'utf8'), /占用较大的活跃步骤/)
})

class MockDshSession implements DshSessionLike {
  readonly id: string
  private readonly log: DshSessionEvent[] = []
  private readonly nodes: number[] = []
  private readonly listeners: Array<(session: DshSessionLike, event: DshSessionEvent) => void>
  public failNextAppend = false

  constructor(id: string, listeners: Array<(session: DshSessionLike, event: DshSessionEvent) => void>) {
    this.id = id
    this.listeners = listeners
  }

  get surface() {
    return { nodes: [...this.nodes] }
  }

  eventAt(seq: number) {
    return this.log[seq]
  }

  snapshotEvents() {
    return [...this.log]
  }

  deriveEventMessage(event: DshSessionEvent): DshMessage | null {
    if (event.type === 'user/message') return (event.data as unknown as DshMessage) ?? null
    if (event.type === 'system/message' || event.type === 'assistant/message' || event.type === 'tool/result') {
      return ((event.data as { message?: DshMessage })?.message) ?? null
    }
    return null
  }

  deriveMessages(): DshMessage[] {
    const out: DshMessage[] = []
    for (const seq of this.nodes) {
      const msg = this.deriveEventMessage(this.log[seq])
      if (msg) out.push(msg)
    }
    return out
  }

  append(type: string, data: any, meta?: { surfaceOp?: any; sourceEventSeqs?: number[] }): DshSessionEvent {
    if (this.failNextAppend) {
      this.failNextAppend = false
      throw new Error('simulated surface validation failure')
    }
    // Enforce real DSH UserMessage shape on user/message
    if (type === 'user/message') {
      assert.equal(typeof data?.id, 'string', 'user/message must carry top-level id')
      assert.equal(data?.role, 'user', 'user/message must carry top-level role="user"')
      assert.ok(Array.isArray(data?.content), 'user/message must carry top-level content[]')
      assert.equal(typeof data?.source?.kind, 'string', 'user/message must carry top-level source.kind')
    }
    const seq = this.log.length
    const event: DshSessionEvent = {
      seq,
      type,
      data,
      surfaceOp: meta?.surfaceOp,
      sourceEventSeqs: meta?.sourceEventSeqs,
    }
    if (meta?.surfaceOp === 'append') {
      this.nodes.push(seq)
    } else if (meta?.surfaceOp && meta.surfaceOp.op === 'replace') {
      const sIdx = this.nodes.indexOf(meta.surfaceOp.startSeq)
      const eIdx = this.nodes.indexOf(meta.surfaceOp.endSeq)
      assert.ok(sIdx !== -1 && eIdx !== -1 && sIdx <= eIdx, 'replace range must exist on surface')
      const shadowed = this.nodes.slice(sIdx, eIdx + 1)
      assert.deepEqual(meta.sourceEventSeqs, shadowed, 'sourceEventSeqs must match all shadowed nodes')
      this.nodes.splice(sIdx, eIdx - sIdx + 1, seq)
    }
    this.log.push(event)
    for (const fn of this.listeners) fn(this, event)
    return event
  }
}

test('DSH plugin wiring: step-granularity mid-turn evict, cache-safe system prompt, pre-step tail usage, 95% compaction pointer, and Web API', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-plugin-test-'))
  const registeredTools = new Map<string, DshToolDefinition>()
  const promptSections: Array<{ name: string; text: string }> = []
  const listeners = new Map<string, Array<(...args: any[]) => any>>()
  const routes: DshWebServerRoute[] = []

  const mockCtx: DshContextLike = {
    systemPrompt: {
      section(spec) {
        promptSections.push({ name: spec.name, text: spec.text })
        return () => {}
      },
    },
    tools: {
      register(tool) {
        assert.equal(tool.parameters.type, 'object')
        assert.ok(tool.parameters.properties && typeof tool.parameters.properties === 'object')
        registeredTools.set(tool.name, tool as DshToolDefinition)
        return () => {}
      },
    },
    on(event, listener) {
      const list = listeners.get(event) || []
      list.push(listener)
      listeners.set(event, list)
      return () => {}
    },
    get(serviceName) {
      if (serviceName === 'webServer') {
        return {
          register(route: DshWebServerRoute) {
            routes.push(route)
            return () => {}
          },
        }
      }
      return undefined
    },
  }

  const dispose = apply(mockCtx, {
    dataDir: dir,
    enableOnlinePricing: false,
    contextWindowTokens: 2_000,
    warnThresholdRatio: 0.2,
  })

  assert.equal(promptSections.length, 1)
  assert.deepEqual([...registeredTools.keys()].sort(), ['wb_evict', 'wb_pin', 'wb_retrieve', 'wb_unpin'])
  assert.equal(routes.length, 1)

  const sessionEventHooks = listeners.get('session/event') || []
  const preStepHooks = listeners.get('agent/pre-step') || []
  const assembleHooks = listeners.get('system-prompt/assemble') || []
  const streamHooks = listeners.get('llm/stream') || []

  // A small finished step can be evicted on the first call.
  const smallSession = new MockDshSession('small-evict', sessionEventHooks)
  for (const [step, text] of [[1, 'tiny'], [2, 'Downstream cache content '.repeat(20)], [3, 'current']] as const) {
    smallSession.append(
      'assistant/message',
      { turn: 1, step, message: { id: `small-${step}`, role: 'assistant', content: [{ type: 'text', text }], source: { kind: 'model', provider: 'p', model: 'm' } } },
      { surfaceOp: 'append' },
    )
  }
  const smallEvict = registeredTools.get('wb_evict')!
  const smallArgs = { from_round: 1, to_round: 1, title: 'Small step', note: 'Tiny step removed.' }
  assert.ok(!('force' in smallEvict.parameters.properties))
  const beforeState = new SidecarArchiveStore(dir).loadState('small-evict')!
  const originalTokens = beforeState.rounds[1].tokens
  const downstreamTokens = Object.values(beforeState.rounds).filter(r => r.round > 1 && !r.compacted).reduce((sum, r) => sum + r.tokens, 0)
  assert.ok(originalTokens < 20 && downstreamTokens > 0)
  const result = String(await smallEvict.execute(smallArgs, { agent: { session: smallSession } }))
  const smallState = new SidecarArchiveStore(dir).loadState('small-evict')!
  const noteTokens = smallState.evictions[0].noteTokens
  assert.ok(noteTokens > originalTokens)
  assert.match(result, /^Evicted #s1–#s1 as ev-1/)
  assert.ok(result.includes(`${originalTokens} -> ${noteTokens} tok (+${noteTokens - originalTokens} tok/step; cache reset ~${downstreamTokens} tok;`))
  assert.ok(!smallSession.deriveMessages().some(m => JSON.stringify(m.content).includes('tiny')))

  const session = new MockDshSession('demo-sess', sessionEventHooks)

  // Node 0: system prompt; Node 1: initial human task (step #s0)
  session.append(
    'system/message',
    { turn: 1, step: 1, message: { id: 'sys-0', role: 'system', content: [{ type: 'text', text: 'Base system prompt' }], source: { kind: 'system-prompt' } } },
    { surfaceOp: 'append' },
  )
  session.append(
    'user/message',
    { id: 'u-1', role: 'user', content: [{ type: 'text', text: 'Investigate benchmark regression in sglang' }], source: { kind: 'user' } },
    { surfaceOp: 'append' },
  )

  // Step 1 (assistant + tool/result) -> #s1
  session.append(
    'assistant/message',
    { turn: 1, step: 1, message: { id: 'a-1', role: 'assistant', content: [{ type: 'text', text: 'Running benchmark step 1.' }], source: { kind: 'model', provider: 'p', model: 'm' } } },
    { surfaceOp: 'append' },
  )
  session.append(
    'tool/result',
    { message: { id: 't-1', role: 'tool', toolCallId: 'c-1', content: [{ type: 'text', text: 'Step 1 benchmark log '.repeat(40) }], source: { kind: 'tool', callId: 'c-1' } } },
    { surfaceOp: 'append' },
  )

  // pre-step after tool/result MUST inject tail usage notice (active tool loop!)
  const preStep2: DshPreStepDecision = await preStepHooks[0](
    { agent: { session }, messages: [], turn: 1, step: 2 },
    async () => ({ kind: 'enter', messages: [] }),
  )
  assert.equal(preStep2.kind, 'enter')
  assert.equal(preStep2.messages.length, 1)
  const usageText2 = preStep2.messages[0].content[0].text || ''
  assert.match(usageText2, /\[Workbench \| next #s2 \| on desk: #s0–#s1\]/)
  // Commit that usage notice onto the surface (between #s1 and #s2)
  session.append('user/message', preStep2.messages[0], { surfaceOp: 'append' })

  // Step 2 (assistant + tool/result) -> #s2
  session.append(
    'assistant/message',
    { turn: 1, step: 2, message: { id: 'a-2', role: 'assistant', content: [{ type: 'text', text: 'Inspecting retry.py in step 2.' }], source: { kind: 'model', provider: 'p', model: 'm' } } },
    { surfaceOp: 'append' },
  )
  session.append(
    'tool/result',
    { message: { id: 't-2', role: 'tool', toolCallId: 'c-2', content: [{ type: 'text', text: 'Step 2 retry trace '.repeat(40) }], source: { kind: 'tool', callId: 'c-2' } } },
    { surfaceOp: 'append' },
  )

  // Step 3 (currently executing step calling wb_evict) -> #s3
  session.append(
    'assistant/message',
    { turn: 1, step: 3, message: { id: 'a-3', role: 'assistant', content: [{ type: 'text', text: 'Evicting steps 1-2 mid-turn.' }], source: { kind: 'model', provider: 'p', model: 'm' } } },
    { surfaceOp: 'append' },
  )

  // Verify system-prompt/assemble is byte-identical (empty) when there are no pins — no dynamic counts in system prompt!
  const asm1: DshPromptPresentation = { sections: [] }
  await assembleHooks[0](asm1, { agent: { session } }, async () => asm1)
  assert.equal(asm1.sections.length, 0)

  // Verify pre-step does NOT inject when a turn is closing (messages=[] and latest surface node is assistant/message)
  const closingDecision: DshPreStepDecision = await preStepHooks[0](
    { agent: { session }, messages: [], turn: 1, step: 4 },
    async () => ({ kind: 'enter', messages: [] }),
  )
  assert.equal(closingDecision.kind, 'enter')
  assert.equal(closingDecision.messages.length, 0, 'must not append usage notice when turn is closing')

  // Simulate surface failure -> wb_evict MUST fail loudly, NOT silently fake success
  const evictTool = registeredTools.get('wb_evict')!
  session.failNextAppend = true
  const failedEvict = await evictTool.execute(
    { from_round: 1, to_round: 2, title: 'Failed attempt', note: 'Should fail cleanly.' },
    { agent: { session } },
  )
  assert.match(String(failedEvict), /Failed to commit eviction/)

  // Real mid-turn wb_evict of #s1..#s2 -> sweeps intermediate usage notice into sourceEventSeqs including the initial task!
  const evictOut = await evictTool.execute(
    {
      from_round: 1,
      to_round: 2,
      title: 'Benchmark & retry logs',
      note: 'Benchmark finished cleanly; retry bug located in retry.py:42.',
    },
    { agent: { session } },
  )
  assert.match(String(evictOut), /Evicted #s1–#s2 as ev-1/)
  // Surface should now have: [system(0), evictNote(seq), step3Assistant(7)]
  const derivedTexts = session.deriveMessages().map(m =>
    typeof m.content === 'string' ? m.content : m.content.map(b => b.text || '').join('\n'),
  )
  assert.ok(derivedTexts.some(t => t.includes('Investigate benchmark regression in sglang')), 'initial task remains on desk')
  const retrievedInitial = await registeredTools.get('wb_retrieve')!.execute({ round: 0 }, { agent: { session } })
  assert.match(String(retrievedInitial), /Investigate benchmark regression in sglang/)
  assert.ok(derivedTexts.some(t => t.includes('[WORKBENCH NOTE ev-1 | #s1–#s2')), 'note replaced #s1-#s2')
  assert.ok(!derivedTexts.some(t => t.includes('Step 1 benchmark log')), 'step 1 noise removed from surface')

  // Pin lines from evicted #s1 -> now system-prompt/assemble injects ONLY pinned invariants with interpolate: false
  const pinTool = registeredTools.get('wb_pin')!
  await pinTool.execute({ round: 1, lines: '1-4', label: 'Benchmark header' }, { agent: { session } })

  const asm2: DshPromptPresentation = { sections: [] }
  await assembleHooks[0](asm2, { agent: { session } }, async () => asm2)
  assert.equal(asm2.sections.length, 1)
  assert.equal(asm2.sections[0].interpolate, false)
  assert.match(asm2.sections[0].text, /Workbench Pinned Invariants/)
  assert.match(asm2.sections[0].text, /Benchmark header/)
  assert.ok(!asm2.sections[0].text.includes('[Workbench Status]'), 'no dynamic status counts in system prompt')

  // Deep-frozen llm/stream observer records real breakdown + API usage + per-step verbatim details without mutating options
  const frozenOptions: DshGenerateOptions = deepFreeze({
    sessionId: 'demo-sess',
    model: 'deepseek-v4.1-flash-1017',
    provider: 'deepseek',
    system: `Base system prompt\n\n${asm2.sections[0].text}`,
    messages: session.deriveMessages(),
  })
  let zeroArgs = false
  for await (const _chunk of streamHooks[0](frozenOptions, async function* (...nextArgs: unknown[]) {
    zeroArgs = nextArgs.length === 0
    yield { type: 'text', delta: 'ok' }
    yield {
      type: 'finish',
      usage: {
        inputTokens: 400,
        cacheReadTokens: 1_200,
        cacheWriteTokens: 0,
        outputTokens: 150,
      },
    }
  })) {
    // consume
  }
  assert.equal(zeroArgs, true)

  // Simulate 95% fallback compaction compacting both ev-1 note and earlier history
  const surfaceBeforeCompact = session.surface.nodes
  const compactTargets = surfaceBeforeCompact.slice(1, surfaceBeforeCompact.length) // keep node 0 system prompt
  session.append(
    'user/message',
    {
      id: 'compact-summary-1',
      role: 'user',
      content: [{ type: 'text', text: 'Compaction summary of earlier work.' }],
      source: { kind: 'compaction' },
    },
    {
      surfaceOp: { op: 'replace', startSeq: compactTargets[0], endSeq: compactTargets[compactTargets.length - 1] },
      sourceEventSeqs: compactTargets,
    },
  )

  // Next pre-step should include the concise 1-line [Workbench Archive] pointer, NOT dump old eviction notes verbatim!
  const postCompactPreStep: DshPreStepDecision = await preStepHooks[0](
    {
      agent: { session },
      messages: [createWorkbenchUserMessage('Next user follow-up', 'user', 'usage-line')],
      turn: 2,
      step: 1,
    },
    async () => ({
      kind: 'enter',
      messages: [{ id: 'u-2', role: 'user', content: [{ type: 'text', text: 'Continue fixing retry.py' }], source: { kind: 'user' } }],
    }),
  )
  assert.equal(postCompactPreStep.kind, 'enter')
  const postCompactNotice = postCompactPreStep.messages[postCompactPreStep.messages.length - 1].content[0].text || ''
  assert.match(postCompactNotice, /\[Workbench Archive\] Earlier steps through #s3/)
  assert.ok(!postCompactNotice.includes('Benchmark finished cleanly'), 'old eviction note text must NOT be dumped verbatim after 95% compaction')

  // Pins still survive 95% compaction intact!
  const asm3: DshPromptPresentation = { sections: [] }
  await assembleHooks[0](asm3, { agent: { session } }, async () => asm3)
  assert.equal(asm3.sections.length, 1)
  assert.match(asm3.sections[0].text, /Benchmark header/)

  // Web API checks: GET /session, GET /replay.html, and POST /restore removed (404)
  const routeHandler = routes[0].handler
  const resJson = createMockRes()
  await routeHandler(createMockReq('GET', '/api/context-workbench/session/demo-sess'), resJson)
  assert.equal(resJson.statusCode, 200)
  const parsed = JSON.parse(resJson.getBody())
  assert.equal(parsed.ok, true)
  assert.equal(parsed.state.evictions[0].surfaceApplied, true)
  assert.equal(parsed.state.evictions[0].compacted, true)
  assert.equal(parsed.state.stats.compactCount, 1)
  assert.ok(parsed.costSummary, 'session API should include costSummary')
  assert.equal(parsed.costSummary.currency, 'CNY')
  assert.equal(parsed.costSummary.pricingLabel, 'DeepSeek')
  assert.equal(parsed.costSummary.apiMeasuredSteps, 1)
  assert.equal(parsed.costSummary.totalPromptTokens, 1_600)
  assert.equal(parsed.costSummary.totalCacheReadTokens, 1_200)
  assert.ok(Math.abs(parsed.costSummary.overallCacheHitRate - 0.75) < 1e-6)
  const tailEngine = new WorkbenchEngine({ dataDir: dir, enableOnlinePricing: false })
  assert.match(tailEngine.buildTailUsageMessage('demo-sess')?.content[0].text ?? '', /last cache hit: 75%/)
  assert.ok(parsed.costSummary.actualTotalCostCny > 0)
  assert.ok(parsed.costSummary.baselineTotalCostCny >= parsed.costSummary.actualTotalCostCny)

  const resRound0 = createMockRes()
  await routeHandler(createMockReq('GET', '/api/context-workbench/session/demo-sess/round/0'), resRound0)
  assert.equal(resRound0.statusCode, 200)
  assert.match(resRound0.getBody(), /Investigate benchmark regression/)

  const resReplay = createMockRes()
  await routeHandler(createMockReq('GET', '/api/context-workbench/session/demo-sess/replay.html'), resReplay)
  assert.equal(resReplay.statusCode, 200)
  const replayHtml = resReplay.getBody()
  for (const marker of ['barScaleMax', 'data-playback-bar', '播放回放']) assert.ok(replayHtml.includes(marker))
  assert.match(replayHtml, /上下文工作台 · 会话回放/)
  assert.match(replayHtml, /轮次分割（竖虚线）/)
  assert.match(replayHtml, /缓存命中率/)
  assert.match(replayHtml, /实际累计花费/)
  assert.match(replayHtml, /不用工作台理论花费/)
  assert.match(replayHtml, /¥/)
  assert.ok(!replayHtml.includes('原始累加体积'), 'removed redundant raw volume card')
  assert.ok(!replayHtml.includes('累计收走 / 固定取回'), 'removed redundant evict/pin summary card')
  assert.match(replayHtml, /function polylinePath/)
  assert.ok(!replayHtml.includes('smoothPath'), 'replay chart must use straight polylines, not Bezier curves')
  assert.match(replayHtml, /系统提示/)
  assert.match(replayHtml, /常驻固定/)
  assert.match(replayHtml, /对话内容/)
  assert.match(replayHtml, /工具输出/)
  assert.match(replayHtml, /工作台便条/)
  assert.match(replayHtml, /detail-drawer/)
  assert.match(replayHtml, /stepDetails/)
  assert.ok(!replayHtml.includes('指令回复'), 'replay should use simplified 5-category labels')
  assert.ok(!replayHtml.includes('用量行'), 'replay should not show standalone usage-line category')
  assert.equal(parsed.state.snapshots[0].conversationTurn, 1)

  // Step detail API: returns exact 5-bucket verbatim content for step 1, 404 for unknown step
  const resStep1 = createMockRes()
  await routeHandler(createMockReq('GET', '/api/context-workbench/session/demo-sess/step/1'), resStep1)
  assert.equal(resStep1.statusCode, 200)
  const step1Body = JSON.parse(resStep1.getBody())
  assert.equal(step1Body.ok, true)
  assert.equal(step1Body.detail.turn, 1)
  assert.ok(!step1Body.detail.fallback)
  assert.equal(step1Body.detail.segments.system.length, 1)
  assert.match(step1Body.detail.segments.system[0].content, /Base system prompt/)
  assert.ok(!step1Body.detail.segments.system[0].content.includes('Workbench Pinned Invariants'), 'system detail must separate out pins')
  assert.equal(step1Body.detail.segments.pin.length, 1)
  assert.equal(step1Body.detail.segments.pin[0].title, 'Benchmark header')
  assert.ok(step1Body.detail.segments.note.some((n: { tag?: string; content: string }) => n.tag === '语义便条' && n.content.includes('ev-1')))
  assert.ok(step1Body.detail.segments.dialog.some((d: { content: string }) => d.content.includes('Investigate benchmark regression in sglang')))

  const resStepMissing = createMockRes()
  await routeHandler(createMockReq('GET', '/api/context-workbench/session/demo-sess/step/999'), resStepMissing)
  assert.equal(resStepMissing.statusCode, 404)

  // Legacy fallback: removing step-1.json still returns graceful fallback detail with pins
  rmSync(join(dir, 'demo-sess', 'steps', 'step-1.json'), { force: true })
  const resStep1Fallback = createMockRes()
  await routeHandler(createMockReq('GET', '/api/context-workbench/session/demo-sess/step/1'), resStep1Fallback)
  assert.equal(resStep1Fallback.statusCode, 200)
  const fallbackBody = JSON.parse(resStep1Fallback.getBody())
  assert.equal(fallbackBody.detail.fallback, true)
  assert.equal(fallbackBody.detail.segments.pin.length, 1)

  const resRestore = createMockRes()
  await routeHandler(createMockReq('POST', '/api/context-workbench/session/demo-sess/restore', { note_id: 'ev-1' }), resRestore)
  assert.equal(resRestore.statusCode, 404, 'manual restore route should be disabled')

  dispose()
})

test('registerWorkbenchRoutes supports deferred Cordis ctx.inject(["webServer"]) when webServer initializes later', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-deferred-ws-'))
  const deferredCallbacks: Array<(c: DshContextLike) => void> = []
  const routes: DshWebServerRoute[] = []

  const mockCtx: DshContextLike = {
    get: () => undefined,
    inject(deps, cb) {
      if (deps.includes('webServer')) deferredCallbacks.push(cb)
    },
  }

  const dispose = apply(mockCtx, { dataDir: dir })
  assert.equal(routes.length, 0)
  assert.equal(deferredCallbacks.length, 1)

  // Simulate webServer becoming ready later
  deferredCallbacks[0]({
    get(name) {
      if (name === 'webServer') {
        return {
          register(route: DshWebServerRoute) {
            routes.push(route)
            return () => {}
          },
        }
      }
      return undefined
    },
  })

  assert.equal(routes.length, 1)
  assert.equal(routes[0].path, '/api/context-workbench')
  dispose()
})

test('pricing helpers compute exact RMB cache hit rate, actual cost, counterfactual baseline cost, and lean 3-card UI', () => {
  const dsPricing = resolveModelPricing('deepseek-v4.1-flash-1017')
  assert.equal(dsPricing.label, 'DeepSeek')
  assert.equal(dsPricing.currency, 'CNY')
  assert.equal(dsPricing.inputPerMillion, 2.0)
  assert.equal(dsPricing.cacheReadPerMillion, 0.2)
  assert.equal(dsPricing.outputPerMillion, 3.0)

  const opus5Pricing = resolveModelPricing('claude-opus-5-5')
  assert.equal(opus5Pricing.inputPerMillion, 28.8)
  assert.equal(opus5Pricing.cacheReadPerMillion, 1.44)
  assert.equal(opus5Pricing.cacheWritePerMillion, 36.0)
  assert.equal(opus5Pricing.outputPerMillion, 144.0)

  // DSH canonical TokenUsage: inputTokens is uncached input
  const dshUsage = normalizeRawUsage({
    inputTokens: 20_000,
    cacheReadTokens: 80_000,
    cacheWriteTokens: 0,
    outputTokens: 1_000,
  })!
  assert.equal(dshUsage.totalPromptTokens, 100_000)
  assert.ok(Math.abs(dshUsage.cacheHitRate - 0.8) < 1e-9)
  const expectedActual = (20_000 * 2.0 + 80_000 * 0.2 + 1_000 * 3.0) / 1_000_000
  assert.ok(Math.abs(computeUsageCostCny(dshUsage, dsPricing) - expectedActual) < 1e-12)

  // OpenAI snake_case prompt_tokens includes cached_tokens
  const oaUsage = normalizeRawUsage({
    prompt_tokens: 10_000,
    cached_tokens: 7_500,
    completion_tokens: 500,
  })!
  assert.equal(oaUsage.uncachedInputTokens, 2_500)
  assert.equal(oaUsage.cacheReadTokens, 7_500)
  assert.equal(oaUsage.totalPromptTokens, 10_000)
  assert.ok(Math.abs(oaUsage.cacheHitRate - 0.75) < 1e-9)

  // Counterfactual baseline: continuous step hits full previous prompt in cache, pays uncached only for delta
  const baseStep = computeBaselineStepCostCny({
    baselinePromptTokens: 150_000,
    prevBaselinePromptTokens: 120_000,
    outputTokens: 1_000,
    cacheLikelyExpired: false,
    isFirstStep: false,
    pricing: dsPricing,
    actualUsedCacheWrite: false,
  })
  assert.equal(baseStep.baselineCacheReadTokens, 120_000)
  assert.equal(baseStep.baselineUncachedTokens, 30_000)
  const expectedBase = (120_000 * 0.2 + 30_000 * 2.0 + 1_000 * 3.0) / 1_000_000
  assert.ok(Math.abs(baseStep.baselineCostCny - expectedBase) < 1e-12)

  // Client bundle uses straight polylines, RMB currency, and keeps only the 3 clean top metric cards
  const clientSrc = readFileSync(new URL('../../src/client.js', import.meta.url), 'utf8')
  assert.match(clientSrc, /function polylinePath/)
  assert.ok(!clientSrc.includes('smoothPath'), 'client.js must not use Bezier smoothPath')
  assert.match(clientSrc, /function fmtRmb/)
  assert.match(clientSrc, /缓存命中率/)
  assert.match(clientSrc, /实际累计花费/)
  assert.match(clientSrc, /不用工作台理论花费/)
  assert.ok(!clientSrc.includes('原始累加体积'), 'client.js should not render redundant raw volume card')
  assert.ok(!clientSrc.includes('累计收走 / 固定取回'), 'client.js should not render redundant evict/pin summary card')
  assert.match(clientSrc, /cw-dsh-styles-v\d+/)
  assert.match(clientSrc, /minmax\(0, 1\.15fr\)/)
  assert.match(clientSrc, /overflow-wrap: anywhere/)
  assert.ok(clientSrc.indexOf('data-playback-bar') > clientSrc.indexOf("className: 'cw-seg-pills'"), 'playback bar should appear below breakdown pills')
  assert.match(clientSrc, /cw-detail-drawer/)
  assert.match(clientSrc, /\/step\//)
  assert.match(clientSrc, /对话内容/)
  assert.match(clientSrc, /工具输出/)
  assert.match(clientSrc, /工作台便条/)
  assert.ok(!clientSrc.includes('指令回复'), 'client.js should use simplified 5-category labels')
  assert.ok(!clientSrc.includes('用量行'), 'client.js should not show standalone usage-line category')
})


test('failed and empty retry streams discard their snapshot and detail', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-retry-'))
  try {
    let hook: (...args: any[]) => AsyncIterable<unknown> = () => { throw new Error('missing hook') }
    const ctx = {
      on(event: string, listener: (...args: any[]) => any) { if (event === 'llm/stream') hook = listener; return () => {} },
      systemPrompt: { section() { return () => {} } },
      tools: { register() { return () => {} } },
      get() { return undefined },
    } as unknown as DshContextLike
    const dispose = apply(ctx, { dataDir: dir })
    const opts = { sessionId: 'retry', messages: [] }
    const consume = async (stream: AsyncIterable<unknown>) => { for await (const _ of stream) { /* consume */ } }
    await assert.rejects(consume(hook(opts, async function* () { throw new Error('network'); yield {} })), /network/)
    await consume(hook(opts, async function* () { yield { type: 'finish', usage: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 } } }))
    const store = new SidecarArchiveStore(dir)
    assert.equal(store.loadState('retry')?.snapshots.length, 0)
    assert.equal(store.loadState('retry')?.stats.totalModelCalls, 0)
    assert.equal(existsSync(join(dir, 'retry', 'steps', 'step-1.json')), false)
    await consume(hook(opts, async function* () { yield { type: 'text', delta: 'ok' }; yield { usage: { inputTokens: 0, outputTokens: 0 } } }))
    assert.equal(store.loadState('retry')?.snapshots.length, 1)
    dispose()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('historical retries are pruned with details remapped and native totals align legacy usage', () => {
  const root = mkdtempSync(join(tmpdir(), 'wb-native-'))
  try {
    const dir = join(root, 'context-workbench')
    const engine = new WorkbenchEngine({ dataDir: dir })
    const id = 'session-test'
    const opts = { sessionId: id, model: 'deepseek', messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }] } as DshGenerateOptions
    engine.observeLlmCall(opts, id)
    engine.observeLlmCall(opts, id)
    engine.recordLlmUsage(id, { inputTokens: 0, outputTokens: 0 }, 'deepseek', undefined, 2)
    engine.observeLlmCall(opts, id)
    engine.recordLlmUsage(id, { inputTokens: 10, cacheReadTokens: 90, outputTokens: 5 }, 'deepseek', undefined, 3)
    const store = new SidecarArchiveStore(dir)
    const lastDetail = store.readStepDetail(id, 3)
    const fresh = new WorkbenchEngine({ dataDir: dir })
    const state = fresh.getOrCreateSession(id)
    assert.deepEqual(state.snapshots.map(s => s.turn), [1, 2])
    assert.equal(state.stats.totalModelCalls, 2)
    assert.deepEqual(store.readStepDetail(id, 2), { ...lastDetail, turn: 2 })
    assert.equal(existsSync(join(dir, id, 'steps', 'step-3.json')), false)
    const withoutNative = fresh.computeCostSummary(state)
    assert.equal(withoutNative.overallCacheHitRate, 0.9)
    const nativeDir = join(root, 'storages', 'session_projcache', 'sessions')
    mkdirSync(nativeDir, { recursive: true })
    writeFileSync(join(nativeDir, `${id}.json`), JSON.stringify({ record: { rows: { tokenUsage: { val: { totals: { uncachedInputTokens: 102940, cacheReadTokens: 198144, cacheWriteTokens: 0, outputTokens: 3000 } } } } } }))
    const summary = fresh.computeCostSummary(state)
    assert.equal(summary.totalPromptTokens, 301084)
    assert.equal(summary.overallCacheHitRate, 198144 / 301084)
    assert.equal(summary.totalOutputTokens, 3000)
    assert.equal(summary.dshTotalsSynced, true)
    assert.equal(summary.apiMeasuredSteps, 1)
    assert.ok(summary.actualTotalCostCny > 0 && Number.isFinite(summary.baselineTotalCostCny))
    // Regression: legacy step without `usage` before a DeepSeek step must use DeepSeek pricing (¥2/1M),
    // never DEFAULT_PRICING (¥14.4/1M) which would wildly inflate baselineTotalCostCny.
    const legacyState = fresh.getOrCreateSession(id)
    delete legacyState.snapshots[0].usage
    legacyState.snapshots[0].deskTokens = 20_000
    legacyState.snapshots[0].rawTokens = 20_000
    const legacySummary = fresh.computeCostSummary(legacyState)
    assert.equal(legacySummary.pricingLabel, 'DeepSeek')
    assert.ok(
      legacySummary.baselineTotalCostCny < 0.35,
      `expected DeepSeek-priced baseline < ¥0.35, got ¥${legacySummary.baselineTotalCostCny}`,
    )
  } finally { rmSync(root, { recursive: true, force: true }) }
})


test('consolidates surface notes without double-counting and rejects partial overlap', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-merge-'))
  const engine = new WorkbenchEngine({ dataDir: dir })
  const session = new MockDshSession('merge', [(s, e) => engine.acceptSessionEvent(s, e)])
  session.append('system/message', { message: { role: 'system', content: 'system' } }, { surfaceOp: 'append' })
  const initial = 'Initial request preserved verbatim: αβγ.'
  session.append('user/message', { id: 'u', role: 'user', content: [{ type: 'text', text: initial }], source: { kind: 'user' } }, { surfaceOp: 'append' })
  for (let i = 1; i <= 5; i++) {
    session.append('assistant/message', { message: { role: 'assistant', content: `Step ${i} ${'large content '.repeat(200)}` } }, { surfaceOp: 'append' })
  }
  const evict = (from_round: number, to_round: number) => engine.evict({ sessionId: session.id, dshSession: session, from_round, to_round, title: 'summary', note: 'short summary' })
  assert.equal(evict(1, 2).ok, true)
  assert.match(engine.retrieve({ sessionId: session.id, round: 0 }).content ?? '', /Initial request preserved verbatim: αβγ\./)
  assert.ok(JSON.stringify(session.deriveMessages()).includes(initial))
  assert.equal(evict(3, 4).ok, true)
  const partial = evict(2, 3)
  assert.equal(partial.ok, false)
  assert.match(partial.message, /partially overlaps ev-1/)
  assert.match(partial.message, /Expand your range to #s1–#s4/)
  const state = engine.getOrCreateSession(session.id)
  const old = [...state.evictions]
  const raw = [1, 2, 3, 4].reduce((n, r) => n + state.rounds[r].tokens, 0)
  const beforeSaved = state.stats.evictTokensSaved
  const result = evict(1, 4)
  assert.equal(result.ok, true, result.message)
  assert.match(result.message, /merged 2 prior note\(s\)/)
  assert.equal(old[0].mergedInto, 'ev-3')
  assert.equal(old[1].mergedInto, 'ev-3')
  assert.equal(result.note!.originalTokens, raw)
  assert.equal(state.stats.evictTokensSaved - beforeSaved, Math.max(0, old[0].noteTokens + old[1].noteTokens - result.note!.noteTokens))
  assert.equal(state.evictions.filter(e => !e.compacted && !e.mergedInto).reduce((n, e) => n + Math.max(0, e.originalTokens - e.noteTokens), 0), Math.max(0, raw - result.note!.noteTokens))
  const last = session.snapshotEvents().at(-1)!
  assert.deepEqual(last.sourceEventSeqs, [old[0].noteSeq, old[1].noteSeq])
  const observed = engine.observeLlmCall({ messages: session.deriveMessages() }, session.id)
  assert.equal(observed.breakdown.rawUnprojectedTokens, observed.breakdown.totalDeskTokens + Math.max(0, raw - result.note!.noteTokens))
  assert.match(readFileSync(engine.store.getIndexPath(session.id), 'utf8'), /evicted \(ev-3\)/)
})

test('client retains dense chart fixes', () => {
  const client = readFileSync(join(process.cwd(), 'src/client.js'), 'utf8')
  assert.match(client, /cw-dsh-styles-v\d+/)
  assert.match(client, /visibleTicks/)
  for (const marker of ['barScaleMax', 'data-playback-bar', '播放回放']) assert.ok(client.includes(marker))
})


test('initial prompt is archived immediately and round zero can be pinned and evicted', () => {
  const engine = new WorkbenchEngine({ dataDir: mkdtempSync(join(tmpdir(), 'wb-zero-')) })
  const session = new MockDshSession('zero', [(s, e) => engine.acceptSessionEvent(s, e)])
  const initial = 'Original task: preserve αβγ verbatim.'
  session.append('user/message', { id: 'u', role: 'user', content: [{ type: 'text', text: initial }], source: { kind: 'user' } }, { surfaceOp: 'append' })
  assert.match(engine.buildTailUsageMessage(session.id)?.content[0].text ?? '', /next #s1 \| on desk: #s0/)
  assert.match(readFileSync(engine.store.getRoundFilePath(session.id, 0), 'utf8'), /preserve αβγ verbatim/)
  for (let i = 1; i <= 2; i++) session.append('assistant/message', { message: { role: 'assistant', content: `Step ${i}` } }, { surfaceOp: 'append' })
  assert.equal(engine.evict({ sessionId: session.id, dshSession: session, from_round: 1, to_round: 1, title: 'step', note: 'note' }).ok, true)
  assert.ok(JSON.stringify(session.deriveMessages()).includes(initial))
  assert.equal(engine.pin({ sessionId: session.id, round: 0 }).ok, true)
  assert.equal(engine.evict({ sessionId: session.id, dshSession: session, from_round: 0, to_round: 0, title: 'task', note: 'moved on' }).ok, true)
  assert.ok(!JSON.stringify(session.deriveMessages()).includes(initial))
  assert.ok(engine.retrieve({ sessionId: session.id, round: 0 }).content?.includes(initial))
})

test('counterfactual skips pure workbench actions, removes overhead and keeps the last business cache clock', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-baseline-v2-'))
  try {
    const engine = new WorkbenchEngine({ dataDir: dir, enableOnlinePricing: false, cacheTtlSeconds: 300 })
    const id = 'v2'
    const opts = { messages: [{ role: 'user', content: 'hello' }] } as DshGenerateOptions
    for (let i = 0; i < 3; i++) {
      engine.observeLlmCall(opts, id)
      engine.recordLlmUsage(id, { inputTokens: i === 2 ? 600 : 1000, outputTokens: 100 }, 'deepseek')
    }
    const state = engine.getOrCreateSession(id)
    state.snapshots[0].timestamp = '2026-01-01T00:00:00Z'
    state.snapshots[1].timestamp = '2026-01-01T00:04:00Z'
    state.snapshots[2].timestamp = '2026-01-01T00:06:00Z'
    state.snapshots[2].breakdown.pinTokens = 20
    state.snapshots[2].breakdown.usageLineTokens = 10
    state.snapshots[2].breakdown.retrievedTokens = 50
    const store = new SidecarArchiveStore(dir)
    const raw = '=== Step #s2 ===\n\n[assistant]\n{"type":"tool-call","name":"wb_evict","arguments":"{}"}\n\n[tool]\nok'
    const file = store.writeRoundArchive(id, 2, raw)
    state.rounds[2] = { round: 2, createdAt: '', messageCount: 2, tokens: 0, roleSummary: 'assistant→tool', ...file, preview: '' }
    engine.computeCostSummary(state)
    const [first, skipped, last] = state.snapshots
    assert.equal(skipped.isWorkbenchOnlyStep, true)
    assert.equal(skipped.usage!.baselineSkipped, true)
    assert.equal(skipped.usage!.baselineCostCny, 0)
    assert.ok(skipped.usage!.actualCostCny > 0)
    assert.equal(skipped.usage!.baselinePromptTokens, first.usage!.baselinePromptTokens)
    assert.equal(last.usage!.baselineCacheReadTokens, 0)
    assert.ok(last.usage!.baselinePromptTokens < first.usage!.baselinePromptTokens)
    assert.ok(last.workbenchOverheadTokens! > 80)
    assert.equal(last.usage!.baselinePromptTokens, 600 - last.workbenchOverheadTokens!)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('native multi-model buckets use each model rate', () => {
  const root = mkdtempSync(join(tmpdir(), 'wb-multi-'))
  try {
    const engine = new WorkbenchEngine({ dataDir: join(root, 'context-workbench'), enableOnlinePricing: false })
    const id = 'multi'
    engine.observeLlmCall({ messages: [{ role: 'user', content: 'hello' }] } as DshGenerateOptions, id)
    const dir = join(root, 'storages', 'session_projcache', 'sessions')
    mkdirSync(dir, { recursive: true })
    const bucket = { uncached: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 0 }
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ record: { rows: {
      tokenUsage: { val: { totals: { uncachedInputTokens: 2_000_000, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 } } },
      contextTimeline: { val: { cost: { deepseek: { deepseek: { peak: bucket } }, anthropic: { 'claude-sonnet': { off: bucket } } } } },
    } } }))
    const summary = engine.computeCostSummary(engine.getOrCreateSession(id))
    assert.ok(Math.abs(summary.actualTotalCostCny - (2 + 21.6)) < 1e-9)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('mixed workbench and business tools retain the step and subtract workbench output', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-mixed-'))
  try {
    const engine = new WorkbenchEngine({ dataDir: dir, enableOnlinePricing: false })
    const id = 'mixed'
    engine.observeLlmCall({ messages: [{ role: 'user', content: 'x' }] } as DshGenerateOptions, id)
    engine.recordLlmUsage(id, { inputTokens: 1000, outputTokens: 300 }, 'deepseek')
    const state = engine.getOrCreateSession(id)
    const archive = ['=== Step #s1 ===', '', '[assistant]', '{"type":"tool-call","name":"wb_pin","arguments":"{}"}', '{"type":"tool-call","name":"read","arguments":"{}"}', '', '[tool]', 'pinned', '', '[tool]', 'business result'].join('\n')
    const info = new SidecarArchiveStore(dir).writeRoundArchive(id, 1, archive)
    state.rounds[1] = { round: 1, createdAt: '', messageCount: 3, tokens: 0, roleSummary: 'assistant→tool', ...info, preview: '' }
    engine.computeCostSummary(state)
    const snap = state.snapshots[0]
    assert.equal(snap.isWorkbenchOnlyStep, false)
    assert.equal(snap.usage!.baselineSkipped, false)
    assert.ok(snap.wbOutputTokensEst! > 0)
    const expected = computeBaselineStepCostCny({ baselinePromptTokens: snap.usage!.baselinePromptTokens, prevBaselinePromptTokens: 0, outputTokens: 300 - snap.wbOutputTokensEst!, cacheLikelyExpired: false, isFirstStep: true, pricing: resolveModelPricing('deepseek'), actualUsedCacheWrite: false })
    assert.ok(Math.abs(snap.usage!.baselineCostCny - expected.baselineCostCny) < 1e-12)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('step details recover an unarchived pure workbench response only from an unchanged dialog prefix', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-detail-fallback-'))
  try {
    const engine = new WorkbenchEngine({ dataDir: dir, enableOnlinePricing: false })
    const id = 'fallback'
    const opts = { messages: [{ role: 'user', content: 'hello' }] } as DshGenerateOptions
    engine.observeLlmCall(opts, id)
    engine.recordLlmUsage(id, { inputTokens: 1000, outputTokens: 20 }, 'deepseek')
    engine.observeLlmCall(opts, id)
    engine.recordLlmUsage(id, { inputTokens: 1100, outputTokens: 20 }, 'deepseek')
    const store = new SidecarArchiveStore(dir)
    const detail = store.readStepDetail(id, 2)!
    detail.segments.dialog.push({ title: '助手回复', tag: '助手', tokens: 10, content: '[调用工具 wb_pin]\n{"round":1}' })
    detail.segments.tool.push({ title: '工具输出 · wb_pin', tag: '工具输出', tokens: 10, content: 'pinned' })
    store.writeStepDetail(id, 2, detail)
    const state = engine.getOrCreateSession(id)
    engine.computeCostSummary(state)
    assert.equal(state.snapshots[0].isWorkbenchOnlyStep, true)
    assert.equal(state.snapshots[0].usage!.baselineCostCny, 0)
    assert.ok(state.snapshots[1].workbenchOverheadTokens! >= 10)
    detail.segments.dialog[0].content = 'different prefix'
    store.writeStepDetail(id, 2, detail)
    delete state.snapshots[0].isWorkbenchOnlyStep
    engine.computeCostSummary(state)
    assert.equal(state.snapshots[0].isWorkbenchOnlyStep, undefined)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})


test('session paths are contained and archive reads do not create directories', () => {
  const root = mkdtempSync(join(tmpdir(), 'wb-path-'))
  try {
    const store = new SidecarArchiveStore(root)
    assert.equal(sanitizeSessionId('..'), 'default')
    assert.equal(sanitizeSessionId('.'), 'default')
    for (const id of ['..', '.', '../evil']) {
      const safe = sanitizeSessionId(id)
      assert.ok(safe && !safe.startsWith('.') && !safe.includes('..'))
      const rel = relative(root, store.getSessionDir(id))
      assert.ok(rel && rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\') && !isAbsolute(rel))
    }
    assert.equal(store.loadState('unknown'), null)
    assert.equal(store.readStepDetail('unknown', 1), null)
    assert.equal(store.readRoundLines('unknown', 1), null)
    assert.equal(existsSync(join(root, 'unknown')), false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('web handles malformed session IDs and unexpected failures', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wb-web-errors-'))
  try {
    const engine = new WorkbenchEngine({ dataDir: root, enableOnlinePricing: false })
    const res = createMockRes()
    await handleWorkbenchRequest(engine, createMockReq('GET', '/api/context-workbench/session/%E0%A4%A'), res)
    assert.equal(res.statusCode, 400)
    assert.deepEqual(JSON.parse(res.getBody()), { ok: false, error: 'Invalid session ID' })
    engine.listSessions = () => { throw new Error('failure') }
    const errorRes = createMockRes()
    await handleWorkbenchRequest(engine, createMockReq('GET', '/api/context-workbench/sessions'), errorRes)
    assert.equal(errorRes.statusCode, 500)
    assert.deepEqual(JSON.parse(errorRes.getBody()), { ok: false, error: 'Internal server error' })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('replay escapes dynamic eviction and pin text and protects script data', () => {
  const root = mkdtempSync(join(tmpdir(), 'wb-replay-escape-'))
  try {
    const engine = new WorkbenchEngine({ dataDir: root, enableOnlinePricing: false })
    const state = engine.getOrCreateSession('x')
    const hostile = '<img src=x onerror=alert(1)></script><script>alert(1)</script>'
    state.evictions.push({ title: hostile, note: hostile, archiveFiles: [hostile] } as typeof state.evictions[number])
    state.pins.push({ label: hostile, content: hostile, lines: hostile, archiveFile: hostile } as typeof state.pins[number])
    const html = renderWorkbenchReplayHtml(state, 256000)
    for (const expr of ['ev.title', 'ev.note', "ev.archiveFiles.join('、')", 'p.label', 'p.lines', 'p.content.slice(0, 420)', 'p.archiveFile']) {
      assert.ok(html.includes(`escHtml(${expr})`), expr)
    }
    assert.doesNotMatch(html, /<img src=x onerror=alert\(1\)>/)
    assert.equal((html.match(/<\/script>/g) || []).length, 1)
    assert.match(html, /replace\(\/"\/g, '&quot;'\).*replace\(\/'\/g, '&#39;'\)/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('DSH model context window drives usage, projection and web responses', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wb-window-'))
  try {
    const engine = new WorkbenchEngine({ dataDir: join(root, 'workbench'), contextWindowTokens: 256000, enableOnlinePricing: false })
    const cache = join(root, 'storages', 'session_projcache', 'sessions')
    mkdirSync(cache, { recursive: true })
    writeFileSync(join(cache, 'demo.json'), JSON.stringify({ record: { rows: { contextPressure: { val: { contextWindow: 1048576 } } } } }))
    assert.equal(engine.getSessionContextWindowTokens('demo'), 1048576)
    assert.match(engine.buildTailUsageMessage('demo')?.content[0].text ?? '', /1,?049K|1049K/)
    const result = engine.projectRequest({ messages: [{ role: 'user', content: 'hello' }] }, 'demo')
    assert.equal(result.breakdown.occupancyRatio, result.breakdown.totalDeskTokens / 1048576)
    const res = createMockRes()
    await handleWorkbenchRequest(engine, createMockReq('GET', '/api/context-workbench/session/demo'), res)
    assert.equal(JSON.parse(res.getBody()).contextWindowTokens, 1048576)
    const replay = createMockRes()
    await handleWorkbenchRequest(engine, createMockReq('GET', '/api/context-workbench/session/demo/replay.html'), replay)
    assert.match(replay.getBody(), /"contextWindowTokens":1048576/)
    rmSync(join(cache, 'demo.json'))
    assert.equal(engine.getSessionContextWindowTokens('demo'), 1048576)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
