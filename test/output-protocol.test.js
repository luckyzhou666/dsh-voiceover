import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createSafeFallbackChunks,
  createOutputProtocol,
  isVoiceoverModelRequest,
  SAFE_OUTPUT_FALLBACK,
  sanitizeBufferedChunks,
  sanitizeModelOutput,
} from '../lib/output-protocol.js'
import { makeLogger, makeRuntime } from '../support/helpers.js'

const NARRATION = '我先查看配置，然后继续处理这个问题。'
const FINAL = '已完成修复并通过全部测试。'
const wrap = (kind, body) => `<dsh-voiceover kind="${kind}">${body}</dsh-voiceover>`
const narration = (body = NARRATION) => wrap('narration', body)
const final = (body = FINAL) => wrap('final', body)
const action = { hasToolCalls: true }

async function collect(iterable) {
  const out = []
  for await (const value of iterable) out.push(value)
  return out
}

function requestOptions(overrides = {}) {
  return { purpose: undefined, sessionId: 'session-test', signal: new AbortController().signal, toolHistory: [], ...overrides }
}

const rawChunks = (text = '普通正文，没有信封。') => [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text },
  { type: 'block-end', index: 0, block: { type: 'text', text } },
  { type: 'finish', reason: 'stop' },
]

test('accepts one action narration envelope and returns only its validated body', () => {
  assert.deepEqual(sanitizeModelOutput(`\n ${narration()}\u200b\r\n`, action), {
    ok: true,
    kind: 'narration',
    reason: 'ok',
    text: NARRATION,
  })
  assert.equal(sanitizeModelOutput(narration('好'.repeat(300)), action).ok, true)
})

test('accepts one final envelope with formatted Markdown and code blocks', () => {
  const body = `## 结果\n\n- 修复完成\n\n\`\`\`js\nconst value = '<think>'\n\`\`\`\n\n[详情](https://example.test)`
  const decision = sanitizeModelOutput(final(body), {})
  assert.equal(decision.ok, true)
  assert.equal(decision.kind, 'final')
  assert.equal(decision.text, body)
})

test('raw prose from real incident shapes is withheld even without draft signals', () => {
  const rawProgress = '目标程序更新后没有生效。我先检查当前路径和版本，确认问题后再继续处理。'
  const rawMixed = '先核对验收条目，避免把推测写成事实。随后确认交付范围。\n\nI will call the update tool now and revise the completion criteria.'
  for (const raw of [rawProgress, rawMixed]) {
    assert.equal(sanitizeModelOutput(raw, action).reason, 'missing-envelope')
    assert.equal(sanitizeModelOutput(raw, {}).ok, false)
  }
})

test('rejects absent, fenced, prefixed, suffixed, duplicated and malformed envelopes', () => {
  const cases = [
    ['````\n' + final() + '\n````', { reason: 'malformed-envelope', text: '' }],
    ['前面还有说明。\n' + final(), { reason: 'malformed-envelope', text: '' }],
    [final() + '\n后面还有说明。', { reason: 'malformed-envelope', text: '' }],
    [final() + final(), { reason: 'nested-envelope', text: '' }],
    ['<dsh-voiceover kind="analysis">x</dsh-voiceover>', { reason: 'malformed-envelope', text: '' }],
    ['<dsh-voiceover kind="final">unterminated', { reason: 'malformed-envelope', text: '' }],
    [wrap('final', '  \u200b  '), { reason: 'empty-envelope', text: '' }],
    [wrap('final', '<dsh-voiceover kind="final">inner</dsh-voiceover>'), { reason: 'nested-envelope', text: '' }],
    [wrap('final', '... !!!'), { reason: 'empty-envelope', text: '' }],
  ]
  for (const [raw, expected] of cases) {
    const decision = sanitizeModelOutput(raw, {})
    assert.equal(decision.ok, false, raw)
    assert.equal(decision.kind, null, raw)
    assert.equal(decision.reason, expected.reason, raw)
    assert.equal(decision.text, '', raw)
  }
})

test('empty provider output is classified separately from an empty envelope', () => {
  for (const raw of ['', '   \r\n', '\u200b', null, undefined, 42]) {
    assert.equal(sanitizeModelOutput(raw, {}).reason, 'empty-output')
  }
})

test('tool-call shape and envelope kind must agree', () => {
  assert.equal(sanitizeModelOutput(narration(), {}).reason, 'narration-without-action')
  assert.equal(sanitizeModelOutput(final(), action).reason, 'final-with-action')
  assert.equal(sanitizeModelOutput(final(), { hasToolCalls: false }).ok, true)
})

test('narration must stay short, single-line and plain text', () => {
  assert.equal(sanitizeModelOutput(narration(NARRATION + '\n第二行'), action).reason, 'narration-multiline')
  assert.equal(sanitizeModelOutput(narration(NARRATION + '\r\n第二行'), action).reason, 'narration-multiline')
  assert.equal(sanitizeModelOutput(narration('好'.repeat(301)), action).reason, 'narration-too-long')
  for (const body of ['# 标题', '- 条目', '1. 条目', '> 引用', '| 表格 |', '单行 ```代码围栏```', '前文 ~~~ 后缀']) {
    assert.equal(sanitizeModelOutput(narration(body), action).reason, 'narration-formatted', body)
  }
})

test('suspicious material inside either envelope is rejected by strong markup or the second-line check', () => {
  assert.equal(sanitizeModelOutput(final('正常说明 </think> 后面是内部内容'), {}).reason, 'leaked-content')
  assert.equal(sanitizeModelOutput(final('正常说明 <commentary>内部内容</commentary>'), {}).reason, 'leaked-content')
  assert.equal(sanitizeModelOutput(narration('正常说明 <|channel|> private'), action).reason, 'leaked-content')
  assert.equal(sanitizeModelOutput(final('plain body'), { isLeaked: () => true }).reason, 'leaked-content')
  assert.equal(sanitizeModelOutput(final('plain body'), { isLeaked: () => { throw new Error('uncertain') } }).reason, 'leaked-content')
  assert.equal(sanitizeModelOutput(final('示例：\n```text\n</think>\n```'), {}).ok, true)
})

test('buffered sanitizer replaces all visible deltas with one validated text block and preserves other channels', () => {
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text: 'private reasoning stays hidden' },
    { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'private reasoning stays hidden' } },
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 1, text: 'raw unverified draft </think>' },
    { type: 'block-end', index: 1, block: { type: 'text', text: narration() } },
    { type: 'block-start', index: 2, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 2, id: 'call-1', name: 'read', argumentsDelta: '{"path":"README.md"}' },
    { type: 'block-end', index: 2, block: { type: 'tool-call', id: 'call-1', name: 'read', arguments: { path: 'README.md' } } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: 'tool-calls' },
  ]
  const result = sanitizeBufferedChunks(chunks)
  assert.equal(result.ok, true)
  assert.equal(result.kind, 'narration')
  assert.equal(result.reason, 'ok')
  assert.equal(result.text, NARRATION)
  assert.equal(result.hasToolCalls, true)
  assert.equal(result.originalChars, narration().length)
  assert.deepEqual(result.chunks.map(chunk => chunk.type === 'block-end' ? `end:${chunk.block.type}` : chunk.type), [
    'block-start', 'reasoning-delta', 'end:reasoning',
    'block-start', 'text-delta', 'end:text',
    'block-start', 'tool-call-delta', 'end:tool-call', 'usage', 'finish',
  ])
  assert.equal(result.chunks[1].text, 'private reasoning stays hidden')
  assert.equal(result.chunks[4].text, NARRATION)
  assert.equal(result.chunks[5].block.text, NARRATION)
  assert.equal(JSON.stringify(result.chunks.filter(item => item.block?.type === 'text' || item.type === 'text-delta')).includes('raw unverified'), false)
})

test('invalid stream removes every visible text chunk but keeps reasoning, tool calls, usage and finish', () => {
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text: 'hidden thought' },
    ...rawChunks('raw progress to withhold'),
    { type: 'block-start', index: 1, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 1, id: 'call-2', name: 'bash', argumentsDelta: '{}' },
    { type: 'finish', reason: 'tool-calls' },
  ]
  const result = sanitizeBufferedChunks(chunks)
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'missing-envelope')
  assert.equal(result.text, '')
  assert.equal(result.hasToolCalls, true)
  assert.equal(result.chunks.some(chunk => chunk.type === 'text-delta' || chunk.block?.type === 'text'), false)
  assert.equal(result.chunks.some(chunk => chunk.type === 'reasoning-delta'), true)
  assert.equal(result.chunks.some(chunk => chunk.type === 'tool-call-delta'), true)
  assert.equal(result.chunks.some(chunk => chunk.type === 'finish'), true)
  assert.equal(JSON.stringify(result.chunks).includes('raw progress to withhold'), false)
})

test('a clean authoritative block-end overrides suspicious deltas and missing block-start is synthesized', () => {
  const clean = sanitizeBufferedChunks([
    { type: 'text-delta', index: 4, text: '</think> raw draft' },
    { type: 'block-end', index: 4, block: { type: 'text', text: final() } },
  ])
  assert.equal(clean.ok, true)
  assert.equal(clean.kind, 'final')
  assert.equal(clean.chunks.filter(chunk => chunk.type === 'block-start').length, 1)
  assert.deepEqual(clean.chunks.map(chunk => chunk.type), ['block-start', 'text-delta', 'block-end'])
  assert.equal(clean.chunks[0].index, 4)
  assert.equal(clean.chunks[1].text, FINAL)
})

test('a final envelope accompanied by a tool call is withheld rather than shown', () => {
  const result = sanitizeBufferedChunks([
    ...rawChunks(final()),
    { type: 'tool-call-delta', index: 5, id: 'c', name: 'read', argumentsDelta: '{}' },
  ])
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'final-with-action')
  assert.equal(result.chunks.some(chunk => chunk.block?.type === 'text' || chunk.type === 'text-delta'), false)
  assert.equal(result.chunks.some(chunk => chunk.type === 'tool-call-delta'), true)
})

test('request classification matches only main agent-loop GenerateOptions', () => {
  const valid = requestOptions()
  assert.equal(isVoiceoverModelRequest(valid), true)
  assert.equal(isVoiceoverModelRequest(requestOptions({ purpose: 'session-title' })), false)
  assert.equal(isVoiceoverModelRequest(requestOptions({ sessionId: '' })), false)
  assert.equal(isVoiceoverModelRequest(requestOptions({ signal: null })), false)
  assert.equal(isVoiceoverModelRequest(requestOptions({ toolHistory: undefined })), true)
  const inherited = Object.create({ toolHistory: [] })
  inherited.purpose = undefined
  inherited.sessionId = 's'
  inherited.signal = new AbortController().signal
  assert.equal(isVoiceoverModelRequest(inherited), false)
  assert.equal(isVoiceoverModelRequest(null), false)
})

test('middleware passes through when narration is disabled or the request is auxiliary', async () => {
  const upstream = rawChunks('raw passthrough')
  const enabled = createOutputProtocol({ runtime: makeRuntime({ settings: { narration: false } }) })
  assert.deepEqual(await collect(enabled.onModelStream(requestOptions(), () => upstream)), upstream)
  const normal = createOutputProtocol({ runtime: makeRuntime() })
  assert.deepEqual(await collect(normal.onModelStream(requestOptions({ purpose: 'session-title' }), () => upstream)), upstream)
})

test('middleware emits sanitized chunks and hands only a reason code to the request guard', async () => {
  const options = requestOptions()
  const logger = makeLogger()
  const protocol = createOutputProtocol({ runtime: makeRuntime(), logger })
  const accepted = await collect(protocol.onModelStream(options, () => [rawChunks(final())[0], rawChunks(final())[1], rawChunks(final())[2], rawChunks(final())[3]]))
  assert.equal(accepted[1].text, FINAL)
  assert.equal(protocol.takeViolation(options.signal), undefined)

  const rejected = await collect(protocol.onModelStream(options, () => rawChunks(`secret raw draft ${'x'.repeat(20)}`)))
  assert.equal(rejected.some(chunk => chunk.type === 'text-delta'), false)
  assert.equal(rejected.some(chunk => chunk.type === 'finish'), true)
  assert.deepEqual(protocol.takeViolation(options.signal), { reason: 'missing-envelope' })
  assert.equal(protocol.takeViolation(options.signal), undefined)
})

test('an auxiliary call on the same signal cannot erase a pending main-request violation', async () => {
  const options = requestOptions()
  const protocol = createOutputProtocol({ runtime: makeRuntime() })
  await collect(protocol.onModelStream(options, () => rawChunks()))
  const aux = await collect(protocol.onModelStream({ ...options, purpose: 'session-title' }, () => rawChunks('title')))
  assert.equal(aux.find(chunk => chunk.type === 'text-delta').text, 'title')
  assert.deepEqual(protocol.takeViolation(options.signal), { reason: 'missing-envelope' })
  await collect(protocol.onModelStream(options, () => rawChunks(final())))
  assert.equal(protocol.takeViolation(options.signal), undefined)
})

test('unexpected sanitizer failure withholds visible text, preserves hidden channels and reports a reason', async () => {
  const options = requestOptions()
  const logger = makeLogger()
  const protocol = createOutputProtocol({ runtime: makeRuntime(), logger })
  const poisoned = [
    { type: 'reasoning-delta', index: 0, text: 'hidden stays' },
    { type: 'block-end', index: Symbol('broken'), block: { type: 'text', text: 'must not escape' } },
    { type: 'text-delta', index: 0, text: 'also must not escape' },
    { type: 'finish', reason: 'stop' },
  ]
  const output = await collect(protocol.onModelStream(options, () => poisoned))
  assert.equal(output.some(chunk => chunk.type === 'text-delta' || chunk.block?.type === 'text'), false)
  assert.equal(output.some(chunk => chunk.type === 'reasoning-delta'), true)
  assert.equal(output.some(chunk => chunk.type === 'finish'), true)
  assert.deepEqual(protocol.takeViolation(options.signal), { reason: 'internal-protocol-error' })
  assert.equal(logger.warnings.length, 1)
  assert.match(logger.warnings[0], /output protocol failed; withholding visible text/)
})

test('armed fallback replaces the next main stream completely without calling upstream', async () => {
  const options = requestOptions()
  const protocol = createOutputProtocol({ runtime: makeRuntime() })
  assert.equal(protocol.armFallback(options.signal), true)
  let upstreamCalls = 0
  const output = await collect(protocol.onModelStream(options, () => {
    upstreamCalls += 1
    return rawChunks(final())
  }))
  assert.equal(upstreamCalls, 0)
  assert.deepEqual(output, createSafeFallbackChunks(SAFE_OUTPUT_FALLBACK))
  assert.deepEqual(output.map(chunk => chunk.type), ['block-start', 'text-delta', 'block-end', 'finish'])
  assert.equal(output[1].text, SAFE_OUTPUT_FALLBACK)
  assert.equal(output[2].block.text, SAFE_OUTPUT_FALLBACK)
  assert.match(output[1].text, /原始草稿已隐藏/)
  assert.match(output[1].text, /The raw draft was withheld/)
  assert.deepEqual(output[3].reason, { kind: 'stop' })
  assert.equal(protocol.takeViolation(options.signal), undefined)
})

test('an armed fallback ignores auxiliary calls and is consumed exactly once', async () => {
  const options = requestOptions()
  const protocol = createOutputProtocol({ runtime: makeRuntime() })
  assert.equal(protocol.armFallback(options.signal), true)
  const auxiliary = await collect(protocol.onModelStream({ ...options, purpose: 'session-title' }, () => rawChunks('辅助标题')))
  assert.equal(auxiliary.find(chunk => chunk.type === 'text-delta').text, '辅助标题')
  let upstreamCalls = 0
  const fallback = await collect(protocol.onModelStream(options, () => {
    upstreamCalls += 1
    return rawChunks(final())
  }))
  assert.equal(upstreamCalls, 0)
  assert.equal(fallback.find(chunk => chunk.type === 'text-delta').text, SAFE_OUTPUT_FALLBACK)
  const normal = await collect(protocol.onModelStream(options, () => {
    upstreamCalls += 1
    return rawChunks(final())
  }))
  assert.equal(upstreamCalls, 1)
  assert.equal(normal.find(chunk => chunk.type === 'text-delta').text, FINAL)
})

test('the fallback protocol validates signals and supports deterministic custom wording', async () => {
  const protocol = createOutputProtocol({ runtime: makeRuntime(), fallbackText: '固定降级说明。' })
  for (const invalid of [undefined, null, 'signal', 42]) assert.equal(protocol.armFallback(invalid), false)
  const options = requestOptions()
  assert.equal(protocol.armFallback(options.signal), true)
  const output = await collect(protocol.onModelStream(options, () => { throw new Error('upstream must not be called') }))
  assert.deepEqual(output, createSafeFallbackChunks('固定降级说明。'))
})
