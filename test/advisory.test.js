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

test('auxiliary is the default and wires only the narration stream middleware', () => {
  for (const raw of [undefined, {}, { narration: true, gate: true, interrupt: true, maxOutputRetries: 10 }]) {
    assert.equal(normalizeConfig(raw).mode, 'auxiliary')
    const mounted = mount(raw)
    assert.deepEqual([...mounted.hooks.keys()], ['llm/stream'], 'only auxiliary narration may observe the main model stream')
    assert.equal(mounted.prompts.length, 1)
    assert.equal(mounted.commands.length, 1)
    const prompt = mounted.prompts[0].text()
    assert.match(prompt, /## dsh-voiceover auxiliary narration/)
    assert.match(prompt, /A separate auxiliary model writes the brief process narration/)
    assert.match(prompt, /final answer normally in visible text; it is shown unchanged/)
    assert.doesNotMatch(prompt, /<dsh-voiceover|MUST|withholds|withheld|fallback|NARRATOR-/)
  }
})

test('legacy truthy settings never turn the default auxiliary mode into interception', async () => {
  for (const raw of [undefined, {}, { narration: true, gate: true, interrupt: true, maxNarrationDenials: 10, maxNarrationContinuations: 10, maxOutputRetries: 10 }]) {
    const { hooks } = mount(raw)
    for (const name of ['tools/pre-execute', 'tools/result', 'tools/post-execute', 'agent/inbox/inserted', 'agent/pre-step', 'agent/turn-stopping', 'agent/assistant-stream', 'agent/request-finish']) {
      assert.equal(hooks.has(name), false, `${name} must stay unwired`)
    }
  }
})

test('explicit advisory registers no hooks and provides optional prose suggestions', () => {
  const mounted = mount({ mode: 'advisory', narration: true, gate: true, interrupt: true })
  assert.equal(mounted.hooks.size, 0, 'advisory is prompt suggestions only')
  assert.match(mounted.prompts[0].text(), /optional reminders, not enforced/)
  assert.doesNotMatch(mounted.prompts[0].text(), /<dsh-voiceover|withholds|withheld|fallback|MUST/)
})

test('turning narration off in auxiliary or advisory removes prompt guidance without changing config mode', () => {
  const { prompts, hooks } = mount({ narration: false })
  assert.equal(prompts[0].text(), '')
  assert.deepEqual([...hooks.keys()], ['llm/stream'])
  const advisory = mount({ mode: 'advisory', narration: false })
  assert.equal(advisory.prompts[0].text(), '')
  assert.equal(advisory.hooks.size, 0)
})

test('strict is a separate explicit configuration and wires interception only then', () => {
  const mounted = mount({ mode: 'strict', maxOutputRetries: 1, maxNarrationContinuations: 1 })
  for (const name of ['tools/pre-execute', 'tools/result', 'tools/post-execute', 'agent/inbox/inserted', 'agent/pre-step', 'agent/turn-stopping', 'agent/assistant-stream', 'agent/request-finish', 'llm/stream']) {
    assert.equal(mounted.hooks.has(name), true, `${name} belongs to explicit strict mode`)
  }
  assert.match(mounted.prompts[0].text(), /<dsh-voiceover kind="narration">/)
})
