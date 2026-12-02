import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { PricingBook, formatDisplayModel, stripModelRoutingPrefix, normalizeRawUsage, computeBaselineStepCostCny } from '../src/pricing.js'
import { WorkbenchEngine } from '../src/engine.js'
import { handleWorkbenchRequest } from '../src/web.js'

const payload = {
  deepseek: { id: 'deepseek', name: 'DeepSeek', models: { 'deepseek-v4.1-flash': { cost: { input: 0.28, output: 0.42, cache_read: 0.028 } } } },
  alibaba: { id: 'alibaba', name: 'Alibaba', models: { 'deepseek-v4.1-flash-1017': { cost: { input: 1, output: 2, cache_read: 0.1 } } } },
  anthropic: { id: 'anthropic', name: 'Anthropic', models: { 'claude-sonnet': { cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 } } } },
}
const mockFetch: typeof fetch = async () => new Response(JSON.stringify(payload), { status: 200 })
async function request(engine: WorkbenchEngine, method: string, path: string, body?: unknown) {
  const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method, url: `/api/context-workbench${path}` }) as IncomingMessage
  let result = ''
  const res = { statusCode: 200, setHeader() {}, end(chunk: string) { result += chunk } } as unknown as ServerResponse
  await handleWorkbenchRequest(engine, req, res)
  return { status: res.statusCode, body: JSON.parse(result) }
}

test('model display and compact catalog resolution, persistence, and retry backoff', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-pricing-'))
  try {
    const routed = 'ws-xk4j7ddm6o2nq7ks-cn-beijing-maas-aliyuncs/deepseek-v4.1-flash-1017'
    assert.equal(stripModelRoutingPrefix(routed), 'deepseek-v4.1-flash-1017')
    assert.deepEqual(formatDisplayModel(routed), { displayModel: '百炼 · deepseek-v4.1-flash-1017', pricingKey: 'deepseek-v4.1-flash-1017' })
    assert.equal(formatDisplayModel('openrouter/openai/gpt-5').displayModel, 'OpenRouter · gpt-5')
    assert.equal(formatDisplayModel('x', 'ark').displayModel, '火山方舟 · x')
    const book = new PricingBook(dir, { fetchImpl: mockFetch })
    assert.equal(book.resolve('unknown-model').source, 'fallback')
    await book.ensureCatalogFresh()
    assert.equal(book.resolve(routed).inputPerMillion, 7.2)
    assert.equal(book.resolve(routed).source, 'catalog')
    const official = book.resolve('deepseek-v4.1-flash-1017')
    assert.deepEqual([official.inputPerMillion, official.cacheReadPerMillion, official.outputPerMillion], [2.016, 0.2016, 3.024])
    assert.equal(book.resolve('qwen-plus').source, 'builtin')
    const cache = JSON.parse(readFileSync(join(dir, 'models-dev-cache.json'), 'utf8'))
    assert.equal(cache.entries.length, 3)
    assert.equal(cache.entries[0].models, undefined)
    book.setCustomPricing({ key: routed, inputPerMillion: 9, cacheReadPerMillion: 1, outputPerMillion: 4 })
    assert.equal(book.resolve(routed).source, 'custom')
    const restored = new PricingBook(dir, { fetchImpl: mockFetch })
    assert.equal(restored.resolve(routed).inputPerMillion, 9)
    restored.deleteCustomPricing(routed)
    assert.equal(restored.resolve(routed).source, 'catalog')
    let attempts = 0
    const failed = new PricingBook(join(dir, 'failure'), { fetchImpl: async () => { attempts++; throw new Error('offline') } })
    await failed.ensureCatalogFresh(); await failed.ensureCatalogFresh()
    assert.equal(attempts, 1)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('pricing endpoints reprice session immediately and retain each step model', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-pricing-api-'))
  try {
    const engine = new WorkbenchEngine({ dataDir: dir, enableOnlinePricing: false })
    const id = 'pricing-session'
    const messages = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'hello' }] }]
    engine.observeLlmCall({ messages, model: 'deepseek', provider: 'deepseek' }, id)
    engine.recordLlmUsage(id, { inputTokens: 1_000_000, outputTokens: 100_000 }, 'deepseek', 'deepseek')
    engine.observeLlmCall({ messages, model: 'claude-sonnet', provider: 'anthropic' }, id)
    engine.recordLlmUsage(id, { inputTokens: 1_000_000, outputTokens: 100_000 }, 'claude-sonnet', 'anthropic')
    const original = (await request(engine, 'GET', `/session/${id}`)).body
    assert.ok(Math.abs(original.costSummary.actualTotalCostCny - (2.3 + 32.4)) < 1e-9)
    assert.equal(original.state.snapshots[0].usage.pricingSource, 'builtin')
    const invalid = await request(engine, 'POST', '/pricing', { key: 'deepseek', inputPerMillion: -1, cacheReadPerMillion: 1, outputPerMillion: 1 })
    assert.equal(invalid.status, 400)
    const saved = await request(engine, 'POST', '/pricing', { key: 'deepseek', inputPerMillion: 10, cacheReadPerMillion: 5, outputPerMillion: 10 })
    assert.equal(saved.body.entry.cacheWritePerMillion, 10)
    const changed = (await request(engine, 'GET', `/session/${id}`)).body
    assert.equal(changed.state.snapshots[0].usage.pricingSource, 'custom')
    assert.equal(changed.state.snapshots[1].usage.pricingSource, 'builtin')
    assert.ok(changed.costSummary.actualTotalCostCny > original.costSummary.actualTotalCostCny)
    assert.ok(changed.costSummary.baselineTotalCostCny > original.costSummary.baselineTotalCostCny)
    assert.equal((await request(engine, 'GET', '/pricing')).body.custom.length, 1)
    assert.equal((await request(engine, 'POST', '/pricing', { key: 'deepseek', reset: true })).body.reset, true)
    const reset = (await request(engine, 'GET', `/session/${id}`)).body
    assert.equal(reset.costSummary.actualTotalCostCny, original.costSummary.actualTotalCostCny)
    assert.equal(reset.costSummary.baselineTotalCostCny, original.costSummary.baselineTotalCostCny)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})


test('precise low cache rates, OpenAI nested cache, and conditional write surcharge', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-precision-'))
  try {
    const book = new PricingBook(dir, { fetchImpl: async () => new Response(JSON.stringify({ test: { id: 'test', name: 'Test', models: { small: { cost: { input: 1, output: 1, cache_read: 0.01 } } } } })) })
    await book.ensureCatalogFresh()
    assert.equal(book.resolve('small').cacheReadPerMillion, 0.072)
    for (const raw of [ { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 70 } }, { input_tokens: 100, input_tokens_details: { cached_tokens: 70 } } ]) {
      const usage = normalizeRawUsage(raw)!
      assert.equal(usage.totalPromptTokens, 100)
      assert.equal(usage.cacheReadTokens, 70)
      assert.equal(usage.uncachedInputTokens, 30)
    }
    const pricing = book.resolve('claude-sonnet')
    const args = { baselinePromptTokens: 1_000_000, prevBaselinePromptTokens: 0, outputTokens: 0, cacheLikelyExpired: false, isFirstStep: true, pricing }
    assert.equal(computeBaselineStepCostCny({ ...args, actualUsedCacheWrite: false }).baselineCostCny, pricing.inputPerMillion)
    assert.equal(computeBaselineStepCostCny({ ...args, actualUsedCacheWrite: true }).baselineCostCny, pricing.cacheWritePerMillion)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
