import type { IncomingMessage, ServerResponse } from 'node:http'

export interface DshContentBlock {
  type: string
  text?: string
  content?: string
  [key: string]: unknown
}

export interface DshMessageSource {
  kind: string
  form?: string
  summary?: string
  [key: string]: unknown
}

export interface DshMessage {
  id?: string
  role: 'system' | 'user' | 'assistant' | 'tool' | 'developer' | string
  content: string | DshContentBlock[]
  source?: DshMessageSource
  name?: string
  tool_call_id?: string
  toolCallId?: string
  tool_calls?: unknown[]
  [key: string]: unknown
}

export interface DshUserMessage extends DshMessage {
  id: string
  role: 'user'
  content: DshContentBlock[]
  source: DshMessageSource
}

export interface DshGenerateOptions {
  model?: string
  provider?: string
  purpose?: string
  system?: string | DshContentBlock[]
  messages?: DshMessage[]
  sessionId?: string
  session?: { id?: string }
  metadata?: Record<string, unknown>
  [key: string]: unknown
}

export interface DshStreamChunk {
  type?: string
  usage?: {
    inputTokens?: number
    outputTokens?: number
    cacheReadTokens?: number
    cacheWriteTokens?: number
    totalTokens?: number
    input_tokens?: number
    output_tokens?: number
    cache_read_input_tokens?: number
    cache_creation_input_tokens?: number
    prompt_tokens?: number
    completion_tokens?: number
    [key: string]: unknown
  }
  [key: string]: unknown
}

export type DshSurfaceOp = 'append' | { op: 'replace'; startSeq: number; endSeq: number }

export interface DshSessionEvent {
  seq: number
  type: string
  time?: number | string
  surfaceOp?: DshSurfaceOp
  sourceEventSeqs?: readonly number[]
  data?: Record<string, unknown>
}

export interface DshSessionSurface {
  readonly nodes: readonly number[]
  readonly replaceGeneration?: number
  readonly contentGeneration?: number
}

export interface DshSessionLike {
  id: string
  readonly surface?: DshSessionSurface
  eventAt?(seq: number): DshSessionEvent | undefined
  snapshotEvents?(fromSeq?: number, toSeqExclusive?: number): readonly DshSessionEvent[]
  deriveEventMessage?(event: DshSessionEvent): DshMessage | null
  deriveMessages?(): readonly DshMessage[]
  append?(
    type: string,
    data: unknown,
    meta?: {
      surfaceOp?: DshSurfaceOp
      sourceEventSeqs?: number[]
    },
  ): DshSessionEvent | void
  events?(): Iterable<DshSessionEvent>
}

export interface DshAgentLike {
  id?: string
  sessionId?: string
  session?: DshSessionLike
}

export interface DshPreStepPayload {
  agent?: DshAgentLike
  messages: DshUserMessage[]
  turn: number
  step: number
  signal?: AbortSignal
}

export type DshPreStepDecision =
  | { kind: 'reject' }
  | {
      kind: 'enter'
      messages: DshUserMessage[]
      startsRequestSeries?: true
    }

export interface DshToolRunContext {
  sessionId?: string
  session?: DshSessionLike
  agent?: DshAgentLike
  signal?: AbortSignal
}

export interface DshToolDefinition<TArgs = Record<string, unknown>, TResult = unknown> {
  name: string
  description: string
  /** Standard JSON Schema object accepted by DSH assertSupportedJsonSchema. */
  parameters: {
    type: 'object'
    properties: Record<string, Record<string, unknown>>
    required?: string[]
    additionalProperties?: boolean
  }
  output: {
    schema: Record<string, unknown>
    render: (args: TArgs, value: TResult) => DshContentBlock[]
  }
  execute: (args: TArgs, exec?: DshToolRunContext) => Promise<TResult> | TResult
}

export interface DshWebServerRoute {
  kind: 'prefix' | 'exact'
  path: string
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
}

export interface DshWebServerLike {
  register(route: DshWebServerRoute): () => void
}

export interface DshPromptSection {
  name: string
  order?: number
  text: string
  interpolate?: boolean
}

export interface DshPromptPresentation {
  sections: DshPromptSection[]
  contexts?: unknown[]
  variables?: Record<string, unknown>
}

export interface DshSystemPromptLike {
  section(spec: DshPromptSection): () => void
}

export interface DshToolsLike {
  register<TArgs = Record<string, unknown>, TResult = unknown>(
    tool: DshToolDefinition<TArgs, TResult>
  ): () => void
}

export interface DshContextLike {
  tools?: DshToolsLike
  systemPrompt?: DshSystemPromptLike
  get?(name: string): unknown
  on?(event: string, listener: (...args: any[]) => any): () => void
  inject?(deps: string[], callback: (ctx: DshContextLike) => void | (() => void)): void
}
