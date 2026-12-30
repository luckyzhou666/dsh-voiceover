/**
 * Auxiliary-model narration for action steps.
 *
 * In the default `auxiliary` mode the main model does not write visible
 * progress commentary. Its stream is buffered; a final reply with no tool
 * calls passes through untouched. For a step that calls tools, visible text
 * authored by the main model is removed and one short narration is generated
 * by the auxiliary model bound through DSH's auxiliary-model registry. The
 * narration is emitted as an ordinary text block immediately before the first
 * tool-call block, so DSH's process grouping and the existing compact styling
 * work without client changes.
 *
 * The auxiliary call is best-effort. Missing service/slot, a disabled model,
 * timeout, provider failure, or unusable output omit only the narration: the
 * main model's reasoning, tool calls, usage and terminal finish are forwarded.
 * Tool execution, completion and the final answer never wait for or depend on
 * narration formatting. Unknown non-DeepSeek replay metadata is dropped when
 * the visible-text layout changes; DeepSeek reasoning signatures are remapped
 * to the rewritten block order.
 */

import { randomUUID } from 'node:crypto'
import { deepFreeze } from './messages.js'
import { isVoiceoverModelRequest } from './output-protocol.js'

const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g
const FORBIDDEN_TEXT = /<\s*\/?\s*(?:think|thinking|analysis|commentary|scratchpad|reasoning|tool_call|function_call)\b[^>\n]{0,80}>|<\|\s*[^|\n]{1,40}\s*\|>|\bassistant\s+to\s*=\s*(?:multi_tool_use|functions|[\w.-]+\.\w+)/i
const PURPOSE = 'voiceover-narration'
const SLOT_ID = 'voiceover'
const MAX_NARRATION_CHARS = 120
const MAX_REQUEST_CHARS = 1600
const MAX_TOOL_NAMES = 6

/** Default deadline for one auxiliary narration call. */
export const AUXILIARY_NARRATION_TIMEOUT_MS = 8000
/** Output-token budget for one narration call. */
export const AUXILIARY_NARRATION_MAX_TOKENS = 128

/** Descriptor for the independently configurable DSH auxiliary-model row. */
export const AUXILIARY_SLOT_DESCRIPTOR = Object.freeze({
  id: SLOT_ID,
  defaultModel: 'auxiliary',
  defaultEffort: 'lowest',
  label: Object.freeze({
    en: 'Voiceover narration',
    zh: '旁白生成',
    ja: 'ボイスオーバーのナレーション',
    de: 'Voiceover-Narration',
    es: 'Narración de voz en off',
    fr: 'Narration voice-over',
    pt: 'Narração de voice-over',
    ru: 'Озвучивание хода работы',
  }),
})

/**
 * Turn an auxiliary model reply into one compact, plain narration sentence.
 * Purely presentational: invalid output yields an empty string and is omitted.
 * @param {unknown} raw - auxiliary model text.
 * @returns {string} one plain line, at most 120 code points, or empty.
 */
export function formatAuxiliaryNarration(raw) {
  if (typeof raw !== 'string') return ''
  let text = raw.replace(ZERO_WIDTH, '').replace(/\r\n?/g, '\n').trim()
  if (text.length === 0 || FORBIDDEN_TEXT.test(text)) return ''
  text = text.replace(/^```[^\n]*\n?([\s\S]*?)\n?```$/u, '$1').trim()
  text = text.replace(/<\/?dsh-voiceover\b[^>]*>/gi, ' ').trim()
  text = text.replace(/^(?:#{1,6}\s+|[-*+•]\s+)/u, '')
  text = text.replace(/^(?:旁白|narration|voiceover)\s*[:：]\s*/i, '')
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/`([^`\n]+)`/g, '$1')
  text = text.replace(/\s*\n+\s*/g, ' ').replace(/[ \t]{2,}/g, ' ').trim()
  text = text.replace(/^["'“”‘’「」『』]+|["'“”‘’「」『』]+$/g, '').trim()
  if (!/[\p{L}\p{N}]/u.test(text)) return ''
  const chars = Array.from(text)
  if (chars.length > MAX_NARRATION_CHARS) return chars.slice(0, MAX_NARRATION_CHARS - 1).join('').trimEnd() + '…'
  return text
}

/**
 * Read visible text blocks from one request message. Reasoning and tool
 * payloads are deliberately excluded from auxiliary narration input.
 * @param {unknown} message - DSH RequestMessage-like object.
 * @returns {string} joined visible text.
 */
function visibleMessageText(message) {
  if (!message || typeof message !== 'object') return ''
  if (typeof message.content === 'string') return message.content
  if (!Array.isArray(message.content)) return ''
  return message.content
    .filter(block => block && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
    .trim()
}

/**
 * Select the latest actual user request, not narrator notices, tool results,
 * system prompts or the assistant's hidden reasoning.
 * @param {unknown} messages - request message list.
 * @returns {string} bounded user-facing context for the narrator model.
 */
export function latestUserRequestText(messages) {
  if (!Array.isArray(messages)) return ''
  let selected = ''
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!message || message.role !== 'user') continue
    // Tool results and narrator notices are also stored as user-role messages.
    // They are never user requests and must not be sent to another provider as one.
    const sourceKind = message.source?.kind
    if (sourceKind !== 'user' && message.source !== undefined) continue
    selected = visibleMessageText(message)
    if (selected) break
  }
  const chars = Array.from(selected.replace(ZERO_WIDTH, '').trim())
  return chars.length > MAX_REQUEST_CHARS ? chars.slice(0, MAX_REQUEST_CHARS).join('') : chars.join('')
}

/**
 * Identify tool-call blocks and build a deduplicated, bounded name list.
 * @param {Iterable<object>} chunks - main model StreamChunks.
 * @returns {{hasToolCalls: boolean, names: string[]}} tool shape and names.
 */
export function inspectToolCalls(chunks) {
  let hasToolCalls = false
  const names = []
  const remember = value => {
    if (typeof value !== 'string') return
    const name = value.trim()
    if (!/^[\w.:-]{1,80}$/u.test(name) || names.includes(name) || names.length >= MAX_TOOL_NAMES) return
    names.push(name)
  }
  for (const chunk of chunks) {
    if (!chunk || typeof chunk !== 'object') continue
    if ((chunk.type === 'block-start' && chunk.blockType === 'tool-call') || chunk.type === 'tool-call-delta') {
      hasToolCalls = true
    }
    if (chunk.type === 'tool-call-delta') remember(chunk.name)
    if (chunk.type === 'block-end' && chunk.block?.type === 'tool-call') {
      hasToolCalls = true
      remember(chunk.block.name)
    }
  }
  return { hasToolCalls, names }
}

/**
 * Build the small, isolated one-shot request given to the auxiliary model.
 * Only the latest user wording and tool names are supplied; hidden reasoning
 * and tool arguments are not sent.
 * @param {object} options - main model GenerateOptions.
 * @param {object[]} chunks - buffered main model chunks.
 * @returns {{system: string, user: string, toolNames: string[]}} narration prompt.
 */
export function buildAuxiliaryNarrationPrompt(options, chunks) {
  const shape = inspectToolCalls(chunks)
  const request = latestUserRequestText(options?.messages) || '(not available)'
  const toolLines = shape.names.length > 0 ? shape.names.map(name => `- ${name}`).join('\n') : '- (tool name unavailable)'
  const system = 'You write one brief in-progress narration line for an AI assistant in DeepSeek Harness. '
    + 'The assistant is about to call tools. Write exactly one natural, concrete, user-facing sentence in the language '
    + 'of the latest user request, saying what the assistant is about to do and why, based only on that request and the '
    + 'tool names. Speak as the assistant addressing the user. Keep Chinese lines within 120 characters and other '
    + 'languages within 24 words. Output plain text only: no Markdown, labels, quotes, XML tags or line breaks. '
    + 'Do not answer the task or reveal reasoning, plans, self-corrections, tool arguments, credentials, or narration '
    + 'mechanics. If the context is insufficient for a specific sentence, write a short generic progress line in the '
    + 'same language. Output only the narration line.'
  const user = `Latest user request:\n${request}\n\nTools the assistant is about to call:\n${toolLines}`
  return { system, user, toolNames: shape.names }
}

/**
 * Extract visible text from an auxiliary model stream. Only text blocks are
 * read; block-end values are authoritative over accumulated deltas.
 * @param {Iterable<object>} chunks - auxiliary StreamChunks.
 * @returns {{text: string, finish: object|undefined}} visible text and terminal reason.
 */
function auxiliaryText(chunks) {
  const texts = new Map()
  let finish
  for (const chunk of chunks) {
    if (!chunk || typeof chunk !== 'object') continue
    if (chunk.type === 'block-start' && chunk.blockType === 'text' && !texts.has(chunk.index)) texts.set(chunk.index, '')
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string') texts.set(chunk.index, (texts.get(chunk.index) ?? '') + chunk.text)
    if (chunk.type === 'block-end' && chunk.block?.type === 'text' && typeof chunk.block.text === 'string') texts.set(chunk.index, chunk.block.text)
    if (chunk.type === 'finish') finish = chunk.reason
  }
  return {
    text: Array.from(texts.entries()).sort((left, right) => left[0] - right[0]).map(entry => entry[1]).join('\n').trim(),
    finish,
  }
}

/**
 * Locate an injected message shape usable by DSH's one-shot calls without
 * importing private `@deepseek-ai/*` runtime helpers.
 * @param {object} text - model-facing prompt.
 * @param {Function} deepFreeze - local immutable helper.
 * @param {Function} randomUUID - local UUID helper.
 * @returns {Readonly<object>} frozen user message.
 */
function auxiliaryMessage(text) {
  return deepFreeze({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'voiceover-narration', form: 'notice', summary: 'Auxiliary narration request' },
  })
}

/**
 * Remove an original DeepSeek replay envelope's text entries and insert one
 * synthetic text entry immediately before the first tool-call entry. Returns
 * undefined when the envelope cannot be mapped safely; callers then omit
 * metadata rather than leave it misaligned with the rewritten block list.
 * @param {unknown} replayState - provider finish.replayState.
 * @param {number[]} originalOrder - original block indexes in first-seen order.
 * @param {object[]} buffered - original chunks.
 * @param {boolean} hasNarration - whether a replacement text block is emitted.
 * @returns {object|undefined} aligned metadata for the rewritten stream.
 */
function remapDeepSeekReplay(replayState, originalOrder, buffered, hasNarration) {
  if (!replayState || typeof replayState !== 'object') return undefined
  const response = replayState.response
  const blocks = replayState.blocks
  if (!response || response.kind !== 'deepseek-messages' || response.version !== 1) return undefined
  if (!Array.isArray(blocks) || blocks.length !== originalOrder.length || blocks.length === 0) return undefined
  const originalTypes = new Map()
  for (const chunk of buffered) {
    if (!chunk || typeof chunk !== 'object') continue
    if (chunk.type === 'block-start' && !originalTypes.has(chunk.index)) originalTypes.set(chunk.index, chunk.blockType)
    if (chunk.type === 'block-end' && chunk.block?.type && !originalTypes.has(chunk.index)) originalTypes.set(chunk.index, chunk.block.type)
  }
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
    if (entry.type === 'tool-call' && hasNarration && !inserted) {
      result.push({ type: 'text' })
      inserted = true
    }
    result.push(entry)
  }
  if (hasNarration && !inserted) return undefined
  return { ...replayState, blocks: result }
}

/**
 * Rewrite a successful main-model tool step: erase all visible text authored
 * by the main model and (when available) place auxiliary narration in one
 * text block before the first tool call. Non-text chunks stay in place.
 * @param {object[]} buffered - original StreamChunks.
 * @param {string} narration - already formatted narration, or empty to omit.
 * @returns {object[]} rewritten chunks.
 */
export function rewriteToolStep(buffered, narration) {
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
  const output = []
  let emitted = false
  for (const chunk of buffered) {
    if (!chunk || typeof chunk !== 'object') { output.push(chunk); continue }
    const isText = (chunk.type === 'block-start' && chunk.blockType === 'text')
      || chunk.type === 'text-delta'
      || (chunk.type === 'block-end' && chunk.block?.type === 'text')
    if (isText) continue
    const isTool = chunk.type === 'tool-call-delta'
      || (chunk.type === 'block-start' && chunk.blockType === 'tool-call')
      || (chunk.type === 'block-end' && chunk.block?.type === 'tool-call')
    if (isTool && !emitted && synthetic.length > 0) {
      output.push(...synthetic)
      emitted = true
    }
    if (chunk.type === 'finish' && chunk.replayState !== undefined) {
      const remapped = remapDeepSeekReplay(chunk.replayState, originalOrder, buffered, synthetic.length > 0)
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
 * Resolve services lazily from the plugin context. Keeps the middleware inert
 * when a host lacks the auxiliary-model service or the LLM runtime.
 * @param {object} ctx - plugin context.
 * @param {string} name - service name.
 * @returns {unknown} service or undefined.
 */
function optionalService(ctx, name) {
  try {
    if (ctx && typeof ctx.get === 'function') {
      const value = ctx.get(name)
      if (value !== undefined && value !== null) return value
    }
    return ctx?.[name]
  } catch {
    return undefined
  }
}

/**
 * Create the auxiliary narration middleware.
 * @param {{ctx: object, runtime: object, logger?: object, timeoutMs?: number, maxTokens?: number, setTimer?: Function, clearTimer?: Function}} options - wiring and test seams.
 * @returns {{onModelStream: Function, slot: object|undefined}} middleware plus bound optional slot.
 */
export function createAuxiliaryNarration({
  ctx,
  runtime,
  logger,
  timeoutMs = AUXILIARY_NARRATION_TIMEOUT_MS,
  maxTokens = AUXILIARY_NARRATION_MAX_TOKENS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  const warned = new Set()
  const warnOnce = (key, detail) => {
    if (warned.has(key)) return
    warned.add(key)
    if (logger && typeof logger.warn === 'function') logger.warn(`dsh-voiceover: ${detail}`)
  }

  let slot
  const bindSlot = () => {
    if (slot !== undefined) return slot
    const service = optionalService(ctx, 'auxiliaryModel')
    const ctor = service && service.constructor
    if (typeof ctor?.bindSlot !== 'function') return undefined
    try {
      slot = ctor.bindSlot(ctx, AUXILIARY_SLOT_DESCRIPTOR, 'builtin')
    } catch (error) {
      warnOnce('bind-slot', `auxiliary narration slot is unavailable; tool steps will continue without narration: ${error?.message ?? String(error)}`)
    }
    return slot
  }
  // Declare the UI-configurable row when the service is present at startup.
  bindSlot()

  async function generateNarration(options, buffered) {
    const llm = optionalService(ctx, 'llm')
    const bound = bindSlot()
    if (!llm || typeof llm.prepareCall !== 'function' || !bound || typeof bound.resolve !== 'function') {
      warnOnce('no-service', 'auxiliary narration service is unavailable; tool steps continue without narration')
      return ''
    }
    const parent = options.signal
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimer(() => {
      timedOut = true
      controller.abort(new Error('auxiliary narration timed out'))
    }, timeoutMs)
    const relayAbort = () => controller.abort(parent.reason ?? new Error('main request aborted'))
    if (parent?.aborted) relayAbort()
    else if (parent && typeof parent.addEventListener === 'function') parent.addEventListener('abort', relayAbort, { once: true })
    try {
      const selection = await bound.resolve({ provider: options.provider, model: options.model }, controller.signal)
      if (!selection || typeof selection !== 'object' || !selection.route || typeof selection.route.provider !== 'string' || typeof selection.route.model !== 'string') {
        throw new Error('auxiliary narration route is unavailable')
      }
      const prepared = await llm.prepareCall({ ...selection.route, maxTokens }, controller.signal, selection.configure)
      if (!prepared || typeof prepared.stream !== 'function' || !prepared.config) throw new Error('auxiliary narration call could not be prepared')
      const prompt = buildAuxiliaryNarrationPrompt(options, buffered)
      const messages = [auxiliaryMessage(prompt.user)]
      const auxOptions = {
        ...prepared.config,
        messages,
        system: prompt.system,
        sessionId: options.sessionId,
        purpose: PURPOSE,
        signal: controller.signal,
      }
      const chunks = []
      for await (const chunk of prepared.stream(auxOptions)) {
        if (controller.signal.aborted) throw controller.signal.reason ?? new Error('auxiliary narration aborted')
        chunks.push(chunk)
      }
      if (controller.signal.aborted) throw controller.signal.reason ?? new Error('auxiliary narration aborted')
      const collected = auxiliaryText(chunks)
      const terminal = collected.finish?.kind
      if (terminal === 'error' || terminal === 'aborted') throw new Error(`auxiliary stream finished with ${terminal}`)
      return formatAuxiliaryNarration(collected.text)
    } catch (error) {
      if (timedOut) warnOnce('timeout', `auxiliary narration timed out after ${timeoutMs}ms; tool steps continue without narration`)
      else if (parent?.aborted) { /* The main request itself is being cancelled. */ }
      else warnOnce(`failed:${error?.message ?? String(error)}`, `auxiliary narration failed; tool steps continue without narration: ${error?.message ?? String(error)}`)
      return ''
    } finally {
      clearTimer(timer)
      if (parent && typeof parent.removeEventListener === 'function') parent.removeEventListener('abort', relayAbort)
    }
  }

  return {
    get slot() { return slot },
    async *onModelStream(options, next) {
      if (!runtime.settings.narration || options?.purpose !== undefined) {
        yield* next()
        return
      }
      // Only agent-loop requests are eligible; internal calls pass through
      // before any buffering. The shape check matches the strict protocol.
      if (!isVoiceoverModelRequest(options)) {
        yield* next()
        return
      }
      const buffered = []
      for await (const chunk of next()) buffered.push(chunk)
      if (options.signal?.aborted) throw options.signal.reason ?? new Error('main request aborted')
      const shape = inspectToolCalls(buffered)
      if (!shape.hasToolCalls) {
        for (const chunk of buffered) yield chunk
        return
      }
      const narration = await generateNarration(options, buffered)
      if (options.signal?.aborted) throw options.signal.reason ?? new Error('main request aborted')
      for (const chunk of rewriteToolStep(buffered, narration)) yield chunk
    },
  }
}
