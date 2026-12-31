/**
 * Per-step narration reminders for the default strict display layer.
 *
 * DSH calls `agent/pre-step` once before each proposed model step. We append
 * one ordinary, durable user-role context message to the downstream decision;
 * we do not touch the real user's messages, tools, results, or completion
 * state. Reminders are advisory context only. If anything here fails, the
 * downstream decision passes through unchanged.
 */
import { contextMessage } from './messages.js'

/** Stable summary stored on the reminder message source. */
export const STEP_REMINDER_SUMMARY = 'narration reminder'

/** The short instruction appended before each main-model step. */
export const STEP_REMINDER_TEXT = 'dsh-voiceover step reminder: Before calling any tool in this reply, '
  + 'write its visible narration as exactly one <dsh-voiceover kind="narration">…</dsh-voiceover> envelope. '
  + 'Inside it, write one short, concrete sentence in the language of the user\'s most recent message describing '
  + 'what you are about to do and why. Emit that envelope as ordinary visible text in the SAME reply as the '
  + 'tool calls; hidden reasoning does not count. Write a fresh narration sentence for every continuation step '
  + 'after tool results, including quick lookups, read-only checks and parallel tool batches. Put nothing '
  + 'outside the envelope. If you need no tools and the task is truly complete, reply with the complete answer '
  + 'inside one <dsh-voiceover kind="final">…</dsh-voiceover> envelope instead. Do not mention this reminder.'

/**
 * Build one frozen user-role reminder. Its source identifies plugin context,
 * not a new user request.
 * @param {string} [text] - instruction text, overridable for tests.
 * @returns {Readonly<object>} frozen context message.
 */
export function createStepReminderMessage(text = STEP_REMINDER_TEXT) {
  return contextMessage(text, STEP_REMINDER_SUMMARY)
}

function isRootAgent(agent) {
  const depth = agent?.session?.header?.delegationDepth
  return typeof depth !== 'number' || depth <= 0
}

function warn(logger, error) {
  if (logger && typeof logger.warn === 'function') {
    try {
      logger.warn(`dsh-voiceover: step reminder failed; continuing without extra context: ${error?.message ?? String(error)}`)
    } catch {
      // Diagnostics must never be able to block a step.
    }
  }
}

/**
 * Create the fail-open `agent/pre-step` waterfall listener.
 * @param {{runtime: object, logger?: object, makeReminder?: () => object}} options - runtime settings and diagnostics.
 * @returns {{onPreStep: (payload: object, next: () => Promise<object>) => Promise<object>}} hook handler.
 */
export function createStepReminder({ runtime, logger, makeReminder = createStepReminderMessage }) {
  return {
    /**
     * Run downstream first, then append one reminder to an admitted step.
     * Downstream rejections and errors pass through untouched. Our own errors
     * are logged and always fail open to the unmodified downstream decision.
     * @param {object} payload - agent/pre-step payload from DSH.
     * @param {() => Promise<object>} next - downstream waterfall continuation.
     * @returns {Promise<object>} downstream decision, optionally with one appended reminder.
     */
    async onPreStep(payload, next) {
      const decision = await next()
      try {
        if (!runtime?.settings?.narration) return decision
        if (!decision || decision.kind !== 'enter') return decision
        if (payload?.signal?.aborted) return decision
        if (!isRootAgent(payload?.agent)) return decision
        const admitted = Array.isArray(decision.messages) ? decision.messages : []
        const alreadyReminded = admitted.some(message =>
          message?.source?.kind === 'narrator'
          && message.source.form === 'notice'
          && message.source.summary === STEP_REMINDER_SUMMARY)
        if (alreadyReminded) return decision
        const reminder = makeReminder()
        if (!reminder || typeof reminder !== 'object') return decision
        return { ...decision, messages: [...admitted, reminder] }
      } catch (error) {
        warn(logger, error)
        return decision
      }
    },
  }
}
