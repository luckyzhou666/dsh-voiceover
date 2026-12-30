/**
 * Non-blocking strict visible-output display layer.
 *
 * The plugin guides the model toward one explicit display envelope:
 *
 *   narration — one short plain line for a step that calls tools
 *   final     — the complete answer when no tool is called
 *
 * Validation only decides what text is shown. It never decides whether a
 * tool, a model request, or the task may continue:
 *
 * - tool-call steps always keep every reasoning/tool/usage/finish chunk.
 *   A valid narration envelope displays its inner text; anything else
 *   displays a fixed neutral progress note instead. No whole-response retry
 *   happens here, so a tool can never run twice because of prose formatting.
 * - a valid final envelope displays its inner text once. An invalid final
 *   candidate is withheld only for the current attempt and its original
 *   chunks stay in memory so the pre-commit guard can either request a
 *   bounded repair or replay the untouched reply when the task finishes.
 * - an unexpected internal error passes the original stream through intact.
 *
 * Tool calls are never gated, rewritten, retried, or replaced by this module.
 * Native reasoning is never included in the visible text being validated.
 */

const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g
const FORBIDDEN_MARKUP = /<\s*\/?\s*(?:think|thinking|analysis|commentary|scratchpad|reasoning|tool_call|tool-call|function_call)\b[^>\n]{0,80}>|<\|\s*[^|\n]{1,40}\s*\|>|\bassistant\s+to\s*=\s*(?:multi_tool_use|functions|[\w.-]+\.\w+)/i
const ENVELOPE = /^\s*<dsh-voiceover kind="(narration|final)">([\s\S]*)<\/dsh-voiceover>\s*$/u
const NARRATION_FORMATTING = /(?:^|\n)\s{0,3}(?:#{1,6}\s|[-*+]\s+|\d+[.)]\s+|>\s|\|)/
const MAX_NARRATION_CHARS = 300

/** Neutral narration shown when a tool-calling step lacks a valid narration envelope. */
export const NEUTRAL_TOOL_NARRATION = '正在调用工具，继续处理中。'

/** Shared model-facing description used by bounded final-reply repair notices. */
export const OUTPUT_ENVELOPE_GUIDANCE = 'Visible replies use one display envelope, with nothing before or after it. '
  + 'For an action step that calls tools, output <dsh-voiceover kind="narration">one short plain-text progress sentence</dsh-voiceover> '
  + '(single line, at most 300 characters, no Markdown or code fences), and emit the tool calls normally. '
  + 'For a completed task with no tool call, output <dsh-voiceover kind="final">the complete polished final answer</dsh-voiceover>; '
  + 'a final envelope may contain Markdown or code blocks. Never emit more than one envelope. '
  + 'Put private reasoning, working notes, self-corrections, or drafting instructions only in the native reasoning channel, '
  + 'never inside either envelope. This envelope controls presentation only: tool calls always execute normally, and formatting '
  + 'mistakes never cancel, block, retry, or replace a tool call. If a repair notice says your previous final reply could not be '
  + 'displayed as written, reply again with the correct final envelope and do not quote or continue the discarded draft. '
  + 'After the bounded final-reply repairs are exhausted, the original reply is handed to DSH unchanged with a format warning, '
  + 'so the task still finishes normally.'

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
    // An uncertain extra check inside an envelope can only affect display.
    return true
  }
}

function invalid(reason) {
  return { ok: false, kind: null, reason, text: '' }
}

function isVisibleTextChunk(chunk) {
  return chunk.type === 'block-start' && chunk.blockType === 'text'
    || chunk.type === 'text-delta'
    || chunk.type === 'block-end' && chunk.block?.type === 'text'
}

function withoutVisibleText(inputChunks, dropReplay) {
  const output = []
  for (const chunk of inputChunks ?? []) {
    if (!chunk || typeof chunk !== 'object') {
      output.push(chunk)
      continue
    }
    if (isVisibleTextChunk(chunk)) continue
    if (dropReplay && chunk.type === 'finish' && chunk.replayState !== undefined) {
      const { replayState: _dropped, ...rest } = chunk
      output.push(rest)
      continue
    }
    output.push(chunk)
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
 * Replace a tool-calling step's whole visible text with one plain narration
 * block while keeping reasoning, tools, usage and terminal metadata intact.
 * DeepSeek v1 replay metadata is realigned; unknown or unmappable metadata is
 * dropped rather than left describing a different block layout.
 */
function rewriteToolDisplay(buffered, narration) {
  const originalOrder = []
  for (const chunk of buffered) {
    if (!chunk || typeof chunk !== 'object') continue
    if (chunk.type === 'block-start' && !originalOrder.includes(chunk.index)) originalOrder.push(chunk.index)
    if (chunk.type === 'block-end' && chunk.block?.type && typeof chunk.index === 'number' && !originalOrder.includes(chunk.index)) originalOrder.push(chunk.index)
  }
  let nextIndex = 0
  for (const chunk of buffered) {
    if (chunk && typeof chunk === 'object' && typeof chunk.index === 'number' && Number.isInteger(chunk.index) && chunk.index >= 0) {
      if (chunk.index + 1 > nextIndex) nextIndex = chunk.index + 1
    }
  }
  const synthetic = narration ? [
    { type: 'block-start', index: nextIndex, blockType: 'text' },
    { type: 'text-delta', index: nextIndex, text: narration },
    { type: 'block-end', index: nextIndex, block: { type: 'text', text: narration } },
  ] : []

  const originalTypes = new Map()
  for (const chunk of buffered) {
    if (!chunk || typeof chunk !== 'object') continue
    if (chunk.type === 'block-start' && !originalTypes.has(chunk.index)) originalTypes.set(chunk.index, chunk.blockType)
    if (chunk.type === 'block-end' && chunk.block?.type && !originalTypes.has(chunk.index)) originalTypes.set(chunk.index, chunk.block.type)
  }

  function remapReplay(replayState) {
    if (!replayState || typeof replayState !== 'object') return undefined
    const response = replayState.response
    const blocks = replayState.blocks
    if (!response || response.kind !== 'deepseek-messages' || response.version !== 1) return undefined
    if (!Array.isArray(blocks) || blocks.length !== originalOrder.length || blocks.length === 0) return undefined
    const mapped = []
    for (let position = 0; position < originalOrder.length; position += 1) {
      const entry = blocks[position]
      const type = originalTypes.get(originalOrder[position])
      if (!entry || typeof entry !== 'object' || entry.type !== type) return undefined
      if (!['text', 'reasoning', 'tool-call'].includes(type)) return undefined
      if (entry.signature !== undefined && (type !== 'reasoning' || typeof entry.signature !== 'string')) return undefined
      mapped.push({ ...entry })
    }
    const result = []
    let inserted = false
    for (const entry of mapped) {
      if (entry.type === 'text') continue
      if (entry.type === 'tool-call' && narration && !inserted) {
        result.push({ type: 'text' })
        inserted = true
      }
      result.push(entry)
    }
    if (narration && !inserted) return undefined
    return { ...replayState, blocks: result }
  }

  const output = []
  let emitted = false
  for (const chunk of buffered) {
    if (!chunk || typeof chunk !== 'object') { output.push(chunk); continue }
    if (isVisibleTextChunk(chunk)) continue
    const isTool = chunk.type === 'tool-call-delta'
      || chunk.type === 'block-start' && chunk.blockType === 'tool-call'
      || chunk.type === 'block-end' && chunk.block?.type === 'tool-call'
    if (isTool && !emitted && synthetic.length > 0) {
      output.push(...synthetic)
      emitted = true
    }
    if (chunk.type === 'finish' && chunk.replayState !== undefined) {
      const remapped = remapReplay(chunk.replayState)
      if (remapped === undefined) {
        const { replayState: _dropped, ...rest } = chunk
        output.push(rest)
      } else {
        output.push({ ...chunk, replayState: remapped })
      }
      continue
    }
    output.push(chunk)
  }
  return output
}

/**
 * Put one validated final body at the first visible text position. When the
 * original reply had several text blocks, removing the extras changes the
 * block layout, so provider replay metadata is omitted for this attempt.
 */
function rewriteFinalDisplay(buffered, text, originalTextBlocks) {
  const output = []
  let emitted = false
  const dropReplay = originalTextBlocks > 1
  for (const chunk of buffered) {
    if (!chunk || typeof chunk !== 'object') { output.push(chunk); continue }
    if (isVisibleTextChunk(chunk)) {
      if (emitted) continue
      if (chunk.type !== 'block-start') output.push({ type: 'block-start', index: chunk.index, blockType: 'text' })
      else output.push(chunk)
      output.push({ type: 'text-delta', index: chunk.index, text })
      output.push({ type: 'block-end', index: chunk.index, block: { type: 'text', text } })
      emitted = true
      continue
    }
    if (dropReplay && chunk.type === 'finish' && chunk.replayState !== undefined) {
      const { replayState: _dropped, ...rest } = chunk
      output.push(rest)
      continue
    }
    output.push(chunk)
  }
  return output
}

/**
 * Project buffered provider chunks into the text that should be displayed.
 *
 * Tool-calling steps are retry-free: valid narration is shown as its body and
 * every invalid/missing narration becomes a neutral progress note. All
 * non-text chunks survive. Final candidates are either shown as their clean
 * final body or withheld from this attempt so the request-finish guard can
 * request a bounded repair or replay the original chunks unchanged.
 *
 * @param {Iterable<object>} inputChunks - buffered provider StreamChunks.
 * @param {{isLeaked?: (value: string) => boolean, neutralToolText?: string}} options - extra inspection and neutral note.
 * @returns {{chunks: object[], ok: boolean, kind: 'narration'|'final'|null, reason: string, text: string, hasToolCalls: boolean, originalChars: number, display: 'narration'|'neutral-tool'|'final'|'withheld-final'}} projection.
 */
export function sanitizeBufferedChunks(inputChunks, { isLeaked, neutralToolText = NEUTRAL_TOOL_NARRATION } = {}) {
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
  const originalChars = rawText.length

  if (hasToolCalls) {
    const valid = decision.ok && decision.kind === 'narration'
    const shown = valid ? decision.text : neutralToolText
    return {
      chunks: rewriteToolDisplay(chunks, shown),
      ok: valid,
      kind: valid ? 'narration' : null,
      reason: valid ? 'ok' : decision.reason,
      text: valid ? decision.text : '',
      hasToolCalls: true,
      originalChars,
      display: valid ? 'narration' : 'neutral-tool',
    }
  }

  if (decision.ok && decision.kind === 'final') {
    return {
      chunks: rewriteFinalDisplay(chunks, decision.text, texts.size),
      ok: true,
      kind: 'final',
      reason: 'ok',
      text: decision.text,
      hasToolCalls: false,
      originalChars,
      display: 'final',
    }
  }

  return {
    chunks: withoutVisibleText(chunks, texts.size > 0),
    ok: false,
    kind: null,
    reason: decision.reason,
    text: '',
    hasToolCalls: false,
    originalChars,
    display: 'withheld-final',
  }
}

/**
 * Whether these options describe a main agent-loop model request, rather than
 * an internal auxiliary request (title generation, review, translation, …).
 * @param {unknown} options - GenerateOptions passed to llm/stream.
 * @returns {boolean} whether the display protocol applies.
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
 * Create the display middleware and its per-signal handoff to the guard.
 *
 * Only invalid final candidates are held: their original in-memory chunks can
 * be replayed once after the repair budget is exhausted, without calling the
 * model again. Tool steps never enter this handoff and therefore can never be
 * retried by the display layer. No raw text is logged or persisted here.
 *
 * @param {{runtime: object, logger?: object, isLeaked?: (value: string) => boolean, neutralToolText?: string}} options - runtime, diagnostics, optional heuristic and neutral narration.
 * @returns {{onModelStream: Function, takeViolation: Function, releaseRaw: Function, isFailOpen: Function}} middleware and guard handoff.
 */
export function createOutputProtocol({ runtime, logger, isLeaked, neutralToolText = NEUTRAL_TOOL_NARRATION }) {
  const pendingFinals = new WeakMap()
  const replayBuffers = new WeakMap()
  const failOpenSignals = new WeakSet()

  function warn(message, error) {
    if (logger && typeof logger.warn === 'function') {
      logger.warn(`dsh-voiceover: ${message}${error === undefined ? '' : `: ${error?.message ?? String(error)}`}`)
    }
  }

  return {
    /** Inspect the reason recorded for an invalid final without consuming its replay copy. */
    takeViolation(signal) {
      if (!signal || typeof signal !== 'object') return undefined
      const pending = pendingFinals.get(signal)
      return pending ? { reason: pending.reason } : undefined
    },

    /** Mark the raw final as the fail-open reply that DSH should receive unchanged. */
    releaseRaw(signal) {
      if (!signal || typeof signal !== 'object') return false
      const pending = pendingFinals.get(signal)
      if (!pending) return false
      pendingFinals.delete(signal)
      replayBuffers.set(signal, pending.raw)
      failOpenSignals.add(signal)
      return true
    },

    /**
     * Whether a request-finish belongs to the unchanged fail-open replay.
     * This is a read-only check: DSH may inspect the same completion more than
     * once. The marker is cleared when a fresh main request starts or when its
     * signal is garbage-collected with the WeakSet entry.
     */
    isFailOpen(signal) {
      return !!signal && typeof signal === 'object' && failOpenSignals.has(signal)
    },

    /**
     * Buffer one enabled main-model stream and project only its visible text.
     * Tool steps are never recorded as violations; invalid final candidates
     * retain their original chunks in memory for bounded repair or fail-open.
     */
    async *onModelStream(options, next) {
      const signal = options?.signal
      if (!runtime.settings.narration || !isVoiceoverModelRequest(options)) {
        yield* next()
        return
      }

      if (replayBuffers.has(signal)) {
        const original = replayBuffers.get(signal)
        replayBuffers.delete(signal)
        for (const chunk of original) yield chunk
        return
      }
      pendingFinals.delete(signal)
      failOpenSignals.delete(signal)

      const buffered = []
      for await (const chunk of next()) buffered.push(chunk)

      let result
      try {
        result = sanitizeBufferedChunks(buffered, { isLeaked, neutralToolText })
      } catch (error) {
        warn('visible output projection failed; passing the original stream through', error)
        for (const chunk of buffered) yield chunk
        return
      }

      if (result.display === 'withheld-final') {
        pendingFinals.set(signal, { reason: result.reason, raw: buffered })
      }
      for (const chunk of result.chunks) yield chunk
    },
  }
}
