/**
 * Model-facing suggestions.
 *
 * Auxiliary (the default) tells the main model that a separate auxiliary
 * model writes process narration while final answers pass through unchanged.
 * Advisory is deliberately ordinary prose: no required wire
 * format, no mention of interception, and no claim that a plugin will repair,
 * withhold or replace a reply. Strict mode keeps the optional legacy policy
 * for people who explicitly opt into it in configuration.
 */

const ADVISORY_HEADER = '## dsh-voiceover suggestions (optional reminders, not enforced)'

const AUXILIARY_HEADER = '## dsh-voiceover auxiliary narration'

const AUXILIARY_RULE = 'A separate auxiliary model writes the brief process narration shown to the user. '
  + 'Focus on completing the task and calling the tools you need. On a step that calls tools, any visible text '
  + 'you emit is discarded and replaced by one short narration from the auxiliary model; this never blocks, '
  + 'retries or replaces your tool calls. You may proceed directly with tool calls without writing progress '
  + 'commentary. Keep private reasoning, rough notes and self-corrections in the native hidden reasoning channel. '
  + 'When the task is complete and you make no tool calls, write the complete final answer normally in visible '
  + 'text; it is shown unchanged and is not rewritten. Do not wait for, mention or imitate the auxiliary narration.'

const ADVISORY_NARRATION = 'Brief progress narration is welcome but optional. When it helps the user follow '
  + 'your work, you may write one short, concrete sentence in ordinary visible assistant text before tool calls, '
  + 'saying what you are about to do and why. Use plain prose in the language of the user\'s most recent message. '
  + 'This is a style suggestion, not a format contract: no plugin-specific tags, envelopes, labels, headings or '
  + 'special markup are needed, and omitting narration is fine. Do not repeat a step just to add narration, and '
  + 'do not let commentary replace the actual work or the final answer. Continue using tools normally and give '
  + 'the concrete result and verification when the task is complete. Keep private reasoning, rough notes, '
  + 'self-corrections and drafting instructions in the native hidden reasoning channel instead of putting them '
  + 'in visible replies.'

const ADVISORY_ASK = 'Ask the user only when a missing decision or detail genuinely blocks progress; otherwise '
  + 'make the reasonable low-risk choice and continue.'

const ADVISORY_NEWEST = 'If the user sends a new instruction while you work, prefer the newest instruction and '
  + 'adjust the plan as needed.'

// Optional strict policy. It is selected only by config.mode === 'strict'.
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
 * Build the model-facing text for the current settings.
 * @param {{mode?: string, narration: boolean, gate: boolean, interrupt: boolean}} settings - effective toggles.
 * @returns {string} suggestion/policy text, or `''` when narration is off in advisory mode.
 */
export function buildPromptText(settings) {
  if (settings.mode === 'auxiliary') {
    if (!settings.narration) return ''
    return [AUXILIARY_HEADER, '', `1. ${AUXILIARY_RULE}`, `2. ${ADVISORY_ASK}`, `3. ${ADVISORY_NEWEST}`].join('\n')
  }
  if (settings.mode !== 'strict') {
    if (!settings.narration) return ''
    return [ADVISORY_HEADER, '', `1. ${ADVISORY_NARRATION}`, `2. ${ADVISORY_ASK}`, `3. ${ADVISORY_NEWEST}`].join('\n')
  }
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
