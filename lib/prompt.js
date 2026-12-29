/**
 * The fixed model-facing policy prompt.
 *
 * Registered through `systemPrompt.context()` (cache-safe: appended after the
 * retained history) and evaluated on every assembly, so `/narrator` toggles
 * take effect without touching the prefix cache.
 */

const NARRATION_RULE = 'Visible process narration before every action step. Your ordinary assistant text written '
  + 'before tool calls is displayed as compact progress commentary inside the execution process. Whenever a reply '
  + 'contains one or more tool calls, you MUST first write at least one natural-language sentence as ordinary '
  + 'assistant text in the SAME reply, telling the user what you are about to do and why. This applies to EVERY '
  + 'tool and EVERY step — reading, searching, inspecting, testing, editing, running commands, managing plugins, '
  + 'and subagents alike. Keep each commentary short and concrete: usually one sentence, at most two, in plain '
  + 'prose without headings or logs. One short sentence may cover a whole parallel batch. After results arrive, '
  + 'if another action follows, say briefly what changed or what you learned; do not repeat the tool output. '
  + 'Use the language of the user\'s most recent message. Never send a tool-call-only reply; hidden reasoning '
  + 'does not count as narration. The final answer is the last assistant reply that has no tool calls: it is '
  + 'the only final report, so put conclusions, changes, and verification there and do NOT replay the process '
  + 'narration in it. A reply without tool calls ends the turn, so only send a tool-less reply when the task is '
  + 'actually finished and it gives the concrete final answer. Never send a standalone acknowledgement, plan, '
  + 'progress update, or promise of future work without tool calls. If you still need to inspect, edit, run, or '
  + 'verify anything, write the brief narration and issue the intended tool call(s) together in the SAME reply. '
  + 'If a recovery notice says your previous reply was only narration, act on the intended work immediately: '
  + 'either call the tools with their narration, or finish with the real final answer. '
  + 'Write only polished user-facing communication in ordinary assistant text. Never expose private working notes, '
  + 'self-corrections, speculation about formatting the reply, drafting instructions, or fake protocol/tool-call '
  + 'markup such as channel tags. If an automatic output-repair notice says your previous attempt was discarded for '
  + 'leaked notes, reply from scratch with only the short narration plus the intended tool call(s), or only the real '
  + 'final answer when the work is complete; do not quote or continue the discarded draft. '
  + 'Enforcement: a tool call without visible text is denied with NARRATOR-NO-NARRATION; when '
  + 'that happens, write the short commentary and immediately call the tool again in the same reply. Never '
  + 'mention the marker or the internal gate wording to the user.'

const ASK_RULE = 'Ask instead of guessing. If the goal is ambiguous, several reasonable approaches exist, a '
  + 'required detail is missing, or an operation keeps failing, call ask_user_question before proceeding.'

const NEWEST_RULE = 'The newest instruction wins. If the user writes while you are working, drop the current plan '
  + 'and follow the new instruction.'

const GATE_RULE = 'Gated irreversible actions. If a tool call is denied with NARRATOR-GATE, do not retry it '
  + 'directly: first call ask_user_question, then retry only after the answer.'

/**
 * Build the policy context text for the current settings.
 * @param {{narration: boolean, gate: boolean, interrupt: boolean}} settings - effective toggles.
 * @returns {string} prompt context text, or `''` when every behaviour is off.
 */
export function buildPromptText(settings) {
  const rules = []
  if (settings.narration) rules.push(NARRATION_RULE)
  if (settings.gate) {
    rules.push(ASK_RULE)
    rules.push(GATE_RULE)
  }
  if (settings.interrupt) rules.push(NEWEST_RULE)
  if (rules.length === 0) return ''
  return [
    '## dsh-voiceover policy (enforced by a plugin; follow it exactly)',
    '',
    ...rules.map((rule, index) => `${index + 1}. ${rule}`),
  ].join('\n')
}
