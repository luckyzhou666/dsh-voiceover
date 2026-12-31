/**
 * Mandatory visible narration for action steps.
 *
 * The prompt asks the model to speak before every tool batch. This module is
 * the enforcement layer: for each root-level tool call it locates the
 * assistant/message that requested it and checks for at least one real,
 * user-visible text block. Hidden reasoning does not count, and neither does
 * an earlier step's narration.
 *
 * Decisions are fail-open on host errors and after a bounded number of
 * consecutive silent retries, so a broken event log or a stubborn model can
 * never deadlock the whole turn.
 */
import { matchWildcard } from './classify.js'
import { CONFIRM_TOOL_NAME } from './final-confirmation.js'

/** Stable marker placed at the start of a narration denial. */
export const NARRATION_DENY_MARKER = 'NARRATOR-NO-NARRATION'

/** Tools whose own UI already speaks to the user and must stay callable. */
const BUILT_IN_EXEMPT = new Set(['ask_user_question', CONFIRM_TOOL_NAME])

/** Number of assistant/message events inspected on a cold cache. */
const COLD_SCAN_WINDOW = 256

/**
 * Report one non-fatal narration failure without breaking the pipeline.
 * @param {object} logger - optional logger.
 * @param {string} message - what failed.
 * @param {unknown} error - the failure.
 */
function warn(logger, message, error) {
  if (logger && typeof logger.warn === 'function') {
    logger.warn(`dsh-voiceover: ${message}: ${error?.message ?? String(error)}`)
  }
}

/**
 * Count letters and digits, ignoring zero-width formatting characters.
 * Punctuation, whitespace, emoji, and markup-only strings do not narrate.
 * @param {string} text - candidate visible text.
 * @returns {number} number of Unicode letters or digits.
 */
function substantiveCount(text) {
  const cleaned = text.replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
  const matches = cleaned.match(/[\p{L}\p{N}]/gu)
  return matches === null ? 0 : matches.length
}

/**
 * Return the first meaningful user-visible text block in a content array.
 * Only `type: 'text'` counts. `reasoning`, `tool-call`, images, and all other
 * blocks are deliberately ignored because they are not spoken narration.
 * @param {unknown} content - assistant message content blocks.
 * @returns {string} trimmed visible narration, or `''` when none exists.
 */
export function visibleNarration(content) {
  if (!Array.isArray(content)) return ''
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    if (block.type !== 'text' || typeof block.text !== 'string') continue
    const text = block.text.trim()
    if (text.length > 0 && substantiveCount(text) >= 2) return text
  }
  return ''
}

/**
 * Whether a tool is allowed to run without a narrated preamble.
 * @param {string} toolName - tool name.
 * @param {object} config - normalized plugin configuration.
 * @returns {boolean} whether the tool is exempt.
 */
export function isNarrationExempt(toolName, config) {
  const name = String(toolName)
  if (BUILT_IN_EXEMPT.has(name)) return true
  const quiet = Array.isArray(config?.quietTools) ? config.quietTools : []
  return quiet.some(pattern => matchWildcard(pattern, name))
}

/**
 * Whether a tool execution is subject to the root agent's narration gate.
 * Subagents report back through their parent, and nested programmatic calls
 * belong to an already-narrated root call.
 * @param {object} exec - ToolExecution.
 * @returns {boolean} whether narration must be checked.
 */
export function needsNarrationCheck(exec) {
  if (!exec || !exec.agent) return false
  if (exec.parent) return false
  if (exec.rootCallId !== undefined && exec.callId !== undefined && exec.rootCallId !== exec.callId) return false
  const depth = exec.agent?.session?.header?.delegationDepth
  return !(typeof depth === 'number' && depth > 0)
}

/**
 * Stable identity for one model-produced assistant step.
 * @param {object} assistant - cached assistant step descriptor.
 * @returns {string} identity used to count a retry once per assistant message.
 */
export function stepIdentity(assistant) {
  if (assistant.messageId !== undefined && assistant.messageId !== null) {
    return `${assistant.turn}:${assistant.step}:${assistant.messageId}`
  }
  return `${assistant.turn}:${assistant.step}:${assistant.seq}`
}

/**
 * Scan newly appended session events and cache the latest assistant message.
 * @param {object} session - live Session service.
 * @param {object} state - per-agent runtime state.
 * @param {object} logger - optional logger.
 * @returns {Promise<object|null>} latest assistant step, or null when unknown.
 */
export async function refreshAssistantStep(session, state, logger) {
  if (!session || typeof session.readEvents !== 'function') return null
  const rawSeq = session.seq
  const end = Number.isInteger(rawSeq) && rawSeq >= 0 ? rawSeq : undefined
  let start
  if (end === undefined) {
    start = 0
  } else if (Number.isInteger(state.eventCursor) && state.eventCursor <= end) {
    start = state.eventCursor
  } else {
    start = Math.max(0, end - COLD_SCAN_WINDOW)
    // First use after a hot reload, or a rewound log: never reuse a cached
    // assistant message from an earlier cursor generation.
    state.lastAssistant = undefined
  }

  let events
  try {
    events = await session.readEvents(start, end)
  } catch (error) {
    if (start === 0) {
      warn(logger, `failed to read session events [0, ${end ?? 'end'})`, error)
      return null
    }
    // A cold window or incremental cursor may be invalid (for example after
    // log maintenance). Retry the complete retained history before giving up.
    warn(logger, `failed to read session events [${start}, ${end ?? 'end'}); retrying full history`, error)
    try {
      events = await session.readEvents(0, end)
      start = 0
    } catch (fallbackError) {
      warn(logger, `failed to read session events [${start}, ${end ?? 'end'}) and full history`, fallbackError)
      return null
    }
  }

  const absorb = (list) => {
    for (const event of list) {
      if (!event || event.type !== 'assistant/message') continue
      const data = event.data !== null && typeof event.data === 'object' ? event.data : {}
      const message = data.message !== null && typeof data.message === 'object' ? data.message : {}
      const content = message.content
      const texts = Array.isArray(content)
        ? content
          .filter(block => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
          .map(block => block.text.trim())
          .filter(text => text.length > 0)
        : []
      state.lastAssistant = {
        seq: event.seq,
        turn: data.turn,
        step: data.step,
        messageId: message.id,
        visible: visibleNarration(content),
        text: texts.join('\n'),
        hasToolCalls: Array.isArray(content)
          && content.some(block => block !== null && typeof block === 'object' && block.type === 'tool-call'),
      }
    }
  }

  absorb(events)
  if (state.lastAssistant === undefined) {
    // The latest assistant message may sit before the cold window (for
    // example immediately after a hot reload in a long tool-heavy batch).
    // Fall back to the complete retained log once, then keep it cached.
    try {
      const all = await session.readEvents(0, end)
      absorb(all)
      if (events.length === 0 && all.length > 0) events = all
    } catch (error) {
      warn(logger, 'failed to read full session history for narration check', error)
      return null
    }
  }

  if (end !== undefined) {
    state.eventCursor = end
  } else if (Array.isArray(events) && events.length > 0) {
    const last = events[events.length - 1]
    if (Number.isInteger(last?.seq)) state.eventCursor = last.seq + 1
  }
  return state.lastAssistant ?? null
}

/**
 * Build the model-facing denial. It tells the model exactly how to recover in
 * one reply: speak visibly, then retry the same tool without ending the turn.
 * @param {string} toolName - the blocked tool.
 * @param {object} config - normalized configuration.
 * @returns {string} denial reason.
 */
function denialReason(toolName, config) {
  const limit = config.maxNarrationDenials
  return `${NARRATION_DENY_MARKER}: 这次回复只有工具调用（${toolName}），没有用户可见的旁白，`
    + '因此工具已被暂缓执行。请现在先用一两句自然语言（与用户当前语言一致）说明：接下来要做什么、为什么；'
    + `然后立刻在同一条回复中重新调用 ${toolName}。只写旁白、不重新调用工具会提前结束本轮，任务仍未完成。`
    + '旁白必须写成正文 text 块；隐藏的 reasoning 不算，之前步骤说过的话也不能代替这一步。'
    + '同一批并行工具共用一段旁白即可。不要复述或引用这条门禁内部提示。'
    + `（本回合最多连续拦截 ${limit} 次，之后为防死锁会自动放行。）`
}

/**
 * Check one root-level tool execution against the visible narration rule.
 *
 * @param {object} exec - ToolExecution.
 * @param {object} state - per-agent runtime state from agents.get().
 * @param {{runtime: object, logger?: object}} options - shared plugin state.
 * @returns {Promise<null|{kind: 'deny', reason: string}>} deny verdict or null to allow.
 */
export async function checkNarration(exec, state, { runtime, logger }) {
  const config = runtime.config
  if (!runtime.settings.narration) return null
  if (!needsNarrationCheck(exec)) return null
  if (isNarrationExempt(exec.name, config)) return null
  if (config.maxNarrationDenials <= 0) return null

  let assistant
  try {
    assistant = await refreshAssistantStep(exec.agent.session, state, logger)
  } catch (error) {
    warn(logger, 'narration lookup failed', error)
    return null
  }

  if (assistant === null) return null
  if (assistant.visible.length > 0) {
    state.denialStreak = 0
    state.deniedStep = ''
    state.allowedStep = ''
    state.degradedWarned = false
    return null
  }

  const id = stepIdentity(assistant)
  if (state.allowedStep === id) return null
  if (state.deniedStep === id) {
    return { kind: 'deny', reason: denialReason(exec.name, config) }
  }

  state.denialStreak += 1
  if (state.denialStreak > config.maxNarrationDenials) {
    state.allowedStep = id
    if (!state.degradedWarned) {
      state.degradedWarned = true
      warn(logger, `model omitted visible narration ${state.denialStreak} times in one turn; allowing remaining actions to avoid deadlock`)
    }
    return null
  }

  state.deniedStep = id
  return { kind: 'deny', reason: denialReason(exec.name, config) }
}
