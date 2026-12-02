import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { apply } from '../src/index.js'
import type {
  DshContextLike,
  DshPreStepDecision,
  DshSessionEvent,
  DshSessionLike,
  DshToolDefinition,
} from '../src/dsh-types.js'

function resolveDshModule(pkgName: string, envVar: string): string | null {
  const fromEnv = process.env[envVar]
  if (fromEnv && existsSync(fromEnv)) return fromEnv
  const nodeModulesDir = process.env.DSH_NODE_MODULES_DIR
  if (nodeModulesDir) {
    const candidate = join(nodeModulesDir, pkgName, 'lib', 'index.js')
    if (existsSync(candidate)) return candidate
  }
  try {
    const req = createRequire(import.meta.url)
    return req.resolve(pkgName)
  } catch {
    return null
  }
}

test('Real @deepseek-ai/dsh-session integration: wb_evict surfaceOp replace & agent/pre-step pass strict DSH Session validation', async (t) => {
  const realDshSessionPath = resolveDshModule('@deepseek-ai/dsh-session', 'DSH_SESSION_MODULE_PATH')
  const realDshLlmPath = resolveDshModule('@deepseek-ai/dsh-llm', 'DSH_LLM_MODULE_PATH')
  if (!realDshSessionPath || !realDshLlmPath) {
    t.skip('Local @deepseek-ai/dsh-session not found (set DSH_NODE_MODULES_DIR to run)')
    return
  }

  const dshSessionMod = await import(pathToFileURL(realDshSessionPath).href)
  const dshLlmMod = await import(pathToFileURL(realDshLlmPath).href)

  const dir = mkdtempSync(join(tmpdir(), 'wb-real-dsh-test-'))
  const registeredTools = new Map<string, DshToolDefinition>()
  const listeners = new Map<string, Array<(...args: any[]) => any>>()

  const mockCtx: DshContextLike = {
    systemPrompt: { section: () => () => {} },
    tools: {
      register(tool) {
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
  }

  const dispose = apply(mockCtx, {
    dataDir: dir,
    minEvictTokens: 20,
    contextWindowTokens: 10_000,
    warnThresholdRatio: 0.3,
  })

  const sessionEventHooks = listeners.get('session/event') || []
  const preStepHooks = listeners.get('agent/pre-step') || []
  const streamHooks = listeners.get('llm/stream') || []

  // Create a REAL @deepseek-ai/dsh-session Session instance
  const realSession = dshSessionMod.Session.create(dshSessionMod.SessionId('real-dsh-sess'))
  const emitToHooks = (ev: DshSessionEvent) => {
    for (const fn of sessionEventHooks) fn(realSession as unknown as DshSessionLike, ev)
  }

  const appendAndEmit = (type: string, data: unknown, meta?: unknown) => {
    const ev = meta ? realSession.append(type, data, meta) : realSession.append(type, data)
    emitToHooks(ev)
    return ev
  }

  // Node 0: system/message
  appendAndEmit(
    'system/message',
    { turn: 1, step: 1, message: dshLlmMod.createSystemMessage('System rules') },
    { surfaceOp: 'append' },
  )
  // Node 1: initial human task
  appendAndEmit(
    'user/message',
    dshLlmMod.createUserMessage({ content: [{ type: 'text', text: 'Fix bug in server.py' }], source: { kind: 'user' } }),
    { surfaceOp: 'append' },
  )

  // Step 1 (#s1): assistant + tool/result
  const call1 = 'call-1'
  appendAndEmit(
    'assistant/message',
    {
      turn: 1,
      step: 1,
      message: dshLlmMod.createAssistantMessage({
        content: [{ type: 'text', text: 'Reading big log in step 1.' }],
        source: { provider: 'deepseek', model: 'deepseek-chat' },
      }),
      stream: [],
    },
    { surfaceOp: 'append' },
  )
  appendAndEmit(
    'tool/result',
    {
      turn: 1,
      step: 1,
      message: dshLlmMod.createToolResultMessage({
        callId: call1,
        content: [{ type: 'text', text: 'Huge verbose log output '.repeat(50) }],
        isError: false,
      }),
    },
    { surfaceOp: 'append' },
  )

  // Run agent/pre-step -> appends real DSH UserMessage tail notice
  const preStep2: DshPreStepDecision = await preStepHooks[0](
    { agent: { session: realSession }, messages: [], turn: 1, step: 2 },
    async () => ({ kind: 'enter', messages: [] }),
  )
  assert.equal(preStep2.kind, 'enter')
  assert.equal(preStep2.messages.length, 1)
  // Appending our generated UserMessage directly to REAL DSH Session must pass assertMessageEventShape!
  appendAndEmit('user/message', preStep2.messages[0], { surfaceOp: 'append' })

  // Step 2 (#s2): assistant + tool/result
  const call2 = 'call-2'
  appendAndEmit(
    'assistant/message',
    {
      turn: 1,
      step: 2,
      message: dshLlmMod.createAssistantMessage({
        content: [{ type: 'text', text: 'Checking config.py in step 2.' }],
        source: { provider: 'deepseek', model: 'deepseek-chat' },
      }),
      stream: [],
    },
    { surfaceOp: 'append' },
  )
  appendAndEmit(
    'tool/result',
    {
      turn: 1,
      step: 2,
      message: dshLlmMod.createToolResultMessage({
        callId: call2,
        content: [{ type: 'text', text: 'Config trace output '.repeat(50) }],
        isError: false,
      }),
    },
    { surfaceOp: 'append' },
  )

  // Step 3 (#s3, active step calling wb_evict)
  appendAndEmit(
    'assistant/message',
    {
      turn: 1,
      step: 3,
      message: dshLlmMod.createAssistantMessage({
        content: [{ type: 'text', text: 'Evicting steps 1-2 now.' }],
        source: { provider: 'deepseek', model: 'deepseek-chat' },
      }),
      stream: [],
    },
    { surfaceOp: 'append' },
  )

  const beforeDerived = realSession.deriveMessages()
  const evictTool = registeredTools.get('wb_evict')!
  const out = await evictTool.execute(
    {
      from_round: 1,
      to_round: 2,
      title: 'Step 1-2 verbose logs',
      note: 'Root cause is in config.py line 88; log noise no longer needed.',
    },
    { agent: { session: realSession as unknown as DshSessionLike } },
  )
  assert.match(String(out), /Evicted #s1–#s2 as ev-1/)

  // Verify REAL DSH Session.deriveMessages() actually shrank and contains the note and preserves the initial task!
  const afterDerived = realSession.deriveMessages()
  assert.ok(afterDerived.length < beforeDerived.length, 'real DSH surface must shrink after wb_evict')
  const texts = afterDerived.map((m: any) =>
    Array.isArray(m.content) ? m.content.map((b: any) => b.text || '').join('\n') : String(m.content || ''),
  )
  assert.ok(texts.some((t: string) => t.includes('Fix bug in server.py')), 'initial task prompt is preserved')
  assert.ok(texts.some((t: string) => t.includes('[WORKBENCH NOTE ev-1 | #s1–#s2')), 'semantic note appears in derived LLM messages')
  assert.ok(!texts.some((t: string) => t.includes('Huge verbose log output')), 'evicted log noise is gone from derived LLM messages')

  // Verify realSession's deep-frozen derived messages pass cleanly through llm/stream observer
  for await (const _chunk of streamHooks[0](
    Object.freeze({ sessionId: 'real-dsh-sess', messages: afterDerived }),
    async function* () {
      yield { type: 'text', delta: 'ok' }
    },
  )) {
    // consume
  }

  // Verify wb_retrieve recovers exact archived lines from step #s1
  const retrieveTool = registeredTools.get('wb_retrieve')!
  const retOut = await retrieveTool.execute(
    { round: 1, start_line: 1, end_line: 10 },
    { agent: { session: realSession as unknown as DshSessionLike } },
  )
  assert.match(String(retOut), /Huge verbose log output/)

  // Verify 95% fallback compaction on REAL DSH Session:
  // compacts both old history AND ev-1 note, emits concise 1-line archive pointer on next step,
  // and wb_retrieve(#s1) STILL recovers verbatim archived lines after compaction!
  const surfaceBeforeCompact = [...realSession.surface.nodes]
  const compactTargets = surfaceBeforeCompact.slice(1) // keep node 0 system/message
  appendAndEmit(
    'user/message',
    dshLlmMod.createUserMessage({
      content: [{ type: 'text', text: 'Fallback compaction summary of prior investigation.' }],
      source: { kind: 'compaction' },
    }),
    {
      surfaceOp: { op: 'replace', startSeq: compactTargets[0], endSeq: compactTargets[compactTargets.length - 1] },
      sourceEventSeqs: compactTargets,
    },
  )
  const afterCompactDerived = realSession.deriveMessages()
  assert.equal(afterCompactDerived.length, 2, 'real DSH surface shrinks to [system, compaction-summary]')

  const nextUser = dshLlmMod.createUserMessage({
    content: [{ type: 'text', text: 'Proceed to patch config.py' }],
    source: { kind: 'user' },
  })
  const postCompactPreStep: DshPreStepDecision = await preStepHooks[0](
    { agent: { session: realSession }, messages: [nextUser], turn: 2, step: 1 },
    async () => ({ kind: 'enter', messages: [nextUser] }),
  )
  assert.equal(postCompactPreStep.kind, 'enter')
  assert.equal(postCompactPreStep.messages.length, 2)
  const pointerMsg = postCompactPreStep.messages[1]
  // Ensure the post-compaction pointer message also passes real DSH Session validation!
  appendAndEmit('user/message', pointerMsg, { surfaceOp: 'append' })
  const pointerText = pointerMsg.content[0].text || ''
  assert.match(pointerText, /\[Workbench Archive\] Earlier steps through #s3/)
  assert.ok(!pointerText.includes('Root cause is in config.py line 88'), 'old eviction note must not be dumped verbatim after compaction')

  const retAfterCompact = await retrieveTool.execute(
    { round: 1, start_line: 1, end_line: 10 },
    { agent: { session: realSession as unknown as DshSessionLike } },
  )
  assert.match(String(retAfterCompact), /Huge verbose log output/)

  dispose()
})
