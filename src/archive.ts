import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { StepDetail, WorkbenchSessionState } from './types.js'

export function sanitizeSessionId(sessionId: string): string {
  if (sessionId === '.' || sessionId === '..') return 'default'
  const cleaned = sessionId.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.{2,}/g, '_').replace(/^\.+/, '').slice(0, 96)
  return cleaned || 'default'
}

export class SidecarArchiveStore {
  private readonly rootDir: string

  constructor(rootDir: string) {
    this.rootDir = resolve(rootDir)
    mkdirSync(this.rootDir, { recursive: true })
  }

  resolveSessionDir(sessionId: string): string {
    const dir = resolve(this.rootDir, sanitizeSessionId(sessionId))
    const rel = relative(this.rootDir, dir)
    if (!rel || rel === '..' || rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || isAbsolute(rel)) {
      throw new Error('Invalid session directory')
    }
    return dir
  }

  getSessionDir(sessionId: string): string {
    const dir = this.resolveSessionDir(sessionId)
    mkdirSync(join(dir, 'rounds'), { recursive: true })
    return dir
  }

  getRoundFilePath(sessionId: string, round: number): string {
    return join(this.getSessionDir(sessionId), 'rounds', `s${round}.txt`)
  }

  getIndexPath(sessionId: string): string {
    return join(this.getSessionDir(sessionId), 'INDEX.md')
  }

  getStatePath(sessionId: string): string {
    return join(this.getSessionDir(sessionId), 'workbench-state.json')
  }

  getStepDetailPath(sessionId: string, turn: number): string {
    const stepsDir = join(this.getSessionDir(sessionId), 'steps')
    mkdirSync(stepsDir, { recursive: true })
    return join(stepsDir, `step-${turn}.json`)
  }

  writeStepDetail(sessionId: string, turn: number, detail: StepDetail): void {
    const filePath = this.getStepDetailPath(sessionId, turn)
    this.atomicWrite(filePath, JSON.stringify(detail))
  }

  deleteStepDetail(sessionId: string, turn: number): void {
    rmSync(this.getStepDetailPath(sessionId, turn), { force: true })
  }

  readStepDetail(sessionId: string, turn: number): StepDetail | null {
    const filePath = join(this.resolveSessionDir(sessionId), 'steps', `step-${turn}.json`)
    if (!existsSync(filePath)) return null
    try {
      return JSON.parse(readFileSync(filePath, 'utf-8')) as StepDetail
    } catch {
      return null
    }
  }

  private atomicWrite(filePath: string, content: string): void {
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmpPath, content, 'utf-8')
    renameSync(tmpPath, filePath)
  }

  writeRoundArchive(sessionId: string, round: number, content: string): { archiveFile: string; lineCount: number } {
    const filePath = this.getRoundFilePath(sessionId, round)
    this.atomicWrite(filePath, content)
    const lineCount = content ? content.split('\n').length : 0
    return {
      archiveFile: `rounds/s${round}.txt`,
      lineCount,
    }
  }

  readRoundLines(
    sessionId: string,
    round: number,
    startLine?: number,
    endLine?: number,
  ): { text: string; totalLines: number; actualStart: number; actualEnd: number; archiveFile: string } | null {
    const filePath = join(this.resolveSessionDir(sessionId), 'rounds', `s${round}.txt`)
    if (!existsSync(filePath)) return null
    const raw = readFileSync(filePath, 'utf-8')
    const allLines = raw.split('\n')
    const totalLines = allLines.length
    const s = Math.max(1, startLine ?? 1)
    const e = Math.min(totalLines, endLine ?? totalLines)
    if (s > e) {
      return {
        text: '',
        totalLines,
        actualStart: s,
        actualEnd: e,
        archiveFile: `rounds/s${round}.txt`,
      }
    }
    const sliced = allLines.slice(s - 1, e).map((line, idx) => `${s + idx}: ${line}`).join('\n')
    return {
      text: sliced,
      totalLines,
      actualStart: s,
      actualEnd: e,
      archiveFile: `rounds/s${round}.txt`,
    }
  }

  saveState(state: WorkbenchSessionState): void {
    const statePath = this.getStatePath(state.sessionId)
    this.atomicWrite(statePath, JSON.stringify(state, null, 2))
    this.writeIndex(state)
  }

  loadState(sessionId: string): WorkbenchSessionState | null {
    const statePath = join(this.resolveSessionDir(sessionId), 'workbench-state.json')
    if (!existsSync(statePath)) return null
    try {
      const parsed = JSON.parse(readFileSync(statePath, 'utf-8')) as WorkbenchSessionState
      if (parsed && parsed.stats && typeof parsed.stats.compactCount !== 'number') {
        parsed.stats.compactCount = 0
      }
      return parsed
    } catch {
      return null
    }
  }

  listSessionIds(): string[] {
    if (!existsSync(this.rootDir)) return []
    const entries = readdirSync(this.rootDir, { withFileTypes: true })
    const ids: string[] = []
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const statePath = join(this.rootDir, entry.name, 'workbench-state.json')
      if (existsSync(statePath)) {
        try {
          const parsed = JSON.parse(readFileSync(statePath, 'utf-8')) as { sessionId?: string }
          ids.push(parsed.sessionId || entry.name)
        } catch {
          ids.push(entry.name)
        }
      }
    }
    return ids
  }

  private writeIndex(state: WorkbenchSessionState): void {
    const activeEvictions = state.evictions.filter(e => !e.compacted && !e.mergedInto)
    const lines: string[] = [
      `# Context Workbench Archive Index`,
      ``,
      `- Session: \`${state.sessionId}\``,
      `- Updated: ${state.updatedAt}`,
      `- Steps archived: ${Object.keys(state.rounds).length}`,
      `- Active eviction notes: ${activeEvictions.length} (total: ${state.evictions.length})`,
      `- Active pins: ${state.pins.length}`,
      ``,
      `## Steps`,
      `| Step | Tokens | Lines | Status | Archive File | Preview |`,
      `| --- | ---: | ---: | --- | --- | --- |`,
    ]

    const roundNums = Object.keys(state.rounds).map(Number).sort((a, b) => a - b)
    for (const r of roundNums) {
      const rec = state.rounds[r]
      const ev = activeEvictions.find(e => r >= e.fromRound && r <= e.toRound)
      const status = rec.compacted
        ? 'compacted'
        : ev
          ? `evicted (${ev.id})`
          : 'on desk'
      const safePreview = rec.preview.replace(/\|/g, '\\|').replace(/\n/g, ' ')
      lines.push(`| #s${r} | ${rec.tokens} | ${rec.lineCount} | ${status} | \`${rec.archiveFile}\` | ${safePreview} |`)
    }

    if (state.evictions.length > 0) {
      lines.push('', '## Eviction Notes')
      for (const ev of state.evictions) {
        const tag = ev.mergedInto ? `[MERGED INTO ${ev.mergedInto}] ` : ev.compacted ? '[COMPACTED] ' : ''
        lines.push(`- **${ev.id}** ${tag}(#s${ev.fromRound}–#s${ev.toRound}, ${ev.originalTokens} -> ${ev.noteTokens} tok): **${ev.title}** — ${ev.note.replace(/\n/g, ' ')}`)
      }
    }

    if (state.pins.length > 0) {
      lines.push('', '## Pinned Blocks')
      for (const pin of state.pins) {
        lines.push(`- **${pin.id}** (#s${pin.round}${pin.lines ? ` L${pin.lines}` : ''}, ${pin.tokens} tok): ${pin.label}`)
      }
    }

    this.atomicWrite(this.getIndexPath(state.sessionId), lines.join('\n') + '\n')
  }
}
