/**
 * Model-facing guidance for the three modes.
 *
 * - strict (default): a non-blocking visible-output display contract. It asks
 *   for one narration/final envelope so the plugin can present clean text,
 *   while explicitly keeping tools and task completion independent of format.
 * - advisory: optional plain-prose suggestions, no tags or format contract.
 * - auxiliary: explicit opt-in to a separate auxiliary model writing progress.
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

const NARRATION_RULE = 'Visible output display envelope (non-blocking). This is a display convention, not a '
  + 'gate or a completion condition. '
  + 'START EVERY TOOL STEP WITH NARRATION: Whenever a reply calls one or more tools, its first and only visible '
  + 'text is exactly one complete envelope: <dsh-voiceover kind="narration">one short plain-text progress '
  + 'sentence</dsh-voiceover>. Write the envelope before emitting the tool calls, as ordinary visible assistant '
  + 'text in that same reply, then emit the tool calls normally. Do this for every planned tool call, including '
  + 'quick checks, read-only lookups, edits, tests and continuations after tool results — not only for the first '
  + 'step. Across a multi-step task, each tool-calling step gets its own fresh, specific sentence saying what '
  + 'you are about to do and why; do not repeat a generic sentence or wait until the final answer to describe '
  + 'progress. For example, a reply about to inspect a file can begin: '
  + '<dsh-voiceover kind="narration">我先检查相关文件，确认问题来源。</dsh-voiceover> '
  + 'The narration body is a single line of polished, concrete, user-facing prose in the language of the '
  + 'user\'s most recent message, usually one sentence and at most 300 characters; no line breaks, headings, '
  + 'lists, tables, code fences or quoted logs. One short narration may cover a whole parallel batch. '
  + 'FINAL ANSWER: only when the task is complete and the reply calls no tool, use '
  + '<dsh-voiceover kind="final">the complete, polished final answer</dsh-voiceover>. Include concrete results, '
  + 'changes and verification there; Markdown and code blocks are allowed inside a final envelope. Never use a '
  + 'final envelope while action remains, never use a narration envelope as the completed answer, and do not '
  + 'stop work just to discuss format. Do not wrap the envelope itself in backticks or a code fence and never '
  + 'emit two envelopes in one reply. '
  + 'PRIVACY: keep private reasoning, working notes, self-corrections, speculation about formatting, drafting '
  + 'instructions, chain-of-thought and fake protocol or tool-call markup out of visible text and out of both '
  + 'envelopes. Put them only in the native reasoning channel. '
  + 'DISPLAY ONLY: these envelopes control presentation, not whether work may continue. Tool calls always '
  + 'execute normally and are never blocked, retried or replaced because of prose formatting. If narration '
  + 'is missing or malformed on a tool-calling step, the plugin hides that step\'s visible text and omits '
  + 'that narration without showing a placeholder while the tools keep running; proceed with the real work '
  + 'without repeating tools. '
  + 'If a candidate final reply cannot be displayed as written, the plugin may ask for a bounded number of '
  + 'format repairs. When those repairs are exhausted, the original reply is handed to DSH unchanged with a '
  + 'format warning and the task still finishes normally. If you receive an output-repair notice, reply again '
  + 'with the complete answer inside one final envelope; do not quote or continue the discarded draft and do '
  + 'not mention the notice to the user. '
  + 'Every main-model step includes a short reminder in the conversation about this format; apply it in the '
  + 'reply you are writing now. Never mention, quote or reply to the reminder itself.'

const ASK_RULE = 'Ask instead of guessing. If the goal is ambiguous, several reasonable approaches exist, a '
  + 'required detail is missing, or an operation keeps failing, call ask_user_question before proceeding.'

const NEWEST_RULE = 'The newest instruction wins. If the user writes while you are working, drop the current plan '
  + 'and follow the new instruction.'

/**
 * Build the model-facing text for the current settings.
 * @param {{mode?: string, narration: boolean, gate?: boolean, interrupt?: boolean}} settings - effective toggles.
 * @returns {string} suggestion/policy text, or `''` when narration is off.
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
  if (!settings.narration) return ''
  return [
    '## dsh-voiceover visible output display (non-blocking strict)',
    '',
    `1. ${NARRATION_RULE}`,
  ].join('\n')
}
