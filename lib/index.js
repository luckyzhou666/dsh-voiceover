/**
 * dsh-voiceover — plugin entry (a renamed continuation of dsh-narrator).
 *
 * Default `mode: 'advisory'` is intentionally non-invasive. The host only
 * contributes optional prompt suggestions and the `/narrator` command. It
 * registers no tool, stream, turn-stopping or request-finish interception:
 * ordinary model replies, tool calls, retries and completion remain entirely
 * under DSH's normal control. The Web client entry only styles process rows.
 *
 * `mode: 'strict'` is an explicit opt-in to the legacy bounded enforcement
 * machinery (tool narration gate, irreversible-action gate, continuation
 * recovery and visible-output protocol with safe fallback). It is never
 * selected by default and existing user overrides cannot switch it on.
 */
import { SETTINGS_KEYS, normalizeConfig } from './config.js'
import { clearOverrides, loadOverrides, saveOverrides } from './state.js'
import { buildPromptText } from './prompt.js'
import { createAgentState } from './agents.js'
import { createGate } from './gate.js'
import { createInterrupt } from './interrupt.js'
import { createContinuationGuard } from './continuation.js'
import { createOutputGuard, looksLikeLeakedDraft } from './output-guard.js'
import { createOutputProtocol } from './output-protocol.js'
import { createCommand } from './command.js'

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
 * Install the advisory prompt and `/narrator`; only explicit strict mode
 * registers interception hooks.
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

  // Always available: optional style suggestions only. In advisory mode the
  // text never asks for a wire format and no code below can block or replace
  // a model reply.
  ctx.effect(() => ctx.systemPrompt.context({
    name: 'narrator:policy',
    order: 1000,
    interpolate: false,
    text: () => buildPromptText(settings),
  }), 'narrator: optional narration suggestions')

  if (config.mode === 'strict') {
    const agents = createAgentState()
    const gate = createGate({ runtime, agents, logger })
    const interrupt = createInterrupt({ runtime, agents, logger })
    const continuation = createContinuationGuard({ runtime, agents, logger })
    const protocol = createOutputProtocol({ runtime, logger, isLeaked: looksLikeLeakedDraft })
    const output = createOutputGuard({
      runtime,
      agents,
      logger,
      takeProtocolViolation: signal => protocol.takeViolation(signal),
      armFallback: signal => protocol.armFallback(signal),
    })

    ctx.effect(() => ctx.on('tools/pre-execute', (exec, next) => gate.preExecute(exec, next)),
      'narrator: visible narration and irreversible gate')

    ctx.effect(() => ctx.on('tools/result', (exec, result) => gate.onResult(exec, result)),
      'narrator: gate result observation')

    ctx.effect(() => ctx.on('tools/post-execute', (exec, result, next) => gate.postExecute(exec, result, next)),
      'narrator: child-gate reminder')

    ctx.effect(() => ctx.on('agent/inbox/inserted', payload => interrupt.onInboxInserted(payload)),
      'narrator: interrupt on user input')

    ctx.effect(() => ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next()
      gate.resetTurn(payload)
      return interrupt.decoratePreStep(payload, decision)
    }), 'narrator: turn bookkeeping')

    ctx.effect(() => ctx.on('agent/turn-stopping', payload => continuation.onTurnStopping(payload)),
      'narrator: narration-only reply recovery')

    ctx.effect(() => ctx.on('agent/assistant-stream', payload => output.onStream(payload)),
      'narrator: live assistant draft tracking')

    ctx.effect(() => ctx.on('agent/request-finish', (payload, next) => output.onRequestFinish(payload, next)),
      'narrator: pre-commit visible reply guard')

    ctx.effect(() => ctx.on('llm/stream', (options, next) => protocol.onModelStream(options, next)),
      'narrator: visible output envelope protocol')
  }

  ctx.effect(() => ctx.commands.register(createCommand({ runtime })), 'narrator: command')
}
