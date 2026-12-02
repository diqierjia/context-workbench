import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkbenchEngine } from '../src/engine.js'
import type { DshMessage } from '../src/dsh-types.js'

function makeLongText(prefix: string, repeats: number): string {
  return Array.from({ length: repeats }, (_, i) => `${prefix} line ${i + 1}: detailed diagnostic trace payload value=${i * 17}`).join('\n')
}

test('WorkbenchEngine tracks step-granularity rounds mid-turn, includes initial task, protects active step, evicts, pins, and retrieves verbatim', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-engine-test-'))
  const engine = new WorkbenchEngine({
    dataDir: dir,
    contextWindowTokens: 10_000,
    warnThresholdRatio: 0.5,
    minEvictTokens: 200,
  })

  // Single user prompt followed by 3 agent steps (mid-turn tool loop, matching sglang experiments)
  const messages: DshMessage[] = [
    { role: 'user', content: 'Initial task: investigate stream ordering bug in sglang and fix retry.py.' },
    { role: 'assistant', content: 'Step 1: checking speculative decoding streaming code.' },
    { role: 'tool', name: 'bash', content: makeLongText('sglang-step1-log', 40) },
    { role: 'assistant', content: 'Step 2: reading retry.py lines 1-60.' },
    { role: 'tool', name: 'bash', content: makeLongText('retry-step2-log', 40) },
    { role: 'assistant', content: 'Step 3: synthesizing root cause and preparing patch.' },
  ]

  // Turn 1: project & archive all 3 steps (initial task is #s0)
  const proj1 = engine.projectRequest({ system: 'You are a helpful coding agent.', messages }, 'sess-1')
  assert.equal(existsSync(engine.store.getIndexPath('sess-1')), true)
  assert.equal(existsSync(engine.store.getRoundFilePath('sess-1', 1)), true)
  assert.equal(existsSync(engine.store.getRoundFilePath('sess-1', 2)), true)
  assert.equal(existsSync(engine.store.getRoundFilePath('sess-1', 3)), true)
  assert.equal(Object.keys(engine.getOrCreateSession('sess-1').rounds).length, 4)
  assert.ok(proj1.breakdown.totalDeskTokens > 0)

  // Cannot evict current active step (#s3)
  const badActive = engine.evict({
    sessionId: 'sess-1',
    from_round: 2,
    to_round: 3,
    title: 'Active step',
    note: 'Should fail',
  })
  assert.equal(badActive.ok, false)
  assert.match(badActive.message, /Cannot evict current active step/)

  // Mid-turn eviction of completed steps #s1..#s1 succeeds
  const ev1 = engine.evict({
    sessionId: 'sess-1',
    from_round: 1,
    to_round: 1,
    title: 'Initial sglang stream check',
    note: 'Found stream chunks emitted out of order in server_stream.py:120. Ruled out tokenizer issue.',
  })
  assert.equal(ev1.ok, true)
  assert.equal(ev1.note?.id, 'ev-1')

  // Pin specific lines from evicted step #s1 -> brings verbatim lines into stable prefix
  const pinRes = engine.pin({
    sessionId: 'sess-1',
    round: 1,
    lines: '5-8',
    label: 'Key sglang trace lines',
  })
  assert.equal(pinRes.ok, true)
  assert.equal(pinRes.pin?.id, 'pin-1')
  assert.match(pinRes.pin?.content ?? '', /5:/)

  // Retrieve verbatim lines from evicted step #s1
  const retRes = engine.retrieve({
    sessionId: 'sess-1',
    round: 1,
    start_line: 10,
    end_line: 12,
  })
  assert.equal(retRes.ok, true)
  assert.match(retRes.content ?? '', /10:/)
  assert.match(retRes.content ?? '', /sglang-step1-log/)

  // Projection after eviction: initial task prompt is archived, step 1 replaced by note,
  // pin block in system prefix, desk shrinks, and round IDs do NOT shift!
  const proj2 = engine.projectRequest({ system: 'You are a helpful coding agent.', messages }, 'sess-1')
  const projectedUserTexts = (proj2.options.messages || []).map(m =>
    typeof m.content === 'string' ? m.content : m.content.map(b => b.text || '').join('\n'),
  )
  assert.ok(projectedUserTexts.some(t => t.includes('Initial task: investigate stream ordering bug')))
  assert.match(engine.retrieve({ sessionId: 'sess-1', round: 0 }).content ?? '', /Initial task: investigate stream ordering bug/)
  assert.ok(projectedUserTexts.some(t => t.includes('[WORKBENCH NOTE ev-1 | #s1–#s1')))
  assert.ok(typeof proj2.options.system === 'string' && proj2.options.system.includes('Workbench Pinned Invariants'))
  assert.ok(proj2.options.system.includes('Key sglang trace lines'))
  assert.ok(proj2.breakdown.noteTokens > 0)
  assert.ok(proj2.breakdown.savedTokens > 0)
  assert.ok(proj2.breakdown.totalDeskTokens < proj1.breakdown.totalDeskTokens)
  // Step #s1 archive was NOT overwritten by step #s2
  const s1After = engine.retrieve({ sessionId: 'sess-1', round: 1, start_line: 1, end_line: 15 })
  assert.match(s1After.content ?? '', /sglang-step1-log/)

  // Verify INDEX.md was written with step & eviction details
  const indexContent = readFileSync(engine.store.getIndexPath('sess-1'), 'utf-8')
  assert.match(indexContent, /evicted \(ev-1\)/)
  assert.match(indexContent, /Key sglang trace lines/)

  // Verify persistence across cold engine reload
  const reloaded = new WorkbenchEngine({ dataDir: dir })
  const state = reloaded.getOrCreateSession('sess-1')
  assert.equal(state.evictions.length, 1)
  assert.equal(state.pins.length, 1)
  assert.equal(state.stats.retrieveCount, 3)

  // Unpin works
  const unpinRes = reloaded.unpin({ sessionId: 'sess-1', pin_id: 'pin-1' })
  assert.equal(unpinRes.ok, true)
  assert.equal(reloaded.getOrCreateSession('sess-1').pins.length, 0)
  assert.equal(reloaded.buildDynamicPromptSection('sess-1'), '')
})


test('a pending initial or follow-up user request stays on the desk until its assistant step', () => {
  const engine = new WorkbenchEngine({ dataDir: mkdtempSync(join(tmpdir(), 'wb-pending-')) })
  const first: DshMessage = { role: 'user', content: 'First pending request' }
  const p1 = engine.projectRequest({ messages: [first] }, 'pending')
  assert.ok(p1.options.messages?.includes(first))
  const follow: DshMessage = { role: 'user', content: 'Follow-up pending request' }
  const p2 = engine.projectRequest({ messages: [first, { role: 'assistant', content: 'Answer' }, follow] }, 'pending')
  assert.ok(p2.options.messages?.includes(follow))
})


test('API cache telemetry overrides the idle heuristic when the prefix is unchanged', () => {
  for (const [gap, read, expectedHit] of [[900, 80, true], [60, 0, false]] as const) {
    const engine = new WorkbenchEngine({ dataDir: mkdtempSync(join(tmpdir(), 'wb-cache-')), cacheTtlSeconds: 300 })
    const id = `cache-${gap}`
    const opts = { messages: [{ role: 'user' as const, content: 'request' }] }
    engine.observeLlmCall(opts, id)
    engine.recordLlmUsage(id, { inputTokens: 100, outputTokens: 5 }, 'deepseek')
    engine.observeLlmCall(opts, id)
    const state = engine.getOrCreateSession(id)
    state.snapshots[0].timestamp = '2026-01-01T00:00:00.000Z'
    state.snapshots[1].timestamp = new Date(Date.parse(state.snapshots[0].timestamp) + gap * 1000).toISOString()
    state.snapshots[1].cacheLikelyExpired = gap >= 300
    const metrics = engine.recordLlmUsage(id, { inputTokens: 100 - read, cacheReadTokens: read, outputTokens: 5 }, 'deepseek')!
    assert.equal(metrics.baselineCacheReadTokens > 0, expectedHit)
    engine.computeCostSummary(state)
    assert.equal(state.snapshots[1].usage!.baselineCacheReadTokens > 0, expectedHit)
  }
})
