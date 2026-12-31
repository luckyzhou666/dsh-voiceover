/**
 * Explicit model confirmation for final body text.
 *
 * A reply becomes the committed final answer only when the model writes the
 * visible final text and calls the internal `confirm_final_body` tool in the
 * same reply. This is an explicit model decision instead of a language
 * heuristic about whether prose looks like narration.
 *
 * The confirmation tool is never executed in the accepted path: the
 * `llm/stream` projection removes its tool-call block before DSH sees the
 * stream. A confirmed reply therefore becomes one ordinary assistant text
 * message with no process row. If the model calls other real tools too, the
 * confirmation is ignored and removed; the real tool calls still execute.
 */

/** Internal tool name used only as an explicit final-body confirmation. */
export const CONFIRM_TOOL_NAME = 'confirm_final_body'

const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g
const SUBSTANTIVE = /[\p{L}\p{N}]/u

/**
 * Fixed user-facing notice used when a final candidate cannot be confirmed or
 * safely committed after the retry budget. It never contains withheld model
 * text and lets the turn complete normally instead of failing red.
 */
export const SAFE_FALLBACK_NOTICE = [
  '本轮没有可提交的最终正文：模型未完成正文确认，或回复未通过内容校验。相关文本已暂扣，没有作为最终答案显示；已执行的操作和工具结果不受影响。',
  '请回复“继续”或重新提交任务。若反复出现，可执行 /narrator status 查看状态，或执行 /narrator narration off 临时关闭本插件的旁白与确认。',
].join('\n\n')

/**
 * Whether these options describe a main agent-loop model request rather than
 * an auxiliary request such as title generation or translation.
 * @param {unknown} options - GenerateOptions passed to llm/stream.
 * @returns {boolean} whether the confirmation projection applies.
 */
export function isMainModelRequest(options) {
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
 * Build the raw DSH tool definition. The plugin keeps no runtime dependency
 * on `@deepseek-ai/*`, so this follows the public raw-definition shape instead
 * of importing `defineTool`. The body is a harmless acknowledgement for the
 * defensive case where the call reaches DSH without being projected away.
 * @returns {object} tool definition accepted by `ctx.tools.register()`.
 */
export function createConfirmToolDefinition() {
  return {
    name: CONFIRM_TOOL_NAME,
    description: 'Confirm that the visible assistant text in this SAME reply is the complete final answer body for the user. '
      + 'Call this only when the whole task is finished and the reply calls no real tool. '
      + 'Never call it for progress narration, a plan, an acknowledgement, or when you still intend to use a real tool, '
      + 'and never pair it with any real tool call. '
      + 'The voiceover plugin removes this confirmation call and commits the accompanying visible text as the final answer; '
      + 'if this confirmation call has no accompanying visible text, it confirms the immediately previous complete '
      + 'final-answer candidate that the plugin held back only because it lacked confirmation. '
      + 'Without this explicit confirmation, a tool-less reply is not committed as body text.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          acknowledged: { type: 'boolean' },
        },
        required: ['acknowledged'],
        additionalProperties: false,
      },
      render: (_args, value) => [{
        type: 'text',
        text: value?.acknowledged === true
          ? 'Final body confirmation received.'
          : 'Final body confirmation was not accepted.',
      }],
    },
    async execute() {
      return { acknowledged: true }
    },
  }
}

function ensureBlock(blocks, order, index, type) {
  let block = blocks.get(index)
  if (!block) {
    block = {
      index,
      type,
      text: '',
      id: '',
      name: '',
      arguments: '',
      closed: false,
    }
    blocks.set(index, block)
    order.push(index)
  }
  return block
}

function collectBlocks(chunks) {
  const blocks = new Map()
  const order = []
  let finish
  for (const chunk of chunks) {
    if (!chunk || typeof chunk !== 'object' || !Number.isInteger(chunk.index)) {
      if (chunk?.type === 'finish') finish = chunk
      continue
    }
    switch (chunk.type) {
      case 'block-start':
        ensureBlock(blocks, order, chunk.index, chunk.blockType)
        break
      case 'text-delta': {
        const block = ensureBlock(blocks, order, chunk.index, 'text')
        if (!block.closed && typeof chunk.text === 'string') block.text += chunk.text
        break
      }
      case 'reasoning-delta':
        ensureBlock(blocks, order, chunk.index, 'reasoning')
        break
      case 'tool-call-delta': {
        const block = ensureBlock(blocks, order, chunk.index, 'tool-call')
        if (!block.closed) {
          if (typeof chunk.id === 'string') block.id = chunk.id
          if (typeof chunk.name === 'string' && chunk.name.length > 0) block.name = chunk.name
          if (typeof chunk.argumentsDelta === 'string') block.arguments += chunk.argumentsDelta
        }
        break
      }
      case 'block-end': {
        const type = chunk.block?.type
        if (typeof type !== 'string') break
        const block = ensureBlock(blocks, order, chunk.index, type)
        if (block.closed) break
        block.closed = true
        block.type = type
        if (type === 'text' && typeof chunk.block.text === 'string') block.text = chunk.block.text
        if (type === 'tool-call') {
          if (typeof chunk.block.id === 'string') block.id = chunk.block.id
          if (typeof chunk.block.name === 'string') block.name = chunk.block.name
          if (typeof chunk.block.arguments === 'string') block.arguments = chunk.block.arguments
        }
        break
      }
      default:
        break
    }
  }
  return { blocks, order, finish }
}

function replayAfterConfirmationRemoval(replayState, blocks, order, removed) {
  if (replayState === null || typeof replayState !== 'object') return replayState
  if (!Object.prototype.hasOwnProperty.call(replayState, 'blocks')) return replayState
  if (!Array.isArray(replayState.blocks) || replayState.blocks.length !== order.length) return undefined
  if (replayState.response?.kind !== 'deepseek-messages' || replayState.response?.version !== 1) return undefined
  const kept = []
  for (let position = 0; position < order.length; position += 1) {
    const index = order[position]
    const entry = replayState.blocks[position]
    const block = blocks.get(index)
    if (!entry || typeof entry !== 'object' || entry.type !== block?.type) return undefined
    if (!['text', 'reasoning', 'tool-call'].includes(entry.type)) return undefined
    if (entry.signature !== undefined && (entry.type !== 'reasoning' || typeof entry.signature !== 'string')) return undefined
    if (!removed.has(index)) kept.push({ ...entry })
  }
  return { ...replayState, blocks: kept }
}

function syntheticTextChunks(text, index = 0) {
  return [
    { type: 'block-start', index, blockType: 'text' },
    { type: 'text-delta', index, text },
    { type: 'block-end', index, block: { type: 'text', text } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function nextChunkIndex(chunks) {
  let maximum = -1
  for (const chunk of chunks) {
    if (chunk && typeof chunk === 'object' && Number.isInteger(chunk.index) && chunk.index > maximum) {
      maximum = chunk.index
    }
  }
  return maximum + 1
}

/**
 * Analyze one buffered provider stream for explicit final-body confirmation.
 * Pure and synchronous so the protocol can be tested without DSH.
 *
 * @param {Iterable<object>} inputChunks - provider StreamChunk objects.
 * @param {{previousCandidate?: string}} options - last unconfirmed final candidate held for this request signal.
 * @returns {{
 *   chunks: object[],
 *   confirmed: boolean,
 *   stripped: boolean,
 *   hasConfirmCall: boolean,
 *   hasOtherToolCalls: boolean,
 *   text: string,
 *   reason: string
 * }} projection result.
 */
export function analyzeConfirmationStream(inputChunks, options = {}) {
  const chunks = Array.from(inputChunks ?? [])
  const { blocks, order, finish } = collectBlocks(chunks)
  const textBlocks = order
    .map(index => blocks.get(index))
    .filter(block => block?.type === 'text')
  const text = textBlocks.map(block => block.text).join('\n').replace(ZERO_WIDTH, '')
  const previousCandidate = typeof options.previousCandidate === 'string'
    ? options.previousCandidate.replace(ZERO_WIDTH, '').trim()
    : ''
  const toolCalls = order
    .map(index => blocks.get(index))
    .filter(block => block?.type === 'tool-call')
  const confirmIndexes = new Set(toolCalls.filter(block => block.name === CONFIRM_TOOL_NAME).map(block => block.index))
  const otherToolCalls = toolCalls.filter(block => block.name !== CONFIRM_TOOL_NAME)
  const finishKind = finish?.reason?.kind ?? 'stop'
  const unfinished = finishKind === 'error' || finishKind === 'aborted' || finishKind === 'max-tokens'
  const hasSubstantiveText = SUBSTANTIVE.test(text)
  const canConfirmPrevious = confirmIndexes.size > 0
    && otherToolCalls.length === 0
    && !unfinished
    && !hasSubstantiveText
    && SUBSTANTIVE.test(previousCandidate)
  const confirmed = confirmIndexes.size > 0
    && otherToolCalls.length === 0
    && !unfinished
    && (hasSubstantiveText || canConfirmPrevious)

  let reason = 'no-confirmation'
  if (confirmIndexes.size === 0) reason = toolCalls.length > 0 ? 'real-tool-step' : 'unconfirmed-final'
  else if (otherToolCalls.length > 0) reason = 'confirmation-with-real-tools'
  else if (unfinished) reason = `unfinished-${finishKind}`
  else if (!hasSubstantiveText && !canConfirmPrevious) reason = 'empty-confirmation-body'
  else if (canConfirmPrevious) reason = 'confirmed-previous-candidate'
  else reason = 'confirmed'

  if (confirmIndexes.size === 0) {
    return {
      chunks,
      confirmed: false,
      stripped: false,
      hasConfirmCall: false,
      hasOtherToolCalls: otherToolCalls.length > 0,
      text,
      reason,
    }
  }

  const usePrevious = canConfirmPrevious
  const textIndexes = new Set(textBlocks.map(block => block.index))
  const removedForReplay = usePrevious ? new Set([...confirmIndexes, ...textIndexes]) : confirmIndexes
  const syntheticIndex = nextChunkIndex(chunks)
  const output = []
  let insertedPreviousText = false
  for (const chunk of chunks) {
    if (chunk && typeof chunk === 'object') {
      if (Number.isInteger(chunk.index)) {
        if (confirmIndexes.has(chunk.index)
          && (chunk.type === 'block-start' || chunk.type === 'tool-call-delta' || chunk.type === 'block-end')) {
          continue
        }
        if (usePrevious && textIndexes.has(chunk.index)
          && (chunk.type === 'block-start' || chunk.type === 'text-delta' || chunk.type === 'block-end')) {
          continue
        }
      }
      if (chunk.type === 'finish') {
        if (usePrevious && !insertedPreviousText) {
          output.push(...syntheticTextChunks(previousCandidate, syntheticIndex).slice(0, 3))
          insertedPreviousText = true
        }
        let rewritten = chunk
        if (confirmed && rewritten.reason?.kind === 'tool-calls') {
          rewritten = { ...rewritten, reason: { kind: 'stop' } }
        }
        if (Object.prototype.hasOwnProperty.call(rewritten, 'replayState')) {
          if (usePrevious) {
            const { replayState: _dropped, ...rest } = rewritten
            rewritten = rest
          } else {
            const replayState = replayAfterConfirmationRemoval(rewritten.replayState, blocks, order, removedForReplay)
            if (replayState === undefined) {
              const { replayState: _dropped, ...rest } = rewritten
              rewritten = rest
            } else if (replayState !== rewritten.replayState) {
              rewritten = { ...rewritten, replayState }
            }
          }
        }
        output.push(rewritten)
        continue
      }
    }
    output.push(chunk)
  }
  if (usePrevious && !insertedPreviousText) {
    output.push(...syntheticTextChunks(previousCandidate, syntheticIndex).slice(0, 3))
  }

  return {
    chunks: output,
    confirmed,
    stripped: true,
    hasConfirmCall: true,
    hasOtherToolCalls: otherToolCalls.length > 0,
    text: usePrevious ? previousCandidate : text,
    reason,
  }
}

/**
 * Create the llm/stream projection and per-signal confirmed state.
 * @param {{runtime: object, logger?: object}} options - shared plugin state.
 * @returns {{onModelStream: Function, isConfirmed: Function, rememberCandidate: Function, armFallback: Function, clearCandidate: Function}} middleware and state helpers.
 */
export function createFinalConfirmation({ runtime, logger }) {
  const confirmedSignals = new WeakSet()
  const fallbackSignals = new WeakSet()
  const candidates = new WeakMap()

  function warn(message, error) {
    if (logger && typeof logger.warn === 'function') {
      logger.warn(`dsh-voiceover: ${message}: ${error?.message ?? String(error)}`)
    }
  }

  return {
    /**
     * Read-only check used by the request-finish guard.
     * @param {object} signal - model request AbortSignal.
     * @returns {boolean} whether the current request carried a valid confirmation.
     */
    isConfirmed(signal) {
      return Boolean(signal) && typeof signal === 'object' && confirmedSignals.has(signal)
    },

    /**
     * Remember the most recent complete final candidate held for missing
     * confirmation. A later bare confirm_final_body call can explicitly
     * confirm this exact text without making the model repeat the whole body.
     * @param {object} signal - model request AbortSignal.
     * @param {string} text - held candidate final body.
     * @returns {boolean} whether the candidate was stored.
     */
    rememberCandidate(signal, text) {
      if (!signal || typeof signal !== 'object' || typeof text !== 'string') return false
      const candidate = text.replace(ZERO_WIDTH, '').trim()
      if (candidate.length === 0) return false
      candidates.set(signal, candidate)
      return true
    },

    /**
     * Drop a stored candidate for this request signal.
     * @param {object} signal - model request AbortSignal.
     * @returns {boolean} whether one was present.
     */
    clearCandidate(signal) {
      if (!signal || typeof signal !== 'object') return false
      return candidates.delete(signal)
    },

    /**
     * Arm one synthetic safe notice for the next stream on this request
     * signal. The notice is emitted without calling the provider, gets marked
     * as confirmed so the request-finish guard accepts it, and ends the turn
     * normally instead of throwing a red error.
     * @param {object} signal - model request AbortSignal.
     * @returns {boolean} whether fallback was armed.
     */
    armFallback(signal) {
      if (!signal || typeof signal !== 'object') return false
      fallbackSignals.add(signal)
      candidates.delete(signal)
      return true
    },

    /**
     * Buffer one main-model stream and project away a final-body confirmation
     * call. Tool steps without confirmation pass through byte-for-byte.
     * @param {object} options - llm/stream request options.
     * @param {() => AsyncIterable<object>} next - upstream stream.
     * @returns {AsyncGenerator<object>} projected stream.
     */
    async *onModelStream(options, next) {
      const signal = options?.signal
      if (!runtime.settings.narration || !isMainModelRequest(options)) {
        yield* next()
        return
      }
      const signalObject = signal && typeof signal === 'object'
      if (signalObject && fallbackSignals.has(signal)) {
        fallbackSignals.delete(signal)
        candidates.delete(signal)
        confirmedSignals.delete(signal)
        confirmedSignals.add(signal)
        for (const chunk of syntheticTextChunks(SAFE_FALLBACK_NOTICE, 0)) yield chunk
        return
      }
      if (signalObject) confirmedSignals.delete(signal)
      const previousCandidate = signalObject ? candidates.get(signal) : undefined

      const buffered = []
      for await (const chunk of next()) buffered.push(chunk)

      let result
      try {
        result = analyzeConfirmationStream(buffered, { previousCandidate })
      } catch (error) {
        warn('final confirmation projection failed; passing the original stream through', error)
        for (const chunk of buffered) yield chunk
        return
      }
      if (signalObject) {
        if (result.confirmed) {
          candidates.delete(signal)
          confirmedSignals.add(signal)
        } else if (result.hasOtherToolCalls || SUBSTANTIVE.test(result.text ?? '')) {
          candidates.delete(signal)
        }
      }
      for (const chunk of result.chunks) yield chunk
    },
  }
}
