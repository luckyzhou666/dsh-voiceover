import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AUXILIARY_NARRATION_MAX_TOKENS,
  AUXILIARY_NARRATION_TIMEOUT_MS,
  AUXILIARY_SLOT_DESCRIPTOR,
  buildAuxiliaryNarrationPrompt,
  createAuxiliaryNarration,
  formatAuxiliaryNarration,
  inspectToolCalls,
  latestUserRequestText,
  rewriteToolStep,
} from '../lib/auxiliary-narration.js'
import { makeLogger } from '../support/helpers.js'

function textBlocks(index, text) {
  return [
    { type: 'block-start', index, blockType: 'text' },
    { type: 'text-delta', index, text },
    { type: 'block-end', index, block: { type: 'text', text } },
  ]
}

function reasoningBlocks(index, text) {
  return [
    { type: 'block-start', index, blockType: 'reasoning' },
    { type: 'reasoning-delta', index, text },
    { type: 'block-end', index, block: { type: 'reasoning', text } },
  ]
}

function toolBlocks(index, name, args = '{"path":"SECRET_ARGUMENT"}') {
  const id = `call-${index}`
  return [
    { type: 'block-start', index, blockType: 'tool-call' },
    { type: 'tool-call-delta', index, id, name, argumentsDelta: args },
    { type: 'block-end', index, block: { type: 'tool-call', id, name, arguments: args } },
  ]
}

function mainToolStream({ text = 'MAIN_MODEL_DRAFT: I will think aloud and inspect.', reasoning = 'SECRET_MAIN_REASONING', tools = ['get_goal'] } = {}) {
  const chunks = [...reasoningBlocks(0, reasoning)]
  let index = 1
  if (text) chunks.push(...textBlocks(index++, text))
  for (const tool of tools) chunks.push(...toolBlocks(index++, tool))
  chunks.push({ type: 'usage', usage: { inputTokens: 11, outputTokens: 7 } })
  chunks.push({
    type: 'finish',
    reason: { kind: tools.length > 0 ? 'tool-calls' : 'stop' },
    replayState: {
      response: { kind: 'deepseek-messages', version: 1, model: 'deepseek-test' },
      blocks: [{ type: 'reasoning', signature: 'reasoning-sig-1' }, ...(text ? [{ type: 'text' }] : []), ...tools.map(() => ({ type: 'tool-call' }))],
    },
  })
  return chunks
}

function mainFinalStream(text = '最终答复原样保留：配置检查完成。') {
  return [
    ...reasoningBlocks(0, 'hidden final reasoning'),
    ...textBlocks(1, text),
    {
      type: 'finish',
      reason: { kind: 'stop' },
      replayState: { response: { kind: 'deepseek-messages', version: 1, model: 'deepseek-test' }, blocks: [{ type: 'reasoning', signature: 'sig-final' }, { type: 'text' }] },
    },
  ]
}

function userMessage(text = '请检查当前配置并汇报结果。') {
  return { role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }
}

function mainOptions(overrides = {}) {
  return {
    provider: 'main-provider',
    model: 'main-model',
    messages: [userMessage()],
    toolHistory: [],
    sessionId: 'session-aux-test',
    signal: new AbortController().signal,
    ...overrides,
  }
}

function createHarness({
  narrationEnabled = true,
  service = true,
  llm = true,
  auxReply = '我先读取当前配置，再继续核对结果。',
  auxChunks,
  failResolve = false,
  timeoutMs = AUXILIARY_NARRATION_TIMEOUT_MS,
} = {}) {
  const calls = { bindings: [], resolves: [], prepares: [], streams: [] }
  class FakeAuxiliaryModel {
    static bindSlot(ctx, descriptor, page) {
      calls.bindings.push({ ctx, descriptor, page })
      return {
        async resolve(primary, signal) {
          calls.resolves.push({ primary, signal })
          if (failResolve) throw new Error('route unavailable')
          return {
            route: { provider: 'aux-provider', model: 'aux-model' },
            configure: controls => ({ ...controls, reasoningEffort: 'low' }),
          }
        },
      }
    }
  }
  const logger = makeLogger()
  const preparedCalls = []
  const llmService = {
    async prepareCall(config, signal, configure) {
      calls.prepares.push({ config, signal, configure })
      const configured = configure({ ...config }, { reasoning: { efforts: [{ id: 'low' }] } })
      const resolvedConfig = { ...configured, resolved: true }
      return {
        config: resolvedConfig,
        async *stream(options) {
          calls.streams.push({ options, signal })
          if (auxChunks) {
            yield* auxChunks(options, signal)
            return
          }
          yield* textBlocks(0, auxReply)
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }
    },
  }
  preparedCalls.push(llmService)
  const services = new Map()
  if (service) services.set('auxiliaryModel', new FakeAuxiliaryModel())
  if (llm) services.set('llm', llmService)
  const ctx = {
    logger,
    get(name) { return services.get(name) },
  }
  const runtime = {
    config: { mode: 'auxiliary' },
    settings: { mode: 'auxiliary', narration: narrationEnabled, gate: true, interrupt: true, children: 'report' },
  }
  const middleware = createAuxiliaryNarration({ ctx, runtime, logger, timeoutMs })
  return { calls, ctx, logger, middleware, runtime }
}

async function collect(iterable) {
  const result = []
  for await (const item of iterable) result.push(item)
  return result
}

function visibleText(chunks) {
  return chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')
}

test('auxiliary narration formatter keeps one plain bounded line and rejects markup-only or hidden-tag output', () => {
  assert.equal(formatAuxiliaryNarration('  「我先读取配置并核对目标。」  '), '我先读取配置并核对目标。')
  assert.equal(formatAuxiliaryNarration('```text\n旁白：先检查当前目标。\n```'), '先检查当前目标。')
  assert.equal(formatAuxiliaryNarration('<dsh-voiceover kind="narration">**先核对上下文。**</dsh-voiceover>'), '先核对上下文。')
  assert.equal(formatAuxiliaryNarration('- 第一行\n第二行'), '第一行 第二行')
  assert.equal(formatAuxiliaryNarration('只有符号：…！'), '只有符号：…！')
  for (const invalid of ['', '   ', '```\n```', '---', null, undefined, 42]) assert.equal(formatAuxiliaryNarration(invalid), '')
  assert.equal(formatAuxiliaryNarration('思考：<think>内部草稿</think>我先读取文件。'), '')
  assert.equal(formatAuxiliaryNarration('assistant to=functions.run {"x":1}'), '')
  const long = formatAuxiliaryNarration('长'.repeat(180))
  assert.equal(Array.from(long).length, 120)
  assert.ok(long.endsWith('…'))
  const emoji = formatAuxiliaryNarration('😀甲'.repeat(130))
  assert.equal(Array.from(emoji).length, 120)
  assert.ok(emoji.endsWith('…'))
})

test('latestUserRequestText selects only the newest genuine user text and ignores hidden or control messages', () => {
  const messages = [
    { role: 'user', content: [{ type: 'text', text: '早先的用户请求' }], source: { kind: 'user' } },
    { role: 'assistant', content: [{ type: 'reasoning', text: 'SECRET_ASSISTANT_REASONING' }, { type: 'text', text: '早先助手答复' }] },
    { role: 'user', content: [{ type: 'text', text: 'SECRET_NARRATOR_NOTICE' }], source: { kind: 'narrator', form: 'notice' } },
    { role: 'user', content: [{ type: 'text', text: 'SECRET_TOOL_RESULT' }], source: { kind: 'tool-result' } },
    { role: 'user', content: [{ type: 'reasoning', text: 'SECRET_USER_REASONING' }, { type: 'text', text: '请检查登录流程并汇报。' }], source: { kind: 'user' } },
  ]
  const selected = latestUserRequestText(messages)
  assert.equal(selected, '请检查登录流程并汇报。')
  assert.doesNotMatch(selected, /SECRET_/)
  assert.equal(latestUserRequestText([{ role: 'user', content: '兼容的纯字符串用户输入' }]), '兼容的纯字符串用户输入')
  assert.equal(latestUserRequestText(messages.slice(2, 4)), '')
  assert.equal(latestUserRequestText(null), '')
  const bounded = latestUserRequestText([userMessage('甲乙丙丁'.repeat(600))])
  assert.equal(Array.from(bounded).length, 1600)
})

test('auxiliary prompt sends only the user wording and deduplicated tool names, never reasoning or arguments', () => {
  const chunks = [
    ...reasoningBlocks(0, 'SECRET_REASONING_DELTA'),
    { type: 'block-start', index: 1, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 1, id: 'one', name: 'read_file', argumentsDelta: '{"token":"SECRET_ARGUMENT"}' },
    { type: 'tool-call-delta', index: 1, id: 'one', name: 'read_file', argumentsDelta: '' },
    ...toolBlocks(2, 'update_plan'),
    ...toolBlocks(3, 'get_goal'),
    ...toolBlocks(4, 'a'),
    ...toolBlocks(5, 'b'),
    ...toolBlocks(6, 'c'),
    ...toolBlocks(7, 'd'),
    ...toolBlocks(8, 'e'),
  ]
  const shape = inspectToolCalls(chunks)
  assert.equal(shape.hasToolCalls, true)
  assert.deepEqual(shape.names, ['read_file', 'update_plan', 'get_goal', 'a', 'b', 'c'])
  assert.deepEqual(inspectToolCalls([...reasoningBlocks(0, 'hidden'), ...textBlocks(1, 'plain')]), { hasToolCalls: false, names: [] })
  const prompt = buildAuxiliaryNarrationPrompt(mainOptions({ messages: [userMessage('请核对登录流程并汇报。'), { role: 'assistant', content: [{ type: 'reasoning', text: 'SECRET_MAIN_REASONING' }] }] }), chunks)
  assert.deepEqual(prompt.toolNames, shape.names)
  assert.match(prompt.user, /请核对登录流程并汇报。/)
  assert.match(prompt.user, /read_file/)
  assert.doesNotMatch(`${prompt.system}\n${prompt.user}`, /SECRET_|toolHistory|main-provider/)
  assert.match(prompt.system, /Output plain text only/)
  assert.match(prompt.system, /Do not answer the task or reveal reasoning/)
})

test('rewriteToolStep erases main visible text, inserts one auxiliary line before tools and preserves hidden/native chunks', () => {
  const original = mainToolStream({ tools: ['get_goal', 'read_file'] })
  const before = JSON.stringify(original)
  const rewritten = rewriteToolStep(original, '我先核对目标，再读取配置文件。')
  assert.equal(JSON.stringify(original), before, 'input chunks must not be mutated')
  assert.equal(visibleText(rewritten), '我先核对目标，再读取配置文件。')
  assert.ok(!JSON.stringify(rewritten).includes('MAIN_MODEL_DRAFT'))
  const reasoningDelta = rewritten.find(chunk => chunk.type === 'reasoning-delta')
  assert.equal(reasoningDelta.text, 'SECRET_MAIN_REASONING')
  assert.equal(rewritten.filter(chunk => chunk.type === 'tool-call-delta').length, 2)
  assert.equal(rewritten.filter(chunk => chunk.type === 'usage').length, 1)
  assert.ok(rewritten.some(chunk => chunk.type === 'finish' && chunk.reason.kind === 'tool-calls'))
  const narrationStart = rewritten.findIndex(chunk => chunk.type === 'block-start' && chunk.blockType === 'text')
  const firstTool = rewritten.findIndex(chunk => chunk.type === 'block-start' && chunk.blockType === 'tool-call')
  assert.ok(narrationStart > 0 && narrationStart < firstTool)
  const inserted = rewritten.filter(chunk => chunk.index === 4 && (chunk.type === 'text-delta' || (chunk.type === 'block-end' && chunk.block?.type === 'text')))
  assert.equal(inserted.length, 2)
  assert.ok(inserted.every(chunk => chunk.type === 'text-delta' ? chunk.text === '我先核对目标，再读取配置文件。' : chunk.block.text === '我先核对目标，再读取配置文件。'))
  assert.ok(!rewritten.some(chunk => chunk.index === 1 && (chunk.type === 'text-delta' || chunk.type === 'block-start' || chunk.type === 'block-end')))
  const finish = rewritten.find(chunk => chunk.type === 'finish')
  assert.deepEqual(finish.replayState.blocks, [{ type: 'reasoning', signature: 'reasoning-sig-1' }, { type: 'text' }, { type: 'tool-call' }, { type: 'tool-call' }])
  assert.equal(finish.replayState.response.model, 'deepseek-test')
})

test('rewriteToolStep omits narration safely and drops unusable replay metadata instead of misaligning it', () => {
  const original = mainToolStream({ tools: ['get_goal'] })
  const omitted = rewriteToolStep(original, '')
  assert.equal(visibleText(omitted), '')
  assert.ok(!omitted.some(chunk => chunk.type === 'block-start' && chunk.blockType === 'text'))
  assert.ok(omitted.some(chunk => chunk.type === 'tool-call-delta'))
  const finish = omitted.find(chunk => chunk.type === 'finish')
  assert.equal(finish.replayState.blocks.length, 2)
  const unknown = original.map(chunk => chunk.type === 'finish' ? { ...chunk, replayState: { response: { kind: 'other-provider', version: 1 }, blocks: [{ type: 'text' }] } } : chunk)
  const rewrittenUnknown = rewriteToolStep(unknown, '继续处理。')
  assert.equal(rewrittenUnknown.find(chunk => chunk.type === 'finish').replayState, undefined)
  const malformed = original.map(chunk => chunk.type === 'finish' ? { ...chunk, replayState: { ...chunk.replayState, blocks: [{ type: 'reasoning', signature: 'sig' }, { type: 'text' }] } } : chunk)
  assert.equal(rewriteToolStep(malformed, '继续处理。').find(chunk => chunk.type === 'finish').replayState, undefined)
})

test('default auxiliary middleware binds the UI slot, calls only the auxiliary route with an independent purpose, then replaces main prose', async () => {
  const harness = createHarness({ auxReply: '我先读取目标配置，然后继续核对。' })
  assert.equal(harness.calls.bindings.length, 1)
  const binding = harness.calls.bindings[0]
  assert.equal(binding.ctx, harness.ctx)
  assert.equal(binding.page, 'builtin')
  assert.equal(binding.descriptor, AUXILIARY_SLOT_DESCRIPTOR)
  assert.equal(binding.descriptor.id, 'voiceover')
  assert.equal(binding.descriptor.defaultModel, 'auxiliary')
  assert.equal(binding.descriptor.defaultEffort, 'lowest')
  assert.equal(binding.descriptor.label.zh, '旁白生成')
  assert.equal(harness.middleware.slot !== undefined, true)

  const options = mainOptions()
  const original = mainToolStream()
  const outputs = await collect(harness.middleware.onModelStream(options, async function* () { yield* original }))
  assert.equal(visibleText(outputs), '我先读取目标配置，然后继续核对。')
  assert.ok(outputs.some(chunk => chunk.type === 'reasoning-delta' && chunk.text === 'SECRET_MAIN_REASONING'))
  assert.ok(outputs.some(chunk => chunk.type === 'tool-call-delta' && chunk.name === 'get_goal'))
  const finish = outputs.find(chunk => chunk.type === 'finish')
  assert.deepEqual(finish.replayState.blocks, [{ type: 'reasoning', signature: 'reasoning-sig-1' }, { type: 'text' }, { type: 'tool-call' }])

  assert.equal(harness.calls.resolves.length, 1)
  assert.deepEqual(harness.calls.resolves[0].primary, { provider: 'main-provider', model: 'main-model' })
  assert.equal(harness.calls.resolves[0].signal instanceof AbortSignal, true)
  assert.equal(harness.calls.prepares.length, 1)
  assert.deepEqual(harness.calls.prepares[0].config, { provider: 'aux-provider', model: 'aux-model', maxTokens: AUXILIARY_NARRATION_MAX_TOKENS })
  assert.equal(typeof harness.calls.prepares[0].configure, 'function')
  assert.equal(harness.calls.streams.length, 1)
  const auxCall = harness.calls.streams[0].options
  assert.equal(auxCall.provider, 'aux-provider')
  assert.equal(auxCall.model, 'aux-model')
  assert.equal(auxCall.purpose, 'voiceover-narration')
  assert.equal(auxCall.maxTokens, AUXILIARY_NARRATION_MAX_TOKENS)
  assert.equal(auxCall.reasoningEffort, 'low')
  assert.equal(auxCall.sessionId, options.sessionId)
  assert.equal(auxCall.messages.length, 1)
  assert.equal(auxCall.messages[0].role, 'user')
  assert.equal(Object.isFrozen(auxCall.messages[0]), true)
  assert.match(auxCall.messages[0].content[0].text, /请检查当前配置并汇报结果。/)
  assert.doesNotMatch(JSON.stringify(auxCall), /SECRET_|MAIN_MODEL_DRAFT/)
  assert.equal(harness.logger.warnings.length, 0)
})

test('final replies without tool calls are yielded unchanged and never call the auxiliary model', async () => {
  const harness = createHarness()
  const original = mainFinalStream()
  const outputs = await collect(harness.middleware.onModelStream(mainOptions(), async function* () { yield* original }))
  assert.deepEqual(outputs, original)
  assert.equal(harness.calls.resolves.length, 0)
  assert.equal(harness.calls.prepares.length, 0)
})

test('narration off, auxiliary calls and non-agent request shapes pass through before buffering', async () => {
  for (const variation of ['narration-off', 'auxiliary-purpose', 'missing-shape']) {
    const harness = createHarness()
    if (variation === 'narration-off') harness.runtime.settings.narration = false
    const options = variation === 'auxiliary-purpose'
      ? mainOptions({ purpose: 'session-title' })
      : variation === 'missing-shape' ? { provider: 'p', model: 'm', messages: [userMessage()] } : mainOptions()
    const original = mainToolStream()
    let nextCalled = false
    const outputs = await collect(harness.middleware.onModelStream(options, async function* () { nextCalled = true; yield* original }))
    assert.equal(nextCalled, true)
    assert.equal(outputs.length, original.length)
    assert.equal(visibleText(outputs), 'MAIN_MODEL_DRAFT: I will think aloud and inspect.')
    assert.equal(harness.calls.resolves.length, 0)
  }
})

test('provider failure omits only the narration, keeps tools/finish and warns once without aborting the task', async () => {
  const harness = createHarness({ failResolve: true })
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const original = mainToolStream()
    const outputs = await collect(harness.middleware.onModelStream(mainOptions(), async function* () { yield* original }))
    assert.equal(visibleText(outputs), '')
    assert.ok(outputs.some(chunk => chunk.type === 'tool-call-delta' && chunk.name === 'get_goal'))
    assert.equal(outputs.find(chunk => chunk.type === 'finish').reason.kind, 'tool-calls')
    assert.ok(!JSON.stringify(outputs).includes('MAIN_MODEL_DRAFT'))
  }
  assert.equal(harness.logger.warnings.length, 1)
  assert.match(harness.logger.warnings[0], /auxiliary narration failed; tool steps continue without narration: route unavailable/)
})

test('missing auxiliary-model service or missing llm service is inert: no narration, original tools still pass', async () => {
  for (const [service, llm] of [[false, true], [true, false]]) {
    const harness = createHarness({ service, llm })
    assert.equal(harness.calls.bindings.length, service ? 1 : 0)
    const original = mainToolStream()
    const outputs = await collect(harness.middleware.onModelStream(mainOptions(), async function* () { yield* original }))
    assert.equal(visibleText(outputs), '')
    assert.equal(outputs.filter(chunk => chunk.type === 'tool-call-delta').length, 1)
    assert.ok(harness.logger.warnings.some(line => /auxiliary narration service is unavailable/.test(line)))
  }
})

test('auxiliary output is read from authoritative text blocks, ignores its reasoning, and unusable output never leaks', async () => {
  const chunks = [
    ...reasoningBlocks(0, 'SECRET_AUX_REASONING'),
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 1, text: 'broken draft' },
    { type: 'block-end', index: 1, block: { type: 'text', text: '旁白：我先检查当前目标。' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  const harness = createHarness({ auxChunks: () => chunks })
  const outputs = await collect(harness.middleware.onModelStream(mainOptions(), async function* () { yield* mainToolStream() }))
  assert.equal(visibleText(outputs), '我先检查当前目标。')
  assert.doesNotMatch(JSON.stringify(outputs), /SECRET_AUX_REASONING|broken draft/)
  for (const auxReply of ['<think>SECRET_DRAFT</think>', '```\n```', '   ']) {
    const fallback = createHarness({ auxReply })
    const rewritten = await collect(fallback.middleware.onModelStream(mainOptions(), async function* () { yield* mainToolStream() }))
    assert.equal(visibleText(rewritten), '')
    assert.doesNotMatch(JSON.stringify(rewritten), /SECRET_DRAFT|MAIN_MODEL_DRAFT/)
    assert.ok(rewritten.some(chunk => chunk.type === 'tool-call-delta'))
  }
})

test('a slow auxiliary call is aborted at the deadline; the main tool step continues without narration', async () => {
  let sawAborted = false
  const harness = createHarness({
    timeoutMs: 20,
    auxChunks: async function* (_options, signal) {
      await new Promise((resolve, reject) => {
        if (signal.aborted) { sawAborted = true; reject(signal.reason); return }
        signal.addEventListener('abort', () => { sawAborted = true; reject(signal.reason) }, { once: true })
      })
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  })
  const started = Date.now()
  const outputs = await collect(harness.middleware.onModelStream(mainOptions(), async function* () { yield* mainToolStream() }))
  assert.ok(Date.now() - started >= 15)
  assert.equal(sawAborted, true)
  assert.equal(visibleText(outputs), '')
  assert.ok(outputs.some(chunk => chunk.type === 'tool-call-delta'))
  assert.equal(harness.logger.warnings.length, 1)
  assert.match(harness.logger.warnings[0], /auxiliary narration timed out after 20ms; tool steps continue without narration/)
})

test('cancellation of the main request propagates as cancellation rather than yielding a rewritten reply', async () => {
  const parent = new AbortController()
  const reason = new Error('main request cancelled by user')
  const harness = createHarness({
    auxChunks: async function* () {
      parent.abort(reason)
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  })
  await assert.rejects(
    collect(harness.middleware.onModelStream(mainOptions({ signal: parent.signal }), async function* () { yield* mainToolStream() })),
    error => error === reason,
  )
  assert.equal(harness.logger.warnings.length, 0)
})
