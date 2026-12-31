import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CONFIRM_TOOL_NAME,
  SAFE_FALLBACK_NOTICE,
  analyzeConfirmationStream,
  createConfirmToolDefinition,
  createFinalConfirmation,
  isMainModelRequest,
} from '../lib/final-confirmation.js'
import { apply as applyPlugin } from '../lib/index.js'
import { makeAgent, makeLogger, makeRuntime, createSession } from '../support/helpers.js'

const FINAL = '修复已经完成，所有测试通过。'

function textChunks(text, index = 0) {
  return [
    { type: 'block-start', index, blockType: 'text' },
    { type: 'text-delta', index, text },
    { type: 'block-end', index, block: { type: 'text', text } },
  ]
}

function toolChunks(name, index = 1, id = `call-${index}`, args = '{}') {
  return [
    { type: 'block-start', index, blockType: 'tool-call' },
    { type: 'tool-call-delta', index, id, name, argumentsDelta: args },
    { type: 'block-end', index, block: { type: 'tool-call', id, name, arguments: args } },
  ]
}

function finishChunks(blocks, reason = 'tool-calls') {
  return [{
    type: 'finish',
    reason: { kind: reason },
    requestId: 'req-1',
    traceId: 'trace-1',
    replayState: {
      response: { kind: 'deepseek-messages', version: 1, id: 'resp-1' },
      blocks,
    },
  }]
}

function streamOptions(signal = {}) {
  return {
    purpose: undefined,
    sessionId: 'session-1',
    signal,
    toolHistory: { tools: [], updates: [] },
  }
}

async function collect(iterable) {
  const chunks = []
  for await (const chunk of iterable) chunks.push(chunk)
  return chunks
}

function createPluginHarness(config = {}) {
  const hooks = new Map()
  const ctx = {
    logger: makeLogger(),
    systemPrompt: { context() { return () => {} } },
    commands: { register() { return () => {} } },
    tools: { register() { return () => {} } },
    on(name, handler) { hooks.set(name, handler); return () => {} },
    effect(callback) { return callback() },
  }
  applyPlugin(ctx, config)
  return { hooks, ctx, agent: makeAgent(createSession()) }
}

function feedProjected(hooks, agent, attemptId, projected, { turn = 1, step = 1 } = {}) {
  hooks.get('agent/assistant-stream')({
    agent,
    frame: { type: 'start', attemptId, revision: 1, turn, step },
  })
  for (const chunk of projected) {
    hooks.get('agent/assistant-stream')({
      agent,
      frame: { type: 'chunk', attemptId, revision: 1, index: 0, chunk },
    })
  }
}

function finishPayload(agent, signal, attemptId, { turn = 1, step = 1, reason = { kind: 'stop' } } = {}) {
  return {
    agent,
    attemptId,
    turn,
    step,
    reason,
    signal,
    config: {},
    startTime: 1,
    endTime: 2,
  }
}

test('main-model request recognition excludes auxiliary calls and malformed options', () => {
  assert.equal(isMainModelRequest(streamOptions()), true)
  assert.equal(isMainModelRequest({ ...streamOptions(), purpose: 'session-title' }), false)
  assert.equal(isMainModelRequest({ ...streamOptions(), sessionId: '' }), false)
  const withoutHistory = streamOptions()
  delete withoutHistory.toolHistory
  assert.equal(isMainModelRequest(withoutHistory), false)
  assert.equal(isMainModelRequest({ ...streamOptions(), signal: null }), false)
  assert.equal(isMainModelRequest(null), false)
})

test('confirmation tool definition is a valid raw tool with harmless fallback execution', async () => {
  const definition = createConfirmToolDefinition()
  assert.equal(definition.name, CONFIRM_TOOL_NAME)
  assert.equal(definition.parameters.type, 'object')
  assert.deepEqual(definition.parameters.properties, {})
  assert.equal(definition.parameters.additionalProperties, false)
  assert.equal(typeof definition.execute, 'function')
  assert.deepEqual(await definition.execute({}), { acknowledged: true })
  assert.match(definition.description, /complete final answer body/)
  assert.match(definition.description, /Never call it for progress narration/)
  assert.match(definition.description, /immediately previous complete final-answer candidate/)
  assert.deepEqual(definition.output.render({}, { acknowledged: true }), [
    { type: 'text', text: 'Final body confirmation received.' },
  ])
  assert.equal(definition.output.render({}, { acknowledged: false })[0].text, 'Final body confirmation was not accepted.')
  assert.ok(definition.output.schema.required.includes('acknowledged'))
})

test('a final body plus only confirm_final_body is accepted, and the confirmation call is removed', () => {
  const chunks = [
    ...textChunks(FINAL, 0),
    ...toolChunks(CONFIRM_TOOL_NAME, 1, 'confirm-1', '{}'),
    ...finishChunks([{ type: 'text' }, { type: 'tool-call', id: 'tool-1' }]),
  ]
  const before = structuredClone(chunks)
  const result = analyzeConfirmationStream(chunks)
  assert.equal(result.confirmed, true)
  assert.equal(result.stripped, true)
  assert.equal(result.hasConfirmCall, true)
  assert.equal(result.hasOtherToolCalls, false)
  assert.equal(result.reason, 'confirmed')
  assert.equal(result.text, FINAL)
  assert.deepEqual(chunks, before, 'input chunks must not be mutated')

  assert.equal(result.chunks.some(chunk => chunk.index === 1), false)
  assert.equal(result.chunks.some(chunk => chunk.type === 'tool-call-delta'), false)
  assert.equal(result.chunks.filter(chunk => chunk.index === 0 && chunk.type === 'text-delta').length, 1)
  const finish = result.chunks.at(-1)
  assert.equal(finish.type, 'finish')
  assert.deepEqual(finish.reason, { kind: 'stop' })
  assert.equal(finish.requestId, 'req-1')
  assert.equal(finish.traceId, 'trace-1')
  assert.deepEqual(finish.replayState.blocks, [{ type: 'text' }])
  assert.deepEqual(finish.replayState.response, { kind: 'deepseek-messages', version: 1, id: 'resp-1' })
})

test('a confirmation call paired with real tools is stripped but never confirms a final body', () => {
  const chunks = [
    ...textChunks('我先检查配置并运行验证。', 0),
    ...toolChunks(CONFIRM_TOOL_NAME, 1, 'confirm-1'),
    ...toolChunks('get_goal', 2, 'goal-1', '{}'),
    ...finishChunks([
      { type: 'text' },
      { type: 'tool-call', id: 'confirm-1' },
      { type: 'tool-call', id: 'goal-1' },
    ]),
  ]
  const result = analyzeConfirmationStream(chunks)
  assert.equal(result.confirmed, false)
  assert.equal(result.stripped, true)
  assert.equal(result.hasOtherToolCalls, true)
  assert.equal(result.reason, 'confirmation-with-real-tools')
  assert.equal(result.chunks.some(chunk => chunk.index === 1), false)
  assert.ok(result.chunks.some(chunk => chunk.index === 2 && chunk.block?.name === 'get_goal'))
  const finish = result.chunks.at(-1)
  assert.deepEqual(finish.reason, { kind: 'tool-calls' })
  assert.deepEqual(finish.replayState.blocks, [
    { type: 'text' },
    { type: 'tool-call', id: 'goal-1' },
  ])
})

test('confirmation with no visible text, truncated finish, or real-tool finish is not accepted', () => {
  for (const scenario of [
    {
      name: 'empty body',
      chunks: [...toolChunks(CONFIRM_TOOL_NAME, 1), ...finishChunks([{ type: 'tool-call', id: 'c' }])],
      reason: 'empty-confirmation-body',
    },
    {
      name: 'max tokens',
      chunks: [
        ...textChunks('未完成的正文', 0),
        ...toolChunks(CONFIRM_TOOL_NAME, 1),
        ...finishChunks([{ type: 'text' }, { type: 'tool-call' }], 'max-tokens'),
      ],
      reason: 'unfinished-max-tokens',
    },
    {
      name: 'provider error',
      chunks: [
        ...textChunks('失败前文本', 0),
        ...toolChunks(CONFIRM_TOOL_NAME, 1),
        ...finishChunks([{ type: 'text' }, { type: 'tool-call' }], 'error'),
      ],
      reason: 'unfinished-error',
    },
  ]) {
    const result = analyzeConfirmationStream(scenario.chunks)
    assert.equal(result.confirmed, false, scenario.name)
    assert.equal(result.reason, scenario.reason, scenario.name)
    assert.equal(result.stripped, true, scenario.name)
    assert.equal(result.chunks.some(chunk => chunk.index === 1), false, scenario.name)
  }
})

test('ordinary tool steps and unconfirmed finals pass through unchanged', () => {
  const toolStep = [
    ...textChunks('我先检查配置。', 0),
    ...toolChunks('get_goal', 1, 'goal-1'),
    ...finishChunks([{ type: 'text' }, { type: 'tool-call', id: 'goal-1' }]),
  ]
  const first = analyzeConfirmationStream(toolStep)
  assert.equal(first.confirmed, false)
  assert.equal(first.stripped, false)
  assert.equal(first.reason, 'real-tool-step')
  assert.deepEqual(first.chunks, toolStep)

  const plainFinal = [...textChunks(FINAL, 0), ...finishChunks([{ type: 'text' }], 'stop')]
  const second = analyzeConfirmationStream(plainFinal)
  assert.equal(second.confirmed, false)
  assert.equal(second.stripped, false)
  assert.equal(second.reason, 'unconfirmed-final')
  assert.deepEqual(second.chunks, plainFinal)
})

test('unmappable provider replay metadata is dropped after removing the confirmation block', () => {
  const chunks = [
    ...textChunks(FINAL, 0),
    ...toolChunks(CONFIRM_TOOL_NAME, 1),
    ...finishChunks([{ type: 'tool-call', id: 'wrong-order' }, { type: 'text' }]),
  ]
  const result = analyzeConfirmationStream(chunks)
  assert.equal(result.confirmed, true)
  const finish = result.chunks.at(-1)
  assert.equal(Object.hasOwn(finish, 'replayState'), false)
  assert.equal(finish.requestId, 'req-1')
})

test('a bare confirmation call confirms the immediately previous complete candidate without repeating its text', () => {
  const reasoning = [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text: 'confirm the held final answer' },
    { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'confirm the held final answer' } },
  ]
  const chunks = [
    ...reasoning,
    ...toolChunks(CONFIRM_TOOL_NAME, 1, 'confirm-prev'),
    ...finishChunks([{ type: 'reasoning', thinkingSignature: 'sig' }, { type: 'tool-call', id: 'confirm-prev' }]),
  ]
  const result = analyzeConfirmationStream(chunks, { previousCandidate: FINAL })
  assert.equal(result.confirmed, true)
  assert.equal(result.reason, 'confirmed-previous-candidate')
  assert.equal(result.text, FINAL)
  assert.equal(result.chunks.some(chunk => chunk.type === 'tool-call-delta'), false)
  assert.ok(result.chunks.some(chunk => chunk.type === 'reasoning-delta'))
  assert.equal(result.chunks.find(chunk => chunk.type === 'text-delta')?.text, FINAL)
  const finish = result.chunks.at(-1)
  assert.deepEqual(finish.reason, { kind: 'stop' })
  assert.equal(Object.hasOwn(finish, 'replayState'), false)
})

test('llm/stream projection consumes a remembered candidate for a bare confirmation and clears it', async () => {
  const confirmation = createFinalConfirmation({ runtime: makeRuntime(), logger: makeLogger() })
  const signal = {}
  assert.equal(confirmation.rememberCandidate(signal, FINAL), true)
  const raw = [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text: 'confirm previous' },
    { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'confirm previous' } },
    ...toolChunks(CONFIRM_TOOL_NAME, 1, 'confirm-prev'),
    ...finishChunks([{ type: 'reasoning', thinkingSignature: 'sig' }, { type: 'tool-call', id: 'confirm-prev' }]),
  ]
  const projected = await collect(confirmation.onModelStream(
    streamOptions(signal),
    async function* () { yield* raw },
  ))
  assert.equal(confirmation.isConfirmed(signal), true)
  assert.equal(projected.find(chunk => chunk.type === 'text-delta')?.text, FINAL)
  assert.equal(projected.some(chunk => chunk.type === 'tool-call-delta'), false)
  assert.deepEqual(projected.at(-1).reason, { kind: 'stop' })

  const again = await collect(confirmation.onModelStream(
    streamOptions(signal),
    async function* () {
      yield { type: 'block-start', index: 0, blockType: 'reasoning' }
      yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: '' } }
      yield* toolChunks(CONFIRM_TOOL_NAME, 1, 'confirm-empty')
      yield* finishChunks([{ type: 'reasoning' }, { type: 'tool-call', id: 'confirm-empty' }])
    },
  ))
  assert.equal(confirmation.isConfirmed(signal), false)
  assert.equal(again.some(chunk => chunk.type === 'text-delta'), false)
})

test('armed safe fallback emits a fixed notice without calling the provider', async () => {
  const confirmation = createFinalConfirmation({ runtime: makeRuntime(), logger: makeLogger() })
  const signal = {}
  assert.equal(confirmation.rememberCandidate(signal, FINAL), true)
  assert.equal(confirmation.armFallback(signal), true)
  let providerCalled = false
  const projected = await collect(confirmation.onModelStream(
    streamOptions(signal),
    async function* () {
      providerCalled = true
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  ))
  assert.equal(providerCalled, false)
  assert.equal(confirmation.isConfirmed(signal), true)
  assert.equal(
    projected.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join(''),
    SAFE_FALLBACK_NOTICE,
  )
  assert.deepEqual(projected.at(-1).reason, { kind: 'stop' })
  const next = await collect(confirmation.onModelStream(
    streamOptions(signal),
    async function* () { yield* textChunks('next', 0); yield { type: 'finish', reason: { kind: 'stop' } } },
  ))
  assert.equal(confirmation.isConfirmed(signal), false)
  assert.equal(next.at(-1).reason.kind, 'stop')
})

test('llm/stream projection records confirmation per request signal and clears it on the next request', async () => {
  const logger = makeLogger()
  const confirmation = createFinalConfirmation({ runtime: makeRuntime(), logger })
  const signal = {}
  const raw = [
    ...textChunks(FINAL, 0),
    ...toolChunks(CONFIRM_TOOL_NAME, 1),
    ...finishChunks([{ type: 'text' }, { type: 'tool-call' }]),
  ]
  const projected = await collect(confirmation.onModelStream(
    streamOptions(signal),
    async function* () { yield* raw },
  ))
  assert.equal(confirmation.isConfirmed(signal), true)
  assert.equal(projected.some(chunk => chunk.index === 1), false)
  assert.deepEqual(projected.at(-1).reason, { kind: 'stop' })

  const next = await collect(confirmation.onModelStream(
    streamOptions(signal),
    async function* () { yield* textChunks('我先继续检查。', 0) },
  ))
  assert.equal(confirmation.isConfirmed(signal), false)
  assert.equal(next[0].type, 'block-start')
  assert.equal(logger.warnings.length, 0)
})

test('llm/stream projection passes auxiliary and disabled streams through untouched', async () => {
  const runtime = makeRuntime()
  const confirmation = createFinalConfirmation({ runtime, logger: makeLogger() })
  const signal = {}
  const raw = [
    ...textChunks('我先继续检查。', 0),
    ...toolChunks('get_goal', 1, 'goal-1'),
    ...finishChunks([{ type: 'text' }, { type: 'tool-call', id: 'goal-1' }]),
  ]
  const auxiliary = await collect(confirmation.onModelStream(
    { ...streamOptions(signal), purpose: 'session-title' },
    async function* () { yield* raw },
  ))
  assert.deepEqual(auxiliary, raw)
  assert.equal(confirmation.isConfirmed(signal), false)

  runtime.settings.narration = false
  const disabled = await collect(confirmation.onModelStream(
    streamOptions(signal),
    async function* () { yield* raw },
  ))
  assert.deepEqual(disabled, raw)
  assert.equal(confirmation.isConfirmed(signal), false)
})

test('llm/stream projection fails open and logs when stream analysis throws', async () => {
  const logger = makeLogger()
  const confirmation = createFinalConfirmation({ runtime: makeRuntime(), logger })
  const signal = {}
  const bad = {}
  Object.defineProperty(bad, 'index', { get() { throw new Error('broken chunk') }, enumerable: true })
  const raw = [bad, { type: 'finish', reason: { kind: 'stop' } }]
  const projected = await collect(confirmation.onModelStream(
    streamOptions(signal),
    async function* () { yield* raw },
  ))
  assert.deepEqual(projected, raw)
  assert.equal(confirmation.isConfirmed(signal), false)
  assert.equal(logger.warnings.length, 1)
  assert.match(logger.warnings[0], /final confirmation projection failed; passing the original stream through: broken chunk/)
})

test('plugin apply registers the confirmation tool, llm projection, and confirmed final guard end to end', async () => {
  const hooks = new Map()
  const registeredTools = []
  const ctx = {
    logger: makeLogger(),
    systemPrompt: { context() { return () => {} } },
    commands: { register() { return () => {} } },
    tools: { register(tool) { registeredTools.push(tool); return () => {} } },
    on(name, handler) { hooks.set(name, handler); return () => {} },
    effect(callback) { return callback() },
  }
  applyPlugin(ctx, {})
  assert.deepEqual(registeredTools.map(tool => tool.name), [CONFIRM_TOOL_NAME])
  assert.equal(typeof hooks.get('llm/stream'), 'function')
  assert.equal(typeof hooks.get('agent/assistant-stream'), 'function')
  assert.equal(typeof hooks.get('agent/request-finish'), 'function')

  const signal = {}
  const raw = [
    ...textChunks(FINAL, 0),
    ...toolChunks(CONFIRM_TOOL_NAME, 1),
    ...finishChunks([{ type: 'text' }, { type: 'tool-call' }]),
  ]
  const projected = await collect(hooks.get('llm/stream')(
    streamOptions(signal),
    async function* () { yield* raw },
  ))
  assert.deepEqual(projected.at(-1).reason, { kind: 'stop' })
  assert.equal(projected.some(chunk => chunk.index === 1), false)

  const session = createSession()
  const agent = makeAgent(session)
  hooks.get('agent/assistant-stream')({
    agent,
    frame: { type: 'start', attemptId: 'confirmed-1', revision: 1, turn: 1, step: 1 },
  })
  for (const chunk of projected) {
    hooks.get('agent/assistant-stream')({
      agent,
      frame: { type: 'chunk', attemptId: 'confirmed-1', revision: 1, index: 0, chunk },
    })
  }
  const payload = {
    agent,
    attemptId: 'confirmed-1',
    turn: 1,
    step: 1,
    reason: { kind: 'stop' },
    signal,
    config: {},
    startTime: 1,
    endTime: 2,
  }
  assert.equal(await hooks.get('agent/request-finish')(payload, async () => undefined), undefined)
  assert.equal(agent.appended.length, 0)
})

test('plugin end-to-end holds a tool-less unconfirmed reply and retries with the confirmation notice', async () => {
  const hooks = new Map()
  const ctx = {
    logger: makeLogger(),
    systemPrompt: { context() { return () => {} } },
    commands: { register() { return () => {} } },
    tools: { register() { return () => {} } },
    on(name, handler) { hooks.set(name, handler); return () => {} },
    effect(callback) { return callback() },
  }
  applyPlugin(ctx, {})
  const signal = {}
  const raw = [...textChunks('我先检查配置，然后继续。', 0), ...finishChunks([{ type: 'text' }], 'stop')]
  const projected = await collect(hooks.get('llm/stream')(
    streamOptions(signal),
    async function* () { yield* raw },
  ))
  assert.deepEqual(projected, raw)

  const session = createSession()
  const agent = makeAgent(session)
  hooks.get('agent/assistant-stream')({
    agent,
    frame: { type: 'start', attemptId: 'unconfirmed-1', revision: 1, turn: 1, step: 1 },
  })
  for (const chunk of projected) {
    hooks.get('agent/assistant-stream')({
      agent,
      frame: { type: 'chunk', attemptId: 'unconfirmed-1', revision: 1, index: 0, chunk },
    })
  }
  const decision = await hooks.get('agent/request-finish')({
    agent,
    attemptId: 'unconfirmed-1',
    turn: 1,
    step: 1,
    reason: { kind: 'stop' },
    signal,
    config: {},
    startTime: 1,
    endTime: 2,
  }, async () => undefined)
  assert.equal(decision.kind, 'retry')
  await decision.beforeResend()
  assert.equal(agent.appended.length, 1)
  assert.equal(agent.appended[0].message.source.summary, 'voiceover output repair')
  assert.match(agent.appended[0].message.content[0].text, /confirm_final_body/)
  assert.doesNotMatch(agent.appended[0].message.content[0].text, /我先检查配置/)
})

test('plugin end-to-end recovers when a bare confirmation call follows a held complete candidate', async () => {
  const { hooks, agent } = createPluginHarness()
  const signal = {}
  const rawCandidate = [...textChunks(FINAL, 0), ...finishChunks([{ type: 'text' }], 'stop')]
  const firstProjected = await collect(hooks.get('llm/stream')(
    streamOptions(signal),
    async function* () { yield* rawCandidate },
  ))
  feedProjected(hooks, agent, 'candidate-1', firstProjected)
  const firstDecision = await hooks.get('agent/request-finish')(
    finishPayload(agent, signal, 'candidate-1'),
    async () => undefined,
  )
  assert.equal(firstDecision.kind, 'retry')
  await firstDecision.beforeResend()
  assert.equal(agent.appended.length, 1)

  const rawBareConfirm = [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text: 'confirm previous candidate' },
    { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'confirm previous candidate' } },
    ...toolChunks(CONFIRM_TOOL_NAME, 1, 'confirm-2'),
    ...finishChunks([{ type: 'reasoning', thinkingSignature: 'sig' }, { type: 'tool-call', id: 'confirm-2' }]),
  ]
  const secondProjected = await collect(hooks.get('llm/stream')(
    streamOptions(signal),
    async function* () { yield* rawBareConfirm },
  ))
  assert.equal(secondProjected.find(chunk => chunk.type === 'text-delta')?.text, FINAL)
  assert.equal(secondProjected.some(chunk => chunk.type === 'tool-call-delta'), false)
  feedProjected(hooks, agent, 'candidate-2', secondProjected)
  const secondDecision = await hooks.get('agent/request-finish')(
    finishPayload(agent, signal, 'candidate-2'),
    async () => undefined,
  )
  assert.equal(secondDecision, undefined)
  assert.equal(agent.appended.length, 1)
})

test('plugin end-to-end budgets exhaustion into a safe fallback notice without throwing or calling the provider', async () => {
  const { hooks, agent } = createPluginHarness({ maxOutputRetries: 1 })
  const signal = {}
  const candidate = '我先检查配置，然后继续。'
  const runUnconfirmed = async (attemptId) => {
    const projected = await collect(hooks.get('llm/stream')(
      streamOptions(signal),
      async function* () { yield* textChunks(candidate, 0); yield* finishChunks([{ type: 'text' }], 'stop') },
    ))
    feedProjected(hooks, agent, attemptId, projected)
    return hooks.get('agent/request-finish')(
      finishPayload(agent, signal, attemptId),
      async () => undefined,
    )
  }
  const first = await runUnconfirmed('candidate-1')
  assert.equal(first.kind, 'retry')
  await first.beforeResend()
  assert.equal(agent.appended.length, 1)

  const second = await runUnconfirmed('candidate-2')
  assert.equal(second.kind, 'retry')
  await second.beforeResend()
  assert.equal(agent.appended.length, 1)

  let providerCalled = false
  const fallbackProjected = await collect(hooks.get('llm/stream')(
    streamOptions(signal),
    async function* () {
      providerCalled = true
      throw new Error('provider must not be called for the armed fallback')
    },
  ))
  assert.equal(providerCalled, false)
  assert.equal(
    fallbackProjected.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join(''),
    SAFE_FALLBACK_NOTICE,
  )
  feedProjected(hooks, agent, 'fallback-3', fallbackProjected)
  const finalDecision = await hooks.get('agent/request-finish')(
    finishPayload(agent, signal, 'fallback-3'),
    async () => undefined,
  )
  assert.equal(finalDecision, undefined)
  assert.equal(agent.appended.length, 1)
})
