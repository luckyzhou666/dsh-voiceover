/**
 * The fixed model-facing policy prompt.
 *
 * Registered through `systemPrompt.context()` (cache-safe: appended after the
 * retained history) and evaluated on every assembly, so `/narrator` toggles
 * take effect without touching the prefix cache.
 */

const NARRATION_RULE = 'Visible process narration before every action step. All user-visible assistant text must '
  + 'use the strict visible-output envelope below. The plugin buffers the model response and withholds raw, '
  + 'unwrapped, malformed or misplaced text before it can reach the user or session history. There are exactly '
  + 'two allowed envelopes. '
  + '(1) ACTION STEP: whenever the reply makes one or more tool calls, its entire visible text MUST be '
  + '<dsh-voiceover kind="narration">one short plain-text progress sentence</dsh-voiceover>, and the tool calls '
  + 'are emitted normally in the same reply. The narration body must be one single line of polished, concrete, '
  + 'user-facing prose in the language of the user\'s most recent message, usually one sentence and at most 300 '
  + 'characters. It tells the user what you are about to do and why. No line breaks, headings, lists, tables, '
  + 'code fences or quoted logs inside a narration envelope. Every tool and EVERY step uses this form — reading, '
  + 'searching, inspecting, testing, editing, running commands, managing plugins, and subagents alike. One short '
  + 'narration may cover a whole parallel batch. After results arrive, if another action follows, say briefly '
  + 'what changed or what you learned instead of repeating tool output. '
  + '(2) FINAL ANSWER: only when the task is actually complete and the reply makes no tool call, its entire '
  + 'visible text MUST be <dsh-voiceover kind="final">the complete, polished final answer</dsh-voiceover>. Include '
  + 'the concrete results, changes, and verification there. A final envelope may contain Markdown or code blocks. '
  + 'Never use a final envelope while action remains, never use a narration envelope as the last reply, and never '
  + 'send a standalone acknowledgement, plan, progress update or promise of future work without a tool call. '
  + 'Each reply must contain exactly one complete outer envelope, with no visible text before or after it. '
  + 'Do not wrap the envelope itself in backticks or a code fence, never emit two envelopes in one reply, and '
  + 'never leave a tool-call-only reply without its narration envelope. '
  + 'Private reasoning belongs only in the native reasoning channel. Never expose private working notes, '
  + 'self-corrections, speculation about formatting the reply, drafting instructions, chain-of-thought, or fake '
  + 'protocol/tool-call markup such as channel tags. Do not put any of that inside either envelope: thought-like '
  + 'or planning text inside an envelope is still leaked working material and will be rejected. '
  + 'If an automatic output-repair notice or continuation notice says your previous reply was withheld, discarded '
  + 'or only narration, act on the intended work immediately and reply from scratch with the correct envelope: '
  + 'either the narration envelope plus the intended tool calls, or the real final envelope when the task is done. '
  + 'Do not quote or continue the discarded draft or draft-like text and do not mention the notice to the user. '
  + 'If the bounded automatic repairs are exhausted, the plugin withholds your draft and ends the turn with a fixed '
  + 'user-facing fallback notice instead of exposing the text or turning the run into an error. '
  + 'Enforcement: a tool call without visible text is denied with NARRATOR-NO-NARRATION; when that happens, write '
  + 'the short commentary inside the narration envelope and immediately call the tool again in the same reply. '
  + 'Never mention the marker or the internal gate wording to the user.'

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
