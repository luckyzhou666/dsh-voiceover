/**
 * dsh-voiceover 1.0.0 — plugin entry based on 0.4.5.
 *
 * Behaviours:
 *  1. narration  — a fixed system-prompt context asks the model for a short
 *     commentary before every action step, and `tools/pre-execute` actually
 *     rejects root-level tool calls whose assistant message contains no
 *     user-visible text. Bounded retries fail open to avoid deadlock. The
 *     Web client entry styles DSH's process-member rows as compact narration;
 *  2. gate       — `tools/pre-execute` denies irreversible calls until the
 *     model has asked the user in the same turn;
 *  3. interrupt  — a user message while a turn runs cancels that turn and the
 *     newest instruction wins;
 *  4. final confirmation — a tool-less reply is committed as final body only
 *     when the model pairs its visible final text with one
 *     `confirm_final_body` call. The llm/stream projection strips that call,
 *     and the request-finish guard withholds unconfirmed text for a bounded
 *     rewrite instead of guessing from prose keywords.
 *
 * Every behaviour can be toggled at runtime through `/narrator`, whose choices
 * persist under the Harness home.
 */
import { SETTINGS_KEYS, normalizeConfig } from './config.js'
import { clearOverrides, loadOverrides, saveOverrides } from './state.js'
import { buildPromptText } from './prompt.js'
import { createAgentState } from './agents.js'
import { createGate } from './gate.js'
import { createInterrupt } from './interrupt.js'
import { createContinuationGuard } from './continuation.js'
import { createOutputGuard } from './output-guard.js'
import { createConfirmToolDefinition, createFinalConfirmation } from './final-confirmation.js'
import { createCommand } from './command.js'

/** Stable Cordis plugin name. */
export const name = 'narrator'

/** Services this plugin needs; prompt, commands, and the tool registry. */
export const inject = ['systemPrompt', 'commands', 'tools']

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
 * Install prompt context, tool-pipeline hooks, and the `/narrator` command.
 * @param {object} ctx - plugin context.
 * @param {unknown} rawConfig - Loader row configuration.
 */
export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  const logger = loggerOf(ctx)
  const raw = rawConfig !== null && rawConfig !== undefined && typeof rawConfig === 'object' ? rawConfig : {}
  const overrides = loadOverrides(logger)

  const settings = {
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
      settings.narration = config.narration
      settings.gate = config.gate
      settings.interrupt = config.interrupt
      settings.children = config.children
      clearOverrides(logger)
    },
  }

  const agents = createAgentState()
  const gate = createGate({ runtime, agents, logger })
  const interrupt = createInterrupt({ runtime, agents, logger })
  const continuation = createContinuationGuard({ runtime, agents, logger })
  const confirmation = createFinalConfirmation({ runtime, logger })
  const output = createOutputGuard({
    runtime,
    agents,
    logger,
    isConfirmed: signal => confirmation.isConfirmed(signal),
    rememberCandidate: (signal, text) => confirmation.rememberCandidate(signal, text),
    armFallback: signal => confirmation.armFallback(signal),
  })

  ctx.effect(() => ctx.systemPrompt.context({
    name: 'narrator:policy',
    order: 1000,
    interpolate: false,
    text: () => buildPromptText(settings),
  }), 'narrator: policy prompt')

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

  if (ctx.tools && typeof ctx.tools.register === 'function') {
    ctx.effect(() => ctx.tools.register(createConfirmToolDefinition()),
      'narrator: explicit final-body confirmation tool')
  }

  ctx.effect(() => ctx.on('llm/stream', (options, next) => confirmation.onModelStream(options, next)),
    'narrator: explicit final-body confirmation projection')

  ctx.effect(() => ctx.on('agent/assistant-stream', payload => output.onStream(payload)),
    'narrator: live assistant draft tracking')

  ctx.effect(() => ctx.on('agent/request-finish', (payload, next) => output.onRequestFinish(payload, next)),
    'narrator: pre-commit visible reply guard')

  ctx.effect(() => ctx.commands.register(createCommand({ runtime })), 'narrator: command')
}
