/**
 * Structural visible-output channel.
 *
 * Model providers emit unstructured text deltas. Before those deltas reach
 * DSH's live assistant message, this module buffers the complete response and
 * requires every visible assistant reply to be enclosed in exactly one
 * explicit envelope:
 *
 *   narration — one short line, only on a step that calls tools
 *   final     — the complete answer, only on a step without tool calls
 *
 * Only the validated body is emitted to DSH, at the position of the original
 * first visible text block. Raw text is withheld before it can reach the live
 * UI or session history. Private reasoning stays in its native hidden channel
 * and is passed through untouched.
 *
 * The envelope check is structural, not a classifier. The existing lexical
 * leak heuristic is an additional check inside an envelope, never the primary
 * boundary. Disabling narration bypasses this protocol completely.
 */

const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g
const FORBIDDEN_MARKUP = /<\s*\/?\s*(?:think|thinking|analysis|commentary|scratchpad|reasoning|tool_call|tool-call|function_call)\b[^>\n]{0,80}>|<\|\s*[^|\n]{1,40}\s*\|>|\bassistant\s+to\s*=\s*(?:multi_tool_use|functions|[\w.-]+\.\w+)/i
const ENVELOPE = /^\s*<dsh-voiceover kind="(narration|final)">([\s\S]*)<\/dsh-voiceover>\s*$/u
const NARRATION_FORMATTING = /(?:^|\n)\s{0,3}(?:#{1,6}\s|[-*+]\s+|\d+[.)]\s+|>\s|\|)/
const MAX_NARRATION_CHARS = 300

/**
 * Deterministic, user-facing final reply used only after the bounded envelope
 * retries are exhausted. It contains no model text, so it cannot leak the
 * withheld draft; it tells the user that the turn ended without a verified
 * answer and can be retried or continued.
 */
export const SAFE_OUTPUT_FALLBACK = '本轮没有生成可安全展示的最终答复。原始草稿已隐藏，以免内部推演混入正文；请重试或继续本任务。\n\n'
  + 'This turn did not produce a verified final answer. The raw draft was withheld; please retry or continue the task.'

/**
 * Build the standard text-only terminal stream for the safe fallback.
 * These are DSH StreamChunk shapes; no provider or model call is involved.
 * @param {string} text - deterministic user-facing fallback.
 * @returns {object[]} block-start, text-delta, block-end and finish chunks.
 */
export function createSafeFallbackChunks(text = SAFE_OUTPUT_FALLBACK) {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

/**
 * Shared model-facing description used by repair and continuation notices.
 * Kept as one constant so notices cannot drift from the middleware contract.
 */
export const OUTPUT_ENVELOPE_GUIDANCE = 'Every visible assistant reply must be exactly one outer envelope, with nothing before or after it. '
  + 'For an action step that calls tools, output <dsh-voiceover kind="narration">one short plain-text progress sentence</dsh-voiceover> '
  + '(single line, at most 300 characters, no Markdown or code fences), then call the tools. '
  + 'For a completed task with no tool call, output <dsh-voiceover kind="final">the complete polished final answer</dsh-voiceover>; '
  + 'only a final envelope may contain Markdown or code blocks. Never emit more than one envelope. '
  + 'Put private reasoning, plans, working notes, self-corrections, or drafting instructions only in the native reasoning channel, '
  + 'never inside either envelope. If a notice says your previous reply was withheld or discarded, rewrite it from scratch '
  + 'as the correct envelope; do not quote or continue the discarded text.'

function stripCode(value) {
  let prose = value.replace(/\r\n?/g, '\n')
  prose = prose.replace(/(^|\n)[ \t]{0,3}(```+|~~~+)[^\n]*\n[\s\S]*?(?:\n[ \t]{0,3}\2[ \t]*(?=\n|$)|$)/g, '$1 ')
  prose = prose.replace(/`[^`\n]{1,240}`/g, ' ')
  return prose
}

function isSuspicious(value, isLeaked) {
  if (FORBIDDEN_MARKUP.test(stripCode(value))) return true
  if (typeof isLeaked !== 'function') return false
  try {
    return Boolean(isLeaked(value))
  } catch {
    // An uncertain second-line check must not turn a suspected leak into a
    // visible one. Treat it as suspicious and let the bounded retry handle it.
    return true
  }
}

function invalid(reason) {
  return { ok: false, kind: null, reason, text: '' }
}

function withoutVisibleText(inputChunks) {
  const output = []
  for (const chunk of inputChunks ?? []) {
    if (!chunk || typeof chunk !== 'object') {
      output.push(chunk)
      continue
    }
    const isVisibleText = (chunk.type === 'block-start' && chunk.blockType === 'text')
      || chunk.type === 'text-delta'
      || (chunk.type === 'block-end' && chunk.block?.type === 'text')
    if (!isVisibleText) output.push(chunk)
  }
  return output
}

/**
 * Validate one complete visible reply against the envelope contract.
 * Pure, synchronous, and independent of DSH runtime types.
 *
 * @param {unknown} rawText - full concatenated visible text from the provider.
 * @param {{hasToolCalls?: boolean, isLeaked?: (value: string) => boolean}} options - response shape and optional second-line leak check.
 * @returns {{ok: boolean, kind: 'narration'|'final'|null, reason: string, text: string}} decision.
 */
export function sanitizeModelOutput(rawText, { hasToolCalls = false, isLeaked } = {}) {
  if (typeof rawText !== 'string') return invalid('empty-output')
  const normalized = rawText.replace(ZERO_WIDTH, '').replace(/\r\n?/g, '\n')
  if (normalized.trim().length === 0) return invalid('empty-output')

  const match = ENVELOPE.exec(normalized)
  if (!match) {
    return invalid(normalized.includes('<dsh-voiceover') ? 'malformed-envelope' : 'missing-envelope')
  }

  const kind = match[1]
  const rawBody = match[2]
  if (rawBody.includes('<dsh-voiceover') || rawBody.includes('</dsh-voiceover>')) {
    return invalid('nested-envelope')
  }
  const body = rawBody.trim()
  if (body.length === 0) return invalid('empty-envelope')
  if (!/[\p{L}\p{N}]/u.test(body)) return invalid('empty-envelope')
  if (isSuspicious(body, isLeaked)) return invalid('leaked-content')

  if (kind === 'narration') {
    if (!hasToolCalls) return invalid('narration-without-action')
    if (body.includes('\n')) return invalid('narration-multiline')
    if (Array.from(body).length > MAX_NARRATION_CHARS) return invalid('narration-too-long')
    if (body.includes('```') || body.includes('~~~') || NARRATION_FORMATTING.test(body)) {
      return invalid('narration-formatted')
    }
    return { ok: true, kind: 'narration', reason: 'ok', text: body }
  }

  if (hasToolCalls) return invalid('final-with-action')
  return { ok: true, kind: 'final', reason: 'ok', text: body }
}

/**
 * Rebuild a provider chunk list with exactly one sanitized visible text block.
 *
 * reasoning, tool-call, usage and finish chunks pass through unchanged. Every
 * original text block, including all raw deltas and authoritative end blocks,
 * is replaced. When the envelope is invalid, the visible text is omitted
 * completely rather than passed through or partially leaked.
 *
 * @param {Iterable<object>} inputChunks - buffered provider stream chunks.
 * @param {{isLeaked?: (value: string) => boolean}} options - second-line leak check.
 * @returns {{chunks: object[], ok: boolean, kind: 'narration'|'final'|null, reason: string, text: string, hasToolCalls: boolean, originalChars: number}} sanitized stream result.
 */
export function sanitizeBufferedChunks(inputChunks, { isLeaked } = {}) {
  const chunks = Array.from(inputChunks ?? [])
  let hasToolCalls = false
  const texts = new Map()

  for (const chunk of chunks) {
    if (!chunk || typeof chunk !== 'object') continue
    if (chunk.type === 'block-start' && chunk.blockType === 'text') {
      if (!texts.has(chunk.index)) texts.set(chunk.index, '')
    } else if (chunk.type === 'block-start' && chunk.blockType === 'tool-call') {
      hasToolCalls = true
    } else if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
      texts.set(chunk.index, (texts.get(chunk.index) ?? '') + chunk.text)
    } else if (chunk.type === 'tool-call-delta') {
      hasToolCalls = true
    } else if (chunk.type === 'block-end') {
      const blockType = chunk.block?.type
      if (blockType === 'text' && typeof chunk.block.text === 'string') {
        texts.set(chunk.index, chunk.block.text)
      } else if (blockType === 'tool-call') {
        hasToolCalls = true
      }
    }
  }

  const rawText = Array.from(texts.entries())
    .sort((left, right) => left[0] - right[0])
    .map(entry => entry[1])
    .join('\n')
  const decision = sanitizeModelOutput(rawText, { hasToolCalls, isLeaked })
  const output = []
  let emitted = false

  for (const chunk of chunks) {
    if (!chunk || typeof chunk !== 'object') {
      output.push(chunk)
      continue
    }
    const isVisibleText = (chunk.type === 'block-start' && chunk.blockType === 'text')
      || chunk.type === 'text-delta'
      || (chunk.type === 'block-end' && chunk.block?.type === 'text')
    if (!isVisibleText) {
      output.push(chunk)
      continue
    }
    if (emitted || !decision.ok || decision.text.length === 0) continue
    // Emit the entire validated text at the first visible-block position. A
    // synthetic start also handles streams that omitted the upstream start.
    if (chunk.type !== 'block-start') {
      output.push({ type: 'block-start', index: chunk.index, blockType: 'text' })
    } else {
      output.push(chunk)
    }
    output.push({ type: 'text-delta', index: chunk.index, text: decision.text })
    output.push({ type: 'block-end', index: chunk.index, block: { type: 'text', text: decision.text } })
    emitted = true
  }

  return {
    chunks: output,
    ...decision,
    hasToolCalls,
    originalChars: rawText.length,
  }
}

/**
 * Whether these options describe a main agent-loop model request, rather than
 * an internal auxiliary request (title generation, review, translation, …).
 *
 * Agent-loop requests are the ones that may produce user-visible assistant
 * text. They are built with no `purpose`, plus `sessionId`, `signal` and an own
 * `toolHistory` property. Plugins cannot import DSH's private request marker,
 * so this is the stable public shape of GenerateOptions.
 *
 * @param {unknown} options - GenerateOptions passed to llm/stream.
 * @returns {boolean} whether the visible-output protocol applies.
 */
export function isVoiceoverModelRequest(options) {
  return Boolean(options)
    && typeof options === 'object'
    && options.purpose === undefined
    && typeof options.sessionId === 'string'
    && options.sessionId.length > 0
    && options.signal !== null
    && typeof options.signal === 'object'
    && Object.prototype.hasOwnProperty.call(options, 'toolHistory')
}

/**
 * Create the llm/stream middleware and its per-signal violation handoff.
 *
 * The WeakMap contains only a reason code, never the withheld text. It is
 * keyed by the request's AbortSignal, which is also present on the matching
 * agent/request-finish payload. Every new stream clears any stale entry.
 *
 * @param {{runtime: object, logger?: object, isLeaked?: (value: string) => boolean, fallbackText?: string}} options - shared state, optional leak heuristic and fallback wording.
 * @returns {{onModelStream: Function, takeViolation: Function, armFallback: Function}} middleware, violation consumer and fallback arming.
 */
export function createOutputProtocol({ runtime, logger, isLeaked, fallbackText = SAFE_OUTPUT_FALLBACK }) {
  const violations = new WeakMap()
  const armedFallbacks = new WeakSet()

  return {
    /**
     * Read and clear the violation recorded for one finished attempt.
     * @param {unknown} signal - request AbortSignal.
     * @returns {{reason: string}|undefined} reason only, without raw content.
     */
    takeViolation(signal) {
      if (!signal || typeof signal !== 'object') return undefined
      const violation = violations.get(signal)
      violations.delete(signal)
      return violation
    },

    /**
     * Arm one deterministic final reply for the next main request on this
     * signal. The next model stream is replaced entirely and never calls the
     * provider. The WeakSet holds no raw draft or user data.
     * @param {unknown} signal - request AbortSignal.
     * @returns {boolean} whether the fallback was armed.
     */
    armFallback(signal) {
      if (!signal || typeof signal !== 'object') return false
      armedFallbacks.add(signal)
      return true
    },

    /**
     * Buffer a streaming model call, enforce the visible-output envelope,
     * and yield only the sanitized stream to DSH.
     * @param {object} options - GenerateOptions.
     * @param {() => AsyncIterable<object>} next - upstream LLM stream.
     * @returns {AsyncGenerator<object>} sanitized stream chunks.
     */
    async *onModelStream(options, next) {
      const signal = options?.signal
      if (!runtime.settings.narration || !isVoiceoverModelRequest(options)) {
        yield* next()
        return
      }
      // Only a new main-agent stream clears a stale result. Auxiliary model
      // calls share the agent signal and must never erase its protocol error.
      if (signal && typeof signal === 'object') {
        if (armedFallbacks.delete(signal)) {
          violations.delete(signal)
          for (const chunk of createSafeFallbackChunks(fallbackText)) yield chunk
          return
        }
        violations.delete(signal)
      }

      const buffered = []
      for await (const chunk of next()) buffered.push(chunk)

      let result
      try {
        result = sanitizeBufferedChunks(buffered, { isLeaked })
      } catch (error) {
        if (logger && typeof logger.warn === 'function') {
          logger.warn(`dsh-voiceover: output protocol failed; withholding visible text: ${error?.message ?? String(error)}`)
        }
        // Fail closed for visible text: rebuild with an empty replacement while
        // preserving reasoning, tool-call, usage and finish frames.
        result = {
          chunks: withoutVisibleText(buffered),
          ok: false,
          kind: null,
          reason: 'internal-protocol-error',
          text: '',
          hasToolCalls: false,
          originalChars: 0,
        }
      }
      if (!result.ok && signal && typeof signal === 'object') {
        violations.set(signal, { reason: result.reason })
      }
      for (const chunk of result.chunks) yield chunk
    },
  }
}
