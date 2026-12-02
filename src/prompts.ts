import type { WorkbenchConfig } from './types.js'
import { formatTokensK } from './tokens.js'

export function buildWorkbenchSystemPrompt(config: WorkbenchConfig): string {
  const warnK = formatTokensK(Math.round(config.contextWindowTokens * config.warnThresholdRatio))
  const compactK = formatTokensK(Math.round(config.contextWindowTokens * config.compactionThresholdRatio))
  const minEvictK = formatTokensK(config.minEvictTokens)

  return [
    '## Context Workbench',
    'Tidying your context is mainly not about saving space. It is about removing noise that distorts your judgment, especially noise you produced yourself:',
    '- attempts that went nowhere, guesses you abandoned',
    '- long outputs you have finished reading and already drew conclusions from',
    '- old plans that have been overturned',
    'Left in view, they keep pulling you back to old lines of thought.',
    '',
    'How it works:',
    '- The initial user prompt is #s0; agent steps are #s1, #s2, … . Each gets a permanent step ID and is archived verbatim on disk and can be evicted when no longer needed, or kept or pinned with `wb_pin` if still needed. Keep #s0 by evicting from #s1 onward during the same task; evict from #s0 when moving to a new topic. Step IDs never shift after evictions, and nothing is ever permanently deleted.',
    '- Because numbering is per step, you can evict earlier finished steps mid-task during a long tool loop without waiting for the user to reply.',
    '- You have three core capabilities (4 tools):',
    `  - \`wb_evict(from_round, to_round, title, note, force?)\`: takes finished steps off your desk and leaves your semantic note in their place. To keep a step in the middle, evict around it. Under ${minEvictK} tokens it returns a reminder (with downstream cache-reset cost) first; pass \`force=true\` if you still want to clear that noise right away.`,
    '  - `wb_pin(round, lines?, label?)`: copies verbatim lines (e.g. `"10-45"`) or a whole step into a pinned block in the stable prefix; `wb_evict` cannot remove it and 95% fallback compaction keeps it verbatim. Pinning an evicted step brings those exact lines back.',
    '  - `wb_unpin(pin_id)`: removes a pinned block when no longer needed.',
    '  - `wb_retrieve(round, start_line?, end_line?)`: reads the exact original archived lines of any step back onto the tail of your desk when your hypothesis changes.',
    '- `wb_evict` can span earlier evicted ranges to merge bulky old notes into one shorter note.',
    '- Finished work suits `wb_evict`; material you keep consulting (hard constraints, specs, invariants) suits `wb_pin`. Reserve `wb_pin` for durable invariants because changing pins rebuilds the prefix cache once.',
    '- The current in-progress step cannot be evicted. Pair `wb_evict` in the same response as your next tool call when convenient so it does not spend an extra step on its own.',
    '',
    'Writing the note: it is the only thing your future self will see of those evicted steps until retrieved. Record:',
    '- concrete conclusions and exact values (file paths, line numbers, metrics, error text)',
    '- what was ruled out and why failed attempts failed, so you do not retry them',
    '- open leads and a one-line summary for files/steps you may need again, so you know when to call `wb_retrieve`.',
    '',
    'Costs & thresholds:',
    '- Every token on your desk is re-read on every subsequent step.',
    '- Each step ends with a compact `[Workbench | ...]` tail status line showing your next step ID, active steps on desk, and window occupancy.',
    '- An evict resets prompt cache from the evicted position onward, so batching evictions or evicting recent finished blocks (or tidying after an idle cache expiry) is cheaper.',
    `- From ~${warnK}, the tail status line highlights the largest steps currently on your desk.`,
    `- At ~${compactK}, fallback compaction triggers automatically: pinned blocks stay verbatim in the prefix, while older steps and prior eviction notes are compacted together with a 1-line archive pointer so any original step can still be retrieved via \`wb_retrieve\`.`,
    'When to evict, what to evict, and how to write the note is your call. Harness reminders are only hints.',
  ].join('\n')
}
