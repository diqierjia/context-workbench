import type { WorkbenchConfig } from './types.js'

export function buildWorkbenchSystemPrompt(config: WorkbenchConfig): string {
  const warnPercent = Math.round(config.warnThresholdRatio * 100)
  const compactPercent = Math.round(config.compactionThresholdRatio * 100)

  return [
    '## Context Workbench',
    'You work on an active Context Workbench: throughout a multi-step task, actively weigh context clarity and size against prompt-cache cost, and use the workbench tools whenever the trade-off is worth it.',
    '#s0 is the initial user prompt; #s1, #s2, ... are completed agent steps.',
    'Step IDs never shift. Originals are archived verbatim on disk and retrievable via `wb_retrieve`.',
    '',
    'Tools:',
    '- `wb_evict(from_round, to_round, title, note)` replaces completed steps with your semantic note.',
    '  It can span earlier evicted ranges to consolidate older notes.',
    '- `wb_pin(round, lines?, label?)` keeps verbatim lines in the stable prefix.',
    '  Pins are unaffected by evict or fallback compaction.',
    '- `wb_unpin(pin_id)` removes a pin.',
    '- `wb_retrieve(round, start_line?, end_line?)` retrieves original archived lines.',
    '',
    'Mechanics:',
    `- Keeping steps preserves the prompt cache (cached reads cost much less than uncached input), while all kept tokens stay in context and are re-read on every future step; reaching ~${compactPercent}% of the context window triggers automatic fallback compaction (which still preserves pins verbatim and keeps archives retrievable).`,
    '- Evicting (`wb_evict`) reduces context size and noise on future steps (replaced by your note, with verbatim originals still retrievable via `wb_retrieve`), while invalidating the prompt cache from the evicted position onward so downstream tokens are recomputed at full input price once.',
    '- Changing pins rebuilds the prefix cache once; pairing `wb_evict` with another tool call avoids an extra turn.',
    `- The tail \`[Workbench | ...]\` line shows active step IDs, desk occupancy, and recent cache hit rate when available (and lists the largest steps near ~${warnPercent}% of the context window).`,
    '',
    'Whether, when, and what to evict or pin is entirely your call.',
  ].join('\n')
}
