/**
 * dsh-voiceover — plugin entry (a renamed continuation of dsh-narrator).
 *
 * Default `mode: 'strict'` is a non-blocking visible-output display layer.
 * Tool calls are never gated or rewritten. A valid narration envelope is
 * displayed as its inner line; missing or malformed narration is omitted
 * without a placeholder while every tool chunk continues unchanged. A final
 * reply may be repaired a bounded number of times before commit; once the
 * budget is exhausted, the real reply is replayed unchanged and the task
 * completes normally. Internal errors always fail open.
 *
 * `mode: 'advisory'` is the zero-model-call alternative: optional prompt
 * suggestions and the `/narrator` command only, with no stream middleware.
 *
 * `mode: 'auxiliary'` is the explicit opt-in to auxiliary-model narration.
 * In default strict mode an ordinary per-step reminder is also appended as
 * advisory context through `agent/pre-step`; it never gates or rewrites work.
 */
import { SETTINGS_KEYS, normalizeConfig } from './config.js'
import { clearOverrides, loadOverrides, saveOverrides } from './state.js'
import { buildPromptText } from './prompt.js'
import { createAgentState } from './agents.js'
import { createOutputGuard, looksLikeLeakedDraft } from './output-guard.js'
import { createOutputProtocol } from './output-protocol.js'
import { createAuxiliaryNarration } from './auxiliary-narration.js'
import { createCommand } from './command.js'
import { createStepReminder } from './step-reminder.js'

/** Stable Cordis plugin name. */
export const name = 'narrator'

/** Services this plugin needs; the prompt registry and the human command registry. */
export const inject = ['systemPrompt', 'commands']

/**
 * Fallback logger so a host without `ctx.logger` still never crashes a hook.
 * @param {object} ctx - plugin context.
 * @returns {object} logger-ish object.
 */
function loggerOf(ctx) {
  if (ctx && ctx.logger && typeof ctx.logger.warn === 'function') return ctx.logger
  return { warn() {} }
}

/**
 * Install the model-facing guidance, `/narrator`, and the middleware selected
 * by the configured mode. Auxiliary mode only rewrites process narration;
 * strict mode is the explicit opt-in to the legacy interception stack.
 * @param {object} ctx - plugin context.
 * @param {unknown} rawConfig - Loader row configuration.
 */
export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  const logger = loggerOf(ctx)
  const raw = rawConfig !== null && rawConfig !== undefined && typeof rawConfig === 'object' ? rawConfig : {}
  const overrides = loadOverrides(logger)

  const settings = {
    mode: config.mode,
    narration: config.narration,
    gate: config.gate,
    interrupt: config.interrupt,
    children: config.children,
  }
  for (const key of SETTINGS_KEYS) {
    if (overrides[key] !== undefined) settings[key] = overrides[key]
  }

  const runtime = {
    config,
    rawConfig: raw,
    overrides,
    settings,
    /**
     * Apply one or more setting changes and persist them as overrides.
     * @param {object} partial - settings to change.
     */
    setMany(partial) {
      for (const [key, value] of Object.entries(partial)) {
        if (!SETTINGS_KEYS.includes(key)) continue
        settings[key] = value
        overrides[key] = value
      }
      saveOverrides(overrides, logger)
    },
    /** Drop every override and fall back to the configured values. */
    reset() {
      for (const key of SETTINGS_KEYS) delete overrides[key]
      settings.mode = config.mode
      settings.narration = config.narration
      settings.gate = config.gate
      settings.interrupt = config.interrupt
      settings.children = config.children
      clearOverrides(logger)
    },
  }

  // Always available: the text follows the selected mode.
  ctx.effect(() => ctx.systemPrompt.context({
    name: 'narrator:policy',
    order: 1000,
    interpolate: false,
    text: () => buildPromptText(settings),
  }), 'narrator: optional narration suggestions')

  if (config.mode === 'auxiliary') {
    const narration = createAuxiliaryNarration({ ctx, runtime, logger })
    ctx.effect(() => ctx.on('llm/stream', (options, next) => narration.onModelStream(options, next)),
      'narrator: auxiliary-generated process narration')
  } else if (config.mode === 'strict') {
    const agents = createAgentState()
    const protocol = createOutputProtocol({ runtime, logger, isLeaked: looksLikeLeakedDraft })
    const reminder = createStepReminder({ runtime, logger })
    const output = createOutputGuard({
      runtime,
      agents,
      logger,
      takeProtocolViolation: signal => protocol.takeViolation(signal),
      releaseRaw: signal => protocol.releaseRaw(signal),
      isFailOpen: signal => protocol.isFailOpen(signal),
    })

    ctx.effect(() => ctx.on('agent/pre-step', (payload, next) => reminder.onPreStep(payload, next)),
      'narrator: per-step narration reminder')

    ctx.effect(() => ctx.on('agent/assistant-stream', payload => output.onStream(payload)),
      'narrator: live assistant draft tracking')

    ctx.effect(() => ctx.on('agent/request-finish', (payload, next) => output.onRequestFinish(payload, next)),
      'narrator: pre-commit visible reply guard')

    ctx.effect(() => ctx.on('llm/stream', (options, next) => protocol.onModelStream(options, next)),
      'narrator: non-blocking visible output display layer')
  }

  ctx.effect(() => ctx.commands.register(createCommand({ runtime })), 'narrator: command')
}
