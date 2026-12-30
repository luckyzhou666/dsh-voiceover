import test from 'node:test'
import assert from 'node:assert/strict'
import { apply as applyPlugin } from '../lib/index.js'
import { normalizeConfig } from '../lib/config.js'
import { makeLogger } from '../support/helpers.js'

function mount(rawConfig) {
  const hooks = new Map()
  const prompts = []
  const commands = []
  const ctx = {
    logger: makeLogger(),
    systemPrompt: { context(entry) { prompts.push(entry); return () => {} } },
    commands: { register(entry) { commands.push(entry); return () => {} } },
    on(name, handler) { hooks.set(name, handler); return () => {} },
    effect(callback) { return callback() },
  }
  applyPlugin(ctx, rawConfig)
  return { hooks, prompts, commands }
}

test('advisory is the default and does not opt in through legacy truthy settings', () => {
  for (const raw of [undefined, {}, { narration: true, gate: true, interrupt: true, maxOutputRetries: 10 }]) {
    assert.equal(normalizeConfig(raw).mode, 'advisory')
    const mounted = mount(raw)
    assert.equal(mounted.hooks.size, 0, 'no tool, stream, finish, pre-step or turn-stopping hooks may be registered')
    assert.equal(mounted.prompts.length, 1)
    assert.equal(mounted.commands.length, 1)
    const prompt = mounted.prompts[0].text()
    assert.match(prompt, /optional reminders, not enforced/)
    assert.doesNotMatch(prompt, /<dsh-voiceover|MUST|withholds|withheld|fallback|NARRATOR-/)
  }
})

test('advisory contributes no hooks that could intercept tools, retries, streams or completion', async () => {
  const { hooks } = mount({ narration: true, gate: true, interrupt: true, maxNarrationDenials: 10, maxNarrationContinuations: 10, maxOutputRetries: 10 })
  for (const name of ['tools/pre-execute', 'tools/result', 'tools/post-execute', 'agent/inbox/inserted', 'agent/pre-step', 'agent/turn-stopping', 'agent/assistant-stream', 'agent/request-finish', 'llm/stream']) {
    assert.equal(hooks.has(name), false, `${name} must stay unwired`)
  }
})

test('turning narration off in advisory removes prompt guidance without changing config mode', () => {
  const { prompts, hooks } = mount({ narration: false })
  assert.equal(prompts[0].text(), '')
  assert.equal(hooks.size, 0)
})

test('strict is a separate explicit configuration and wires interception only then', () => {
  const mounted = mount({ mode: 'strict', maxOutputRetries: 1, maxNarrationContinuations: 1 })
  for (const name of ['tools/pre-execute', 'tools/result', 'tools/post-execute', 'agent/inbox/inserted', 'agent/pre-step', 'agent/turn-stopping', 'agent/assistant-stream', 'agent/request-finish', 'llm/stream']) {
    assert.equal(mounted.hooks.has(name), true, `${name} belongs to explicit strict mode`)
  }
  assert.match(mounted.prompts[0].text(), /<dsh-voiceover kind="narration">/)
})
