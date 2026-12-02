import type { DshContextLike, DshSessionLike, DshToolRunContext } from './dsh-types.js'
import type { WorkbenchEngine } from './engine.js'

function resolveRuntimeSession(
  engine: WorkbenchEngine,
  exec?: DshToolRunContext,
): { sessionId: string; dshSession?: DshSessionLike } {
  const dshSession = exec?.agent?.session || exec?.session
  const sessionId =
    dshSession?.id ||
    exec?.agent?.sessionId ||
    exec?.sessionId ||
    engine.getActiveSessionId()
  return { sessionId: String(sessionId), dshSession }
}

export function registerWorkbenchTools(ctx: DshContextLike, engine: WorkbenchEngine): Array<() => void> {
  if (!ctx.tools) return []

  const disposers: Array<() => void> = []

  disposers.push(
    ctx.tools.register({
      name: 'wb_evict',
      description:
        'Move the initial prompt #s0 or finished agent steps (#s1, #s2, ...) off the active desk into the permanent archive and leave a concise semantic note in their place. Works mid-task on earlier completed steps; never deletes originals.',
      parameters: {
        type: 'object',
        properties: {
          from_round: {
            type: 'integer',
            description: 'First step to evict: 0 for the initial user prompt #s0, 1 or higher for agent steps.',
          },
          to_round: {
            type: 'integer',
            description: 'Last step to evict (0 is valid; must be less than the current in-progress step).',
          },
          title: {
            type: 'string',
            description: 'Short label for the evicted work block (e.g. "Initial env & dependency check").',
          },
          note: {
            type: 'string',
            description:
              'Semantic note for your future self: conclusions, exact file paths/numbers/errors, ruled-out attempts and why they failed, and open leads.',
          },
          force: {
            type: 'boolean',
            description: 'Set true to allow evicting a range smaller than the minimum token threshold.',
          },
        },
        required: ['from_round', 'to_round', 'title', 'note'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: String(value) }],
      },
      async execute(args, exec) {
        const { sessionId, dshSession } = resolveRuntimeSession(engine, exec)
        const res = engine.evict({
          sessionId,
          dshSession,
          from_round: Number(args.from_round),
          to_round: Number(args.to_round),
          title: String(args.title ?? ''),
          note: String(args.note ?? ''),
          force: Boolean(args.force),
        })
        if (!res.ok && res.largestRounds && res.largestRounds.length > 0) {
          const hint = res.largestRounds.map(r => `#s${r.round} (${r.tokens} tok)`).join(', ')
          return `${res.message}\nLargest rounds currently on desk: ${hint}`
        }
        return res.message
      },
    }),
  )

  disposers.push(
    ctx.tools.register({
      name: 'wb_pin',
      description:
        'Pin verbatim lines (or a whole round) into the protected prefix block. Evict cannot remove pins and fallback compaction preserves them verbatim. Pinning an evicted round brings it back.',
      parameters: {
        type: 'object',
        properties: {
          round: {
            type: 'integer',
            description: 'Step number to pin: 0 for the initial user prompt, 1 or higher for agent steps.',
          },
          lines: {
            type: 'string',
            description: 'Optional line range in the archived round file, e.g. "10-45" or "12". Omit to pin the whole round.',
          },
          label: {
            type: 'string',
            description: 'Short label describing why this block is pinned (e.g. "API ordering contract").',
          },
        },
        required: ['round'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: String(value) }],
      },
      async execute(args, exec) {
        const { sessionId } = resolveRuntimeSession(engine, exec)
        const res = engine.pin({
          sessionId,
          round: Number(args.round),
          lines: args.lines != null ? String(args.lines) : undefined,
          label: args.label != null ? String(args.label) : undefined,
        })
        return res.message
      },
    }),
  )

  disposers.push(
    ctx.tools.register({
      name: 'wb_unpin',
      description: 'Remove a previously pinned block by pin_id when it is no longer needed on the desk.',
      parameters: {
        type: 'object',
        properties: {
          pin_id: {
            type: 'string',
            description: 'The pin ID returned by wb_pin (e.g. "pin-1").',
          },
        },
        required: ['pin_id'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: String(value) }],
      },
      async execute(args, exec) {
        const { sessionId } = resolveRuntimeSession(engine, exec)
        const res = engine.unpin({
          sessionId,
          pin_id: String(args.pin_id ?? ''),
        })
        return res.message
      },
    }),
  )

  disposers.push(
    ctx.tools.register({
      name: 'wb_retrieve',
      description:
        'Retrieve exact verbatim lines of any archived round back onto your desk when your hypothesis changes or you need exact original details.',
      parameters: {
        type: 'object',
        properties: {
          round: {
            type: 'integer',
            description: 'Archived step number: 0 for the initial user prompt, 1 or higher for agent steps.',
          },
          start_line: {
            type: 'integer',
            description: 'Optional 1-indexed start line.',
          },
          end_line: {
            type: 'integer',
            description: 'Optional 1-indexed end line (inclusive).',
          },
        },
        required: ['round'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: String(value) }],
      },
      async execute(args, exec) {
        const { sessionId } = resolveRuntimeSession(engine, exec)
        const res = engine.retrieve({
          sessionId,
          round: Number(args.round),
          start_line: args.start_line != null ? Number(args.start_line) : undefined,
          end_line: args.end_line != null ? Number(args.end_line) : undefined,
        })
        if (!res.ok) return res.message
        return `${res.message}\n\n${res.content ?? ''}`
      },
    }),
  )

  return disposers
}
