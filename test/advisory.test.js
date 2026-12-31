import test from 'node:test'
import assert from 'node:assert/strict'
import { apply as applyPlugin } from '../lib/index.js'
import { normalizeConfig } from '../lib/config.js'
import { makeLogger } from '../support/helpers.js'

function mount(rawConfig, ctxOverrides = {}) {
  const hooks = new Map()
  const prompts = []
  const commands = []
  const ctx = {
    logger: makeLogger(),
    systemPrompt: { context(entry) { prompts.push(entry); return () => {} } },
    commands: { register(entry) { commands.push(entry); return () => {} } },
    on(name, handler) { hooks.set(name, handler); return () => {} },
    effect(callback) { return callback() },
    ...ctxOverrides,
  }
  applyPlugin(ctx, rawConfig)
  return { hooks, prompts, commands }
}

const DISPLAY_HOOKS = ['agent/pre-step', 'agent/assistant-stream', 'agent/request-finish', 'llm/stream']
const LEGACY_BLOCKING_HOOKS = [
  'tools/pre-execute', 'tools/result', 'tools/post-execute', 'agent/inbox/inserted',
  'agent/turn-stopping',
]

test('strict is the default and wires only the non-blocking display layer and step reminder', () => {
  for (const raw of [undefined, {}, { narration: true, gate: true, interrupt: true, maxOutputRetries: 10 }]) {
    assert.equal(normalizeConfig(raw).mode, 'strict')
    const mounted = mount(raw)
    assert.deepEqual([...mounted.hooks.keys()], DISPLAY_HOOKS)
    for (const name of LEGACY_BLOCKING_HOOKS) assert.equal(mounted.hooks.has(name), false, `${name} must not be wired by default`)
    assert.equal(mounted.prompts.length, 1)
    assert.equal(mounted.commands.length, 1)
    const prompt = mounted.prompts[0].text()
    assert.match(prompt, /## dsh-voiceover visible output display \(non-blocking strict\)/)
    assert.match(prompt, /DISPLAY ONLY/)
    assert.match(prompt, /Tool calls always execute normally/)
    assert.match(prompt, /handed to DSH unchanged with a format warning/)
    assert.match(prompt, /native reasoning channel/)
    assert.match(prompt, /START EVERY TOOL STEP WITH NARRATION/)
    assert.match(prompt, /Every main-model step includes a short reminder/)
    assert.doesNotMatch(prompt, /MUST|NARRATOR-GATE|fixed user-facing fallback notice/)
  }
})

test('strict wires the per-step reminder and narration off leaves every decision unchanged', async () => {
  const enabled = mount({ mode: 'strict', narration: true })
  assert.equal(typeof enabled.hooks.get('agent/pre-step'), 'function')
  const decision = { kind: 'enter', messages: [] }
  const payload = { agent: { session: { header: {} } } }
  const disabled = mount({ mode: 'strict', narration: false })
  assert.equal(await disabled.hooks.get('agent/pre-step')(payload, async () => decision), decision)
  for (const mode of ['advisory', 'auxiliary']) assert.equal(mount({ mode, narration: true }).hooks.has('agent/pre-step'), false)
})

test('legacy truthy settings never enable blocking tool gates or turn steering', () => {
  for (const raw of [undefined, {}, { narration: true, gate: true, interrupt: true, maxNarrationDenials: 10, maxNarrationContinuations: 10, maxOutputRetries: 10 }]) {
    const { hooks } = mount(raw)
    for (const name of LEGACY_BLOCKING_HOOKS) assert.equal(hooks.has(name), false, `${name} must stay unwired`)
  }
})

test('explicit advisory registers no hooks and provides optional prose suggestions', () => {
  const mounted = mount({ mode: 'advisory', narration: true, gate: true, interrupt: true })
  assert.equal(mounted.hooks.size, 0, 'advisory is prompt suggestions only')
  assert.match(mounted.prompts[0].text(), /optional reminders, not enforced/)
  assert.doesNotMatch(mounted.prompts[0].text(), /<dsh-voiceover|withholds|withheld|MUST/)
})

test('auxiliary is an explicit opt-in that wires only its narration stream', () => {
  const mounted = mount({ mode: 'auxiliary', narration: true })
  assert.deepEqual([...mounted.hooks.keys()], ['llm/stream'])
  assert.match(mounted.prompts[0].text(), /## dsh-voiceover auxiliary narration/)
  for (const name of LEGACY_BLOCKING_HOOKS) assert.equal(mounted.hooks.has(name), false)
})

test('turning narration off removes prompt guidance without changing the configured mode', () => {
  for (const mode of ['strict', 'advisory', 'auxiliary']) {
    const mounted = mount({ mode, narration: false })
    assert.equal(normalizeConfig({ mode, narration: false }).mode, mode)
    assert.equal(mounted.prompts[0].text(), '')
  }
  const advisory = mount({ mode: 'advisory', narration: false })
  assert.equal(advisory.hooks.size, 0)
})

test('strict never wires old blocking hooks even when narration is enabled and budgets are large', () => {
  const mounted = mount({ mode: 'strict', narration: true, maxOutputRetries: 5 })
  assert.deepEqual([...mounted.hooks.keys()], DISPLAY_HOOKS)
  for (const name of LEGACY_BLOCKING_HOOKS) assert.equal(mounted.hooks.has(name), false)
  assert.match(mounted.prompts[0].text(), /<dsh-voiceover kind="narration">/)
  assert.match(mounted.prompts[0].text(), /handed to DSH unchanged with a format warning/)
  assert.doesNotMatch(mounted.prompts[0].text(), /MUST write a narration|NARRATOR-GATE|fixed user-facing fallback notice/)
})
