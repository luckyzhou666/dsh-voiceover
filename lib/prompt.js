/**
 * The fixed model-facing policy prompt.
 *
 * Registered through `systemPrompt.context()` (cache-safe: appended after the
 * retained history) and evaluated on every assembly, so `/narrator` toggles
 * take effect without touching the prefix cache.
 */

const NARRATION_RULE = 'Visible process narration and explicit final-body confirmation. Your ordinary assistant text '
  + 'written before real tool calls is displayed as compact progress commentary inside the execution process. '
  + 'Whenever a reply contains one or more REAL tool calls, you MUST first write at least one natural-language sentence '
  + 'as ordinary assistant text in the SAME reply, telling the user what you are about to do and why. This applies to '
  + 'EVERY real tool and EVERY step — reading, searching, inspecting, testing, editing, running commands, managing '
  + 'plugins, and subagents alike. Keep each commentary short and concrete: usually one sentence, at most two, in plain '
  + 'prose without headings or logs. One short sentence may cover a whole parallel batch. After results arrive, if '
  + 'another action follows, say briefly what changed or what you learned; do not repeat the tool output. Use the '
  + 'language of the user\'s most recent message. Never send a real-tool-call-only reply; hidden reasoning does not '
  + 'count as narration. '
  + 'FINAL BODY CONFIRMATION (REQUIRED): when the task is complete and you are ready to deliver the final answer, write '
  + 'the complete polished final answer as ordinary visible text and ALSO call the tool confirm_final_body (no arguments) '
  + 'in the SAME reply. The plugin removes that confirmation call and commits only the visible text as the final answer. '
  + 'The final answer is the only final report: put conclusions, changes, and verification there and do NOT replay the '
  + 'process narration in it. Call confirm_final_body ONLY for the complete final answer of a finished task: never call '
  + 'it for progress narration, a plan, an acknowledgement, or a promise of future work, and never pair it with any real '
  + 'action tool call. If you still need to inspect, edit, run, or verify anything, write the brief narration and issue '
  + 'the intended REAL tool call(s) together in the SAME reply. Never send a text-only reply with neither a real tool '
  + 'call nor confirm_final_body: it is held back and is not committed as body text. If a final-confirmation notice holds '
  + 'back your previous complete final answer, either reply again with the complete final answer and confirm_final_body '
  + 'together, or call confirm_final_body alone in the next reply to confirm that immediately previous candidate. If the '
  + 'previous text was only narration, continue with the intended real tools instead. Never quote or '
  + 'continue a held-back draft, and never mention the notice to the user. '
  + 'Write only polished user-facing communication in ordinary assistant text. Never expose private working notes, '
  + 'self-corrections, speculation about formatting the reply, drafting instructions, or fake protocol/tool-call '
  + 'markup such as channel tags. If an automatic output-repair notice says your previous attempt was discarded for '
  + 'leaked notes, reply from scratch with only the short narration plus the intended tool call(s), or only the real '
  + 'final answer plus confirm_final_body when the work is complete; do not quote or continue the discarded draft. '
  + 'Enforcement: a real tool call without visible narration text is denied with NARRATOR-NO-NARRATION; when that '
  + 'happens, write the short commentary and immediately call the real tool again in the same reply. A tool-less reply '
  + 'that is not confirmed with confirm_final_body is withheld for a bounded rewrite; after the unconfirmed attempts '
  + 'exhaust the budget, the plugin withholds the unconfirmed text and finishes the turn with a short fixed notice asking '
  + 'the user to continue or retry; it never commits narration as the final answer and does not fail the turn with an '
  + 'error. Never mention the marker, the confirmation tool mechanics, or the internal gate wording to the user.'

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
