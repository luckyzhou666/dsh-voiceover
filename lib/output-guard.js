/**
 * Pre-commit validation of one model attempt's user-visible text.
 *
 * DSH publishes transient assistant/content frames and then asks listeners at
 * `agent/request-finish` whether the finished attempt may be committed. This
 * guard reconstructs visible text from those frames and requires every
 * tool-less candidate to carry the explicit model confirmation recorded by
 * the final-confirmation stream projection. There is no keyword guess about
 * whether prose is narration or a final answer: without confirmation the text
 * is held back.
 *
 * Leaked notes and unconfirmed text are rejected strictly: when the bounded
 * retry budget is exhausted the hook throws, so the only durable result is a
 * hidden `assistant/attempt` and a turn error. Empty replies remain eligible
 * for the post-commit turn-stopping continuation guard after their budget.
 */
import { contextMessage } from './messages.js'
import { CONFIRM_TOOL_NAME } from './final-confirmation.js'

const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g

const STRONG_TAG = /<\s*\/?\s*(?:think|thinking|analysis|commentary|scratchpad|reasoning|tool_call|tool-call|function_call)\b[^>\n]{0,80}>|<\|\s*[^|\n]{1,40}\s*\|>|\bassistant\s+to\s*=\s*(?:multi_tool_use|functions|[\w.-]+\.\w+)/i
const SELF_OUTPUT = /\b(?:my|our)\s+(?:own\s+)?(?:visible\s+|actual\s+|final\s+)?(?:output|response|reply|answer|message|commentary|generation|draft|reasoning|thoughts?|thinking)\b/i
const META_SELF = /\b(?:self[-\s]?correction|previous\s+(?:attempt\s+)?(?:messages?|response|reply|attempt|turn|assistant\s+message)|earlier\s+(?:message|response|reply|attempt)|in\s+(?:my|this)\s+thought|the\s+transcript|in\s+actual\s+generated\s+message|actual\s+generated\s+message|as\s+(?:the\s+)?assistant|as\s+an?\s+(?:ai|language\s+model)|no\s+more\s+internal)\b/i
const FIRST_OUTPUT = /\b(?:i|we)(?:'ll|\s+will|\s+shall|\s+must|\s+need(?:\s+to)?|\s+should|\s+have(?:\s+to)?|\s+can|\s+could|'m\s+going\s+to|'re\s+going\s+to|'m\s+about\s+to|'re\s+about\s+to|\s+am\s+going\s+to|\s+are\s+going\s+to)\b[^.!?\n]{0,100}\b(?:includes?|include|contain|contains|emit|produce|generate|write|send|output|provide|put|format|deliver|return|call|invoke|use)\b[^.!?\n]{0,70}\b(?:visible\s+)?(?:text|commentary|tool[- ]?calls?|tools|channel|format|tags?|markers?|the\s+message|a\s+message|the\s+response|a\s+response)\b/i
const LET_OUTPUT = /\b(?:let me|let's|let us)\s+(?:just\s+|now\s+|actually\s+)?(?:write|produce|generate|emit|output|send|call|say|put|make)\b[^.!?\n]{0,60}\b(?:text|commentary|tool[- ]?calls?|tools?|channel|format|markers?|tags?|the\s+post|the\s+actual|actual|it\s+now|now)\b/i
const ENSURE_OUTPUT = /\b(?:ensure|make sure)\b[^.!?\n]{0,70}\b(?:includes?|include|has|have|contains?|put|write|emit|produce|output|send)\b[^.!?\n]{0,60}\b(?:text|commentary|tool[- ]?calls?|message|visible|output)\b/i
const I_DEONTIC = /\b(?:i|we)\s+(?:really\s+)?(?:need|must|should|have to|ought to|got to)\b/i
const I_COG = /\b(?:i|we)\s+(?:think|believe|realize|guess|suppose|wonder|remember|feel)\b/i
const I_FUTURE = /\b(?:i|we)(?:'ll|\s+will|\s+shall|'m\s+going\s+to|'re\s+going\s+to|\s+am\s+going\s+to|\s+are\s+going\s+to)\b/i
const WAIT_MARKER = /\b(?:wait(?:\s+again)?|hold on|hmm+|oops|sorry)\b(?=\s*[,!.?]|\s+(?:i|we|the|this|that|it|again|still|need|must|should|let|why|what|no)\b)/gi
const CONTROL_FRAGMENT = /(?:^|[.!?。]\s+|\n\s*)(?:proceed|generate|enough|done|stop|send it|let's send|let's produce|let's just call tools|call tools now|no more internal(?:\s+\w+)?)\s*(?=[.!?。]|\n|$)/gi
const META_TERM = /\b(?:tool[- ]?calls?|commentary(?:\s+(?:text|message|channel|block))?|assistant\s+(?:message|reply|text|output|response)|user[- ]visible|final\s+(?:output|message|reply|answer)|internal\s+(?:analysis|thoughts?|reasoning|monologue)|chain[- ]of[- ]thought|scratchpad|generated\s+message|the\s+interface|the\s+gateway|the\s+transcript|channel)\b/gi
const FIRST_PERSON_WORD = /\b(?:i|me|my|mine|we|us|our|ours|i'm|i'll|i've|we'll)\b/gi
const CJK = /[\u3400-\u9FFF]/

function warn(logger, message, error) {
  if (logger && typeof logger.warn === 'function') {
    logger.warn(`dsh-voiceover: ${message}: ${error?.message ?? String(error)}`)
  }
}

function countMatches(regex, text) {
  const matches = text.match(regex)
  return Array.isArray(matches) ? matches.length : 0
}

function stripCode(value) {
  let prose = value.replace(/\r\n?/g, '\n')
  prose = prose.replace(/(^|\n)[ \t]{0,3}(```+|~~~+)[^\n]*\n[\s\S]*?(?:\n[ \t]{0,3}\2[ \t]*(?=\n|$)|$)/g, '$1 ')
  prose = prose.replace(/`[^`\n]{1,240}`/g, ' ')
  return prose
}

function hasRepeatedLongPassage(prose) {
  const seen = new Set()
  for (const part of prose.split(/[。！？!?\n]+/)) {
    const normalized = part.replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase()
    if (normalized.length < 36) continue
    if (seen.has(normalized)) return true
    seen.add(normalized)
  }
  return false
}

/**
 * Whether visible assistant text contains strong evidence of leaked private
 * working notes: protocol/thinking tags, self-references about producing the
 * reply, self-corrections or repeated drafting fragments. Ordinary finished
 * reports and ordinary task narration do not accumulate those signals.
 *
 * @param {unknown} value - assembled visible assistant text.
 * @returns {boolean} whether the draft should be rejected before commit.
 */
export function looksLikeLeakedDraft(value) {
  if (typeof value !== 'string') return false
  const raw = value.replace(ZERO_WIDTH, '')
  if (raw.trim().length === 0) return false
  const prose = stripCode(raw).replace(/[’‘]/g, "'")
  if (prose.trim().length === 0) return false
  if (STRONG_TAG.test(prose)) return true

  const lower = prose.toLowerCase()
  let score = 0
  let signals = 0

  if (SELF_OUTPUT.test(lower)) { score += 2; signals += 1 }
  if (META_SELF.test(lower)) { score += 2; signals += 1 }
  if (FIRST_OUTPUT.test(lower)) { score += 2; signals += 1 }
  if (LET_OUTPUT.test(lower)) { score += 1; signals += 1 }
  if (ENSURE_OUTPUT.test(lower)) { score += 1; signals += 1 }
  if (I_DEONTIC.test(lower) || I_COG.test(lower)) { score += 1; signals += 1 }
  if (I_FUTURE.test(lower)) score += 1

  const waits = countMatches(WAIT_MARKER, lower)
  if (waits > 0) { score += Math.min(waits, 2); signals += 1 }

  const fragments = countMatches(CONTROL_FRAGMENT, lower)
  if (fragments >= 2) { score += 2; signals += 1 }

  const metaTerms = countMatches(META_TERM, lower)
  if (metaTerms >= 2) { score += 1; signals += 1 }

  if (CJK.test(prose) && countMatches(FIRST_PERSON_WORD, lower) >= 3 && waits > 0) {
    score += 2
    signals += 1
  }
  if (hasRepeatedLongPassage(prose)) { score += 2; signals += 1 }

  return score >= 4 && signals >= 2
}

function noticeFor(kind, attempt, limit) {
  let opening
  let closing
  let suffix
  if (kind === 'leaked-draft') {
    opening = 'Your previous attempt mixed private working notes or drafting instructions into the user-visible text, '
      + 'so it was discarded before it could be saved or shown. '
      + 'Reply again from scratch. Write only polished user-facing communication: for an action step, one short '
      + 'natural-language sentence in the user\'s language together with the intended tool call(s); for a finished '
      + 'task, only the concrete final result. Never reveal internal deliberation, self-corrections, notes about how '
      + 'to format or emit the reply, protocol/tool-call markup, or meta-commentary about producing the response. '
      + 'Do not quote or continue the discarded draft. '
    closing = 'Do not mention this notice to the user. '
    suffix = `Automatic output repair ${attempt}/${limit}.`
  } else if (kind === 'empty-reply') {
    opening = 'Your previous reply contained no user-visible answer and no real tool call, so it was held back from this attempt. '
    closing = 'If the task is finished and you have the complete final answer, reply with the full final answer as ordinary '
      + `visible text and include one ${CONFIRM_TOOL_NAME} tool call in the SAME reply. `
      + 'If work remains, write the brief narration together with the intended real tool call(s) in the SAME reply. '
      + `Never call ${CONFIRM_TOOL_NAME} for narration, and never send narration alone. `
      + 'Do not mention this notice to the user. '
    suffix = `Automatic final confirmation ${attempt}/${limit}.`
  } else {
    opening = 'Your previous reply was not committed as body text because it contained no real tool call and did not include '
      + `the required ${CONFIRM_TOOL_NAME} confirmation tool call in the same reply. `
    closing = 'If that text is the complete final answer for a finished task, reply again with the complete final answer as '
      + `ordinary visible text and include one ${CONFIRM_TOOL_NAME} tool call in the SAME reply, or call ${CONFIRM_TOOL_NAME} `
      + 'alone in the next reply to confirm that immediately previous complete final answer. '
      + `The plugin removes that confirmation call and commits the confirmed text as the final answer. `
      + 'If the text was only progress narration, do not resend it alone: write the brief narration together with the '
      + 'intended real tool call(s) in the SAME reply. '
      + `Never call ${CONFIRM_TOOL_NAME} for narration or pair it with a real tool call. `
      + 'Do not mention this notice to the user. '
    suffix = `Automatic final confirmation ${attempt}/${limit}.`
  }
  return `${opening}${closing}(${suffix})`
}

function emptyAttempt(attemptId, turn, step) {
  return { attemptId, turn, step, order: [], blocks: new Map(), hasToolCalls: false }
}

function ensureBlock(attempt, index, type) {
  let block = attempt.blocks.get(index)
  if (!block) {
    block = { type, text: '', closed: false }
    attempt.blocks.set(index, block)
    attempt.order.push(index)
  }
  return block
}

function assembledText(attempt) {
  if (!attempt) return ''
  return attempt.order
    .map(index => attempt.blocks.get(index))
    .filter(block => block && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
}

/**
 * Create the pre-commit output guard.
 * @param {{runtime: object, agents: {get: Function}, logger?: object, isConfirmed?: Function, rememberCandidate?: Function, armFallback?: Function}} options - shared state plus confirmation handoff.
 * @returns {{onStream: Function, onRequestFinish: Function}} hook handlers.
 */
export function createOutputGuard({ runtime, agents, logger, isConfirmed, rememberCandidate, armFallback }) {
  return {
    /**
     * Reconstruct visible text for the active attempt from transient frames.
     * @param {{agent: object, frame: object}} payload - assistant-stream payload.
     */
    onStream(payload) {
      try {
        const agent = payload?.agent
        const frame = payload?.frame
        if (!agent || !frame) return
        const state = agents.get(agent)
        if (frame.type === 'start') {
          state.outputAttempt = emptyAttempt(frame.attemptId, frame.turn, frame.step)
          return
        }
        if (frame.type === 'end') {
          if (state.outputAttempt?.attemptId === frame.attemptId) state.outputAttempt = undefined
          return
        }
        if (frame.type !== 'chunk') return
        const attempt = state.outputAttempt
        if (!attempt || attempt.attemptId !== frame.attemptId) return
        const chunk = frame.chunk
        if (!chunk || typeof chunk !== 'object') return
        if (chunk.type === 'block-start') {
          ensureBlock(attempt, chunk.index, chunk.blockType)
          if (chunk.blockType === 'tool-call') attempt.hasToolCalls = true
          return
        }
        if (chunk.type === 'text-delta') {
          const block = ensureBlock(attempt, chunk.index, 'text')
          if (!block.closed && typeof chunk.text === 'string') block.text += chunk.text
          return
        }
        if (chunk.type === 'reasoning-delta') {
          ensureBlock(attempt, chunk.index, 'reasoning')
          return
        }
        if (chunk.type === 'tool-call-delta') {
          ensureBlock(attempt, chunk.index, 'tool-call')
          attempt.hasToolCalls = true
          return
        }
        if (chunk.type === 'block-end') {
          const blockType = chunk.block?.type
          if (typeof blockType !== 'string') return
          const block = ensureBlock(attempt, chunk.index, blockType)
          if (block.closed) return
          block.closed = true
          block.type = blockType
          if (blockType === 'tool-call') attempt.hasToolCalls = true
          if (blockType === 'text' && typeof chunk.block.text === 'string') block.text = chunk.block.text
        }
      } catch (error) {
        if (logger && typeof logger.warn === 'function') logger.warn(`dsh-voiceover: assistant-stream observation failed: ${error?.message ?? String(error)}`)
      }
    },

    /**
     * Validate a completed attempt before the loop commits its message.
     * @param {object} payload - agent/request-finish payload.
     * @param {() => Promise<object>} next - downstream waterfall decision.
     * @returns {Promise<object>} retry decision or the downstream result.
     */
    async onRequestFinish(payload, next) {
      const downstream = await next()
      if (downstream?.kind === 'retry') return downstream
      let issue = null
      let rejecting = null
      try {
        if (!runtime.settings.narration) return downstream
        const limit = runtime.config.maxOutputRetries
        if (!Number.isInteger(limit) || limit < 0) return downstream
        const agent = payload?.agent
        if (!agent || payload.signal?.aborted) return downstream
        const reasonKind = payload.reason?.kind
        if (reasonKind === 'error' || reasonKind === 'aborted') return downstream
        const state = agents.get(agent)
        const attempt = state.outputAttempt
        if (!attempt || attempt.attemptId !== payload.attemptId) return downstream
        if (attempt.turn !== payload.turn || attempt.step !== payload.step) return downstream

        const text = assembledText(attempt).trim()
        if (looksLikeLeakedDraft(text)) {
          issue = 'leaked-draft'
        } else if (!attempt.hasToolCalls) {
          if (text.length === 0) issue = 'empty-reply'
          else if (typeof isConfirmed !== 'function' || !isConfirmed(payload.signal)) issue = 'unconfirmed-final'
        }
        if (issue === null) return downstream

        const previous = Number.isInteger(state.outputRetryCount) ? state.outputRetryCount : 0
        if (previous >= limit) {
          if (issue === 'leaked-draft' || issue === 'unconfirmed-final') {
            if (!state.outputRetryWarned) {
              state.outputRetryWarned = true
              if (logger && typeof logger.warn === 'function') {
                logger.warn(issue === 'leaked-draft'
                  ? `dsh-voiceover: visible reply still contained leaked working notes after ${limit} repair attempts; withholding it and finishing with a safe notice`
                  : `dsh-voiceover: final reply was still not confirmed as body text after ${limit} attempts; withholding it and finishing with a safe notice`)
              }
            }
            const armed = typeof armFallback === 'function' && armFallback(payload.signal) === true
            if (armed) {
              // The next model stream on this signal is replaced with a fixed
              // safe notice by the confirmation projection without calling the
              // provider. The current unsafe attempt stays hidden and the turn
              // completes normally instead of failing red.
              return { kind: 'retry', beforeResend: async () => {} }
            }
            rejecting = new Error(issue === 'leaked-draft'
              ? `dsh-voiceover: visible reply rejected after ${limit} repair attempts; leaked working notes were not committed and the safe fallback was unavailable`
              : `dsh-voiceover: final reply rejected after ${limit} attempts; unconfirmed text was not committed as body text and the safe fallback was unavailable`)
            throw rejecting
          }
          if (!state.outputRetryWarned) {
            state.outputRetryWarned = true
            if (logger && typeof logger.warn === 'function') {
              logger.warn(`dsh-voiceover: pre-commit output repair reached its ${limit}-attempt limit; allowing the turn-stopping guard to handle the empty reply`)
            }
          }
          return downstream
        }

        const attemptNumber = previous + 1
        state.outputRetryCount = attemptNumber
        state.outputRetryWarned = false
        if (issue === 'unconfirmed-final' && typeof rememberCandidate === 'function') {
          rememberCandidate(payload.signal, text)
        }
        return {
          kind: 'retry',
          beforeResend: async () => {
            const notice = contextMessage(noticeFor(issue, attemptNumber, limit), 'voiceover output repair')
            await agent.session.append('user/message', notice, { surfaceOp: 'append' })
          },
        }
      } catch (error) {
        if (error === rejecting) throw error
        if (logger && typeof logger.warn === 'function') logger.warn(`dsh-voiceover: pre-commit output validation failed: ${error?.message ?? String(error)}`)
        return downstream
      }
    },
  }
}
