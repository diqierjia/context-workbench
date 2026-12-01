import type { DshContentBlock, DshMessage } from './dsh-types.js'

/**
 * Fast, deterministic token estimator tuned for mixed CJK + English/code text.
 * - CJK characters ≈ 1.4 tokens each (conservative upper bound for safety)
 * - ASCII / code characters ≈ 0.28 tokens each (~3.6 chars/token)
 */
export function estimateTokens(text: string): number {
  if (!text) return 0
  let cjk = 0
  let other = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk++
    } else {
      other++
    }
  }
  return Math.max(1, Math.ceil(cjk * 1.4 + other * 0.28))
}

export function extractMessageText(message: DshMessage): string {
  if (typeof message.content === 'string') {
    return message.content
  }
  if (Array.isArray(message.content)) {
    return message.content
      .map((block: DshContentBlock) => {
        if (typeof block.text === 'string') return block.text
        if (typeof block.content === 'string') return block.content
        return JSON.stringify(block)
      })
      .join('\n')
  }
  if (message.content == null) return ''
  return JSON.stringify(message.content)
}

export function estimateMessageTokens(message: DshMessage): number {
  const baseOverhead = 6
  const contentText = extractMessageText(message)
  const toolCallsText = message.tool_calls ? JSON.stringify(message.tool_calls) : ''
  return baseOverhead + estimateTokens(contentText) + (toolCallsText ? estimateTokens(toolCallsText) : 0)
}

export function formatTokensK(tokens: number): string {
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(tokens >= 10_000 ? 0 : 1)}K`
  }
  return `${tokens}`
}
