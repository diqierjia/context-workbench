import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DshContextLike, DshWebServerLike } from './dsh-types.js'
import type { WorkbenchEngine } from './engine.js'
import { renderWorkbenchReplayHtml } from './replay.js'
import { sanitizeSessionId } from './archive.js'

const API_PREFIX = '/api/context-workbench'

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(payload)
}

function sendHtml(res: ServerResponse, status: number, html: string, filename?: string): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  if (filename) {
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`)
  }
  res.end(html)
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  const raw = Buffer.concat(chunks).toString('utf-8').trim()
  if (!raw) return {}
  try {
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    return {}
  }
}

export async function handleWorkbenchRequest(
  engine: WorkbenchEngine,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  try {
    await dispatchWorkbenchRequest(engine, req, res)
  } catch {
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'Internal server error' })
    else res.end()
  }
}

async function dispatchWorkbenchRequest(engine: WorkbenchEngine, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = (req.method || 'GET').toUpperCase()
  const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1')
  const pathname = parsedUrl.pathname.startsWith(API_PREFIX)
    ? parsedUrl.pathname.slice(API_PREFIX.length) || '/'
    : parsedUrl.pathname

  // GET /sessions
  if (method === 'GET' && (pathname === '/sessions' || pathname === '/')) {
    const sessions = engine.listSessions().map(s => {
      const latest = s.snapshots[s.snapshots.length - 1]
      return {
        sessionId: s.sessionId,
        updatedAt: s.updatedAt,
        roundCount: Object.keys(s.rounds).length,
        evictionCount: s.evictions.filter(e => !e.compacted && !e.mergedInto).length,
        pinCount: s.pins.length,
        deskTokens: latest?.deskTokens ?? 0,
        rawTokens: latest?.rawTokens ?? 0,
        stats: s.stats,
      }
    })
    sendJson(res, 200, {
      ok: true,
      activeSessionId: engine.getActiveSessionId(),
      contextWindowTokens: engine.config.contextWindowTokens,
      sessions,
    })
    return
  }

  if (pathname === '/pricing' && method === 'GET') {
    void engine.pricing.ensureCatalogFresh()
    sendJson(res, 200, { ok: true, custom: engine.pricing.listCustomPricing(), catalogReady: engine.pricing.isCatalogReady(), catalogFetchedAt: engine.pricing.getCatalogFetchedAt() })
    return
  }
  if (pathname === '/pricing' && method === 'POST') {
    const body = await readJsonBody(req)
    const key = typeof body.key === 'string' ? body.key.trim() : ''
    if (!key) { sendJson(res, 400, { ok: false, error: 'A pricing key is required' }); return }
    if (body.reset === true) {
      engine.pricing.deleteCustomPricing(key)
      sendJson(res, 200, { ok: true, reset: true, key })
      return
    }
    const input = body.inputPerMillion
    const read = body.cacheReadPerMillion
    const write = body.cacheWritePerMillion ?? input
    const output = body.outputPerMillion
    if (![input, read, write, output].every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0)) {
      sendJson(res, 400, { ok: false, error: 'Rates must be non-negative finite numbers' })
      return
    }
    const entry = engine.pricing.setCustomPricing({ key, label: typeof body.label === 'string' ? body.label : undefined, inputPerMillion: input as number, cacheReadPerMillion: read as number, cacheWritePerMillion: write as number, outputPerMillion: output as number })
    sendJson(res, 200, { ok: true, entry })
    return
  }

  // Match /session/:id/...
  const sessionMatch = /^\/session\/([^/]+)(.*)$/.exec(pathname)
  if (!sessionMatch) {
    sendJson(res, 404, { ok: false, error: 'Not found' })
    return
  }

  let sessionId: string
  try {
    sessionId = decodeURIComponent(sessionMatch[1])
  } catch (error) {
    if (!(error instanceof URIError)) throw error
    sendJson(res, 400, { ok: false, error: 'Invalid session ID' })
    return
  }
  const rest = sessionMatch[2] || ''

  // GET /session/:id
  if (method === 'GET' && (rest === '' || rest === '/')) {
    void engine.pricing.ensureCatalogFresh()
    const state = engine.getOrCreateSession(sessionId)
    sendJson(res, 200, {
      ok: true,
      contextWindowTokens: engine.getSessionContextWindowTokens(sessionId),
      warnThresholdRatio: engine.config.warnThresholdRatio,
      largestRounds: engine.getLargestActiveRounds(state, 5),
      costSummary: engine.computeCostSummary(state),
      state,
    })
    return
  }

  // GET /session/:id/replay.html
  if (method === 'GET' && rest === '/replay.html') {
    const state = engine.getOrCreateSession(sessionId)
    const html = renderWorkbenchReplayHtml(
      state,
      engine.getSessionContextWindowTokens(sessionId),
      engine.computeCostSummary(state),
      engine.getStepDetailsForReplay(sessionId),
    )
    sendHtml(res, 200, html, `workbench-replay-${sanitizeSessionId(sessionId)}.html`)
    return
  }

  // GET /session/:id/step/:turn
  const stepMatch = /^\/step\/(\d+)$/.exec(rest)
  if (method === 'GET' && stepMatch) {
    const turn = Number(stepMatch[1])
    const detail = engine.getStepDetail(sessionId, turn)
    if (!detail) {
      sendJson(res, 404, { ok: false, error: `Step #${turn} detail not found.` })
      return
    }
    sendJson(res, 200, { ok: true, detail })
    return
  }

  // GET /session/:id/round/:round
  const roundMatch = /^\/round\/(\d+)$/.exec(rest)
  if (method === 'GET' && roundMatch) {
    const round = Number(roundMatch[1])
    const startLine = parsedUrl.searchParams.get('start_line')
    const endLine = parsedUrl.searchParams.get('end_line')
    const read = engine.store.readRoundLines(
      sessionId,
      round,
      startLine ? Number(startLine) : undefined,
      endLine ? Number(endLine) : undefined,
    )
    if (!read) {
      sendJson(res, 404, { ok: false, error: `Step #s${round} not found.` })
      return
    }
    sendJson(res, 200, { ok: true, round, ...read })
    return
  }

  // POST /session/:id/pin
  if (method === 'POST' && rest === '/pin') {
    const body = await readJsonBody(req)
    const result = engine.pin({
      sessionId,
      round: Number(body.round),
      lines: body.lines != null ? String(body.lines) : undefined,
      label: body.label != null ? String(body.label) : undefined,
    })
    sendJson(res, result.ok ? 200 : 400, result)
    return
  }

  // POST /session/:id/unpin
  if (method === 'POST' && rest === '/unpin') {
    const body = await readJsonBody(req)
    const result = engine.unpin({
      sessionId,
      pin_id: String(body.pin_id ?? ''),
    })
    sendJson(res, result.ok ? 200 : 400, result)
    return
  }

  sendJson(res, 404, { ok: false, error: 'Route not found' })
}

export function registerWorkbenchRoutes(ctx: DshContextLike, engine: WorkbenchEngine): (() => void) | undefined {
  const registerWithServer = (webServer: DshWebServerLike | undefined): (() => void) | undefined => {
    if (!webServer || typeof webServer.register !== 'function') return undefined
    return webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      handler: (req, res) => handleWorkbenchRequest(engine, req, res),
    })
  }

  // Prefer Cordis deferred injection so we never read `ctx.webServer` before it is injected/ready.
  if (typeof ctx.inject === 'function') {
    let disposeRoute: (() => void) | undefined
    ctx.inject(['webServer'], webCtx => {
      disposeRoute?.()
      const ws = webCtx.get?.('webServer') as DshWebServerLike | undefined
      disposeRoute = registerWithServer(ws)
      return () => {
        disposeRoute?.()
        disposeRoute = undefined
      }
    })
    return () => {
      disposeRoute?.()
      disposeRoute = undefined
    }
  }

  const ws = ctx.get?.('webServer') as DshWebServerLike | undefined
  return registerWithServer(ws)
}
