import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createOutputProtocol,
  isVoiceoverModelRequest,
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
  { type: 'finish', reason: { kind: 'stop' } },
]

// A stream carries both text-delta and the authoritative block-end copy.
// Read the completed visible block once so assertions cannot double-count it.
const visibleTextChunks = chunks => chunks.filter(chunk => chunk?.type === 'block-end' && chunk?.block?.type === 'text')
const allText = chunks => visibleTextChunks(chunks).map(chunk => chunk.block.text).join('\n')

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

test('raw prose from real incident shapes is classified as missing-envelope', () => {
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

test('strong private markup or the secondary heuristic rejects an envelope body as leaked-content', () => {
  assert.equal(sanitizeModelOutput(final('正常说明 </think> 后面是内部内容'), {}).reason, 'leaked-content')
  assert.equal(sanitizeModelOutput(final('正常说明 <commentary>内部内容</commentary>'), {}).reason, 'leaked-content')
  assert.equal(sanitizeModelOutput(narration('正常说明 <|channel|> private'), action).reason, 'leaked-content')
  assert.equal(sanitizeModelOutput(final('plain body'), { isLeaked: () => true }).reason, 'leaked-content')
  assert.equal(sanitizeModelOutput(final('plain body'), { isLeaked: () => { throw new Error('uncertain') } }).reason, 'leaked-content')
  assert.equal(sanitizeModelOutput(final('示例：\n```text\n</think>\n```'), {}).ok, true)
})

test('tool step with valid narration displays only the inner line and keeps every tool chunk in order', () => {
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
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
  const result = sanitizeBufferedChunks(chunks)
  assert.equal(result.ok, true)
  assert.equal(result.kind, 'narration')
  assert.equal(result.reason, 'ok')
  assert.equal(result.text, NARRATION)
  assert.equal(result.display, 'narration')
  assert.equal(result.hasToolCalls, true)
  assert.deepEqual(result.chunks.map(chunk => chunk.type === 'block-end' ? `end:${chunk.block.type}` : chunk.type), [
    'block-start', 'reasoning-delta', 'end:reasoning',
    'block-start', 'text-delta', 'end:text',
    'block-start', 'tool-call-delta', 'end:tool-call', 'usage', 'finish',
  ])
  assert.equal(result.chunks[1].text, 'private reasoning stays hidden')
  assert.equal(allText(result.chunks), NARRATION)
  assert.equal(JSON.stringify(result.chunks).includes('raw unverified'), false)
  assert.equal(result.chunks.at(-1).reason.kind, 'tool-calls')
})

test('tool step with missing, malformed or misplaced narration omits its narration without a placeholder and never blocks tools', () => {
  const variants = [
    'raw private progress that must not be shown',
    narration('格式不对也不影响工具。') + ' trailing',
    final('错误地用了 final。'),
    '',
    narration('x'.repeat(301)),
  ]
  for (const raw of variants) {
    const textChunks = rawChunks(raw).slice(0, 3).map(chunk => ({ ...chunk, index: 1 }))
    const buffered = [
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 0, text: 'hidden thought' },
      ...textChunks,
      { type: 'block-start', index: 7, blockType: 'tool-call' },
      { type: 'tool-call-delta', index: 7, id: 'call-7', name: 'bash', argumentsDelta: '{"command":"echo ok"}' },
      { type: 'block-end', index: 7, block: { type: 'tool-call', id: 'call-7', name: 'bash', arguments: { command: 'echo ok' } } },
      { type: 'finish', reason: { kind: 'tool-calls' }, replayState: { response: { kind: 'deepseek-messages', version: 1, model: 'm' }, blocks: [{ type: 'reasoning', signature: 'sig' }, { type: 'text' }, { type: 'tool-call' }] } },
    ]
    const result = sanitizeBufferedChunks(buffered)
    assert.equal(result.ok, false)
    assert.equal(result.text, '')
    assert.equal(result.display, 'omitted-tool')
    assert.equal(result.hasToolCalls, true)
    assert.equal(result.reason === 'ok', false)
    assert.equal(allText(result.chunks), '')
    assert.equal(result.chunks.some(chunk => chunk.type === 'reasoning-delta'), true)
    assert.equal(result.chunks.filter(chunk => chunk.type === 'tool-call-delta').length, 1)
    assert.equal(result.chunks.some(chunk => chunk.block?.type === 'tool-call'), true)
    assert.equal(JSON.stringify(result.chunks).includes('raw private progress'), false)
    assert.equal(JSON.stringify(result.chunks).includes('错误地用了'), false)
    assert.deepEqual(result.chunks.map(chunk => chunk.type === 'block-end' ? `end:${chunk.block.type}` : chunk.type), [
      'block-start', 'reasoning-delta',
      'block-start', 'tool-call-delta', 'end:tool-call', 'finish',
    ])
    const finish = result.chunks.at(-1)
    assert.deepEqual(finish.replayState.blocks, [{ type: 'reasoning', signature: 'sig' }, { type: 'tool-call' }])
    assert.equal(result.chunks.filter(chunk => chunk.type === 'text-delta').length, 0, 'no synthetic text delta')
    assert.equal(result.chunks.filter(chunk => chunk.type === 'block-end' && chunk.block?.type === 'text').length, 0, 'no synthetic text block')
    assert.equal(result.chunks.filter(chunk => chunk.type === 'block-start' && chunk.blockType === 'text').length, 0, 'no synthetic text start')
  }
})

test('tool-call-only replies omit narration and keep replay metadata aligned without inserting text', () => {
  const result = sanitizeBufferedChunks([
    { type: 'block-start', index: 3, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 3, id: 't', name: 'get_goal', argumentsDelta: '{}' },
    { type: 'finish', reason: { kind: 'tool-calls' }, replayState: { response: { kind: 'deepseek-messages', version: 1, model: 'm' }, blocks: [{ type: 'tool-call' }] } },
  ])
  assert.equal(result.display, 'omitted-tool')
  assert.equal(result.reason, 'empty-output')
  assert.equal(allText(result.chunks), '')
  assert.deepEqual(result.chunks.at(-1).replayState.blocks, [{ type: 'tool-call' }])
  assert.equal(result.chunks.some(chunk => chunk.type === 'text-delta'), false)
  assert.equal(result.chunks.some(chunk => chunk.type === 'block-end' && chunk.block?.type === 'text'), false)
  assert.deepEqual(result.chunks.map(chunk => chunk.type), ['block-start', 'tool-call-delta', 'finish'])
  assert.equal(result.chunks.find(chunk => chunk.type === 'tool-call-delta').index, 3)
})

test('unknown or mismatched replay metadata is dropped rather than left describing the wrong blocks', () => {
  for (const replayState of [
    { response: { kind: 'other', version: 1 }, blocks: [{ type: 'text' }, { type: 'tool-call' }] },
    { response: { kind: 'deepseek-messages', version: 2 }, blocks: [{ type: 'text' }, { type: 'tool-call' }] },
    { response: { kind: 'deepseek-messages', version: 1 }, blocks: [{ type: 'text' }] },
    { response: { kind: 'deepseek-messages', version: 1 }, blocks: [{ type: 'tool-call' }, { type: 'text' }] },
    null,
  ]) {
    const result = sanitizeBufferedChunks([
      ...rawChunks('unwrapped'),
      { type: 'tool-call-delta', index: 2, id: 't', name: 'get_goal', argumentsDelta: '{}' },
      { type: 'finish', reason: { kind: 'tool-calls' }, replayState },
    ])
    assert.equal(result.chunks.at(-1).replayState, undefined)
    assert.equal(result.chunks.some(chunk => chunk.type === 'tool-call-delta'), true)
  }
})

test('a clean authoritative final block-end overrides suspicious deltas and a missing block-start is synthesized', () => {
  const clean = sanitizeBufferedChunks([
    { type: 'text-delta', index: 4, text: '</think> raw draft' },
    { type: 'block-end', index: 4, block: { type: 'text', text: final() } },
  ])
  assert.equal(clean.ok, true)
  assert.equal(clean.kind, 'final')
  assert.equal(clean.display, 'final')
  assert.equal(clean.text, FINAL)
  assert.equal(clean.chunks.filter(chunk => chunk.type === 'block-start').length, 1)
  assert.deepEqual(clean.chunks.map(chunk => chunk.type), ['block-start', 'text-delta', 'block-end'])
  assert.equal(clean.chunks[0].index, 4)
  assert.equal(clean.chunks[1].text, FINAL)
  assert.equal(allText(clean.chunks), FINAL)
})

test('invalid final candidates withhold visible text only for this attempt while preserving hidden channels', () => {
  const raw = rawChunks('RAW_PRIVATE_FINAL_SENTINEL')
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text: 'hidden' },
    ...raw,
  ]
  const result = sanitizeBufferedChunks(chunks)
  assert.equal(result.ok, false)
  assert.equal(result.display, 'withheld-final')
  assert.equal(result.kind, null)
  assert.equal(result.text, '')
  assert.equal(result.hasToolCalls, false)
  assert.equal(allText(result.chunks).length, 0)
  assert.equal(result.chunks.some(chunk => chunk.type === 'reasoning-delta'), true)
  assert.equal(JSON.stringify(result.chunks).includes('RAW_PRIVATE_FINAL_SENTINEL'), false)
  assert.equal(JSON.stringify(chunks).includes('RAW_PRIVATE_FINAL_SENTINEL'), true, 'input buffer remains the source for fail-open replay')
})

test('a valid formatted final keeps a single text block and its matching DeepSeek replay metadata', () => {
  const body = '## 修复结果\n\n- 已完成\n\n```js\nconst n = 1\n```'
  const result = sanitizeBufferedChunks([
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text: 'private' },
    { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'private' } },
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 1, text: 'draft' },
    { type: 'block-end', index: 1, block: { type: 'text', text: final(body) } },
    { type: 'finish', reason: { kind: 'stop' }, replayState: { response: { kind: 'deepseek-messages', version: 1, model: 'm' }, blocks: [{ type: 'reasoning', signature: 'sig' }, { type: 'text' }] } },
  ])
  assert.equal(result.ok, true)
  assert.equal(allText(result.chunks), body)
  assert.equal(result.chunks.filter(chunk => chunk.type === 'block-end').length, 2)
  assert.deepEqual(result.chunks.at(-1).replayState.blocks, [{ type: 'reasoning', signature: 'sig' }, { type: 'text' }])
})

test('multiple final text blocks collapse into a clean one and drop now-mismatched replay metadata', () => {
  const result = sanitizeBufferedChunks([
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'part one' },
    { type: 'block-end', index: 0, block: { type: 'text', text: 'part one' } },
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 1, text: 'part two' },
    { type: 'block-end', index: 1, block: { type: 'text', text: `${final().slice(0, -16)}${'part two'}</dsh-voiceover>`.replace('part two', 'part two') } },
    { type: 'finish', reason: { kind: 'stop' }, replayState: { response: { kind: 'deepseek-messages', version: 1, model: 'm' }, blocks: [{ type: 'text' }, { type: 'text' }] } },
  ])
  // The two blocks concatenate with a newline; only the complete combined envelope is valid.
  assert.equal(result.display, 'withheld-final')
  assert.equal(allText(result.chunks).length, 0)
  assert.equal(result.chunks.at(-1).replayState, undefined)

  const valid = sanitizeBufferedChunks([
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '<dsh-voiceover kind="final">part one' },
    { type: 'block-end', index: 0, block: { type: 'text', text: '<dsh-voiceover kind="final">part one' } },
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 1, text: 'part two</dsh-voiceover>' },
    { type: 'block-end', index: 1, block: { type: 'text', text: 'part two</dsh-voiceover>' } },
    { type: 'finish', reason: { kind: 'stop' }, replayState: { response: { kind: 'deepseek-messages', version: 1, model: 'm' }, blocks: [{ type: 'text' }, { type: 'text' }] } },
  ])
  assert.equal(valid.ok, true, valid.reason)
  assert.equal(valid.display, 'final')
  assert.equal(valid.text, 'part one\npart two')
  assert.equal(allText(valid.chunks), 'part one\npart two')
  assert.equal(valid.chunks.at(-1).replayState, undefined)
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

test('middleware passes through intact when narration is disabled or the request is auxiliary', async () => {
  const upstream = rawChunks('raw passthrough')
  const enabled = createOutputProtocol({ runtime: makeRuntime({ settings: { narration: false } }) })
  assert.deepEqual(await collect(enabled.onModelStream(requestOptions(), () => upstream)), upstream)
  const normal = createOutputProtocol({ runtime: makeRuntime() })
  assert.deepEqual(await collect(normal.onModelStream(requestOptions({ purpose: 'session-title' }), () => upstream)), upstream)
})

test('tool-calling response omits invalid narration without a placeholder and leaves no violation for final-repair guard', async () => {
  const options = requestOptions()
  const logger = makeLogger()
  const protocol = createOutputProtocol({ runtime: makeRuntime(), logger })
  const raw = [
    ...rawChunks('raw unwrapped main-model progress'),
    { type: 'tool-call-delta', index: 1, id: 'call-1', name: 'get_goal', argumentsDelta: '{}' },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
  const output = await collect(protocol.onModelStream(options, () => raw))
  assert.equal(allText(output), '')
  assert.equal(output.some(chunk => chunk.type === 'text-delta'), false)
  assert.equal(output.some(chunk => chunk.type === 'block-end' && chunk.block?.type === 'text'), false)
  assert.equal(JSON.stringify(output).includes('正在调用工具'), false)
  assert.equal(output.some(chunk => chunk.type === 'tool-call-delta'), true)
  assert.equal(JSON.stringify(output).includes('raw unwrapped main-model progress'), false)
  assert.equal(protocol.takeViolation(options.signal), undefined)
  assert.deepEqual(logger.warnings, [])
})

test('valid final projects clean inner body and exposes no violation', async () => {
  const options = requestOptions()
  const protocol = createOutputProtocol({ runtime: makeRuntime() })
  const output = await collect(protocol.onModelStream(options, () => rawChunks(final())))
  assert.equal(allText(output), FINAL)
  assert.equal(output.at(-1).reason.kind, 'stop')
  assert.equal(protocol.takeViolation(options.signal), undefined)
})

test('invalid final withholds raw text, records only a reason, then replays the untouched chunks without calling upstream', async () => {
  const options = requestOptions()
  const logger = makeLogger()
  const protocol = createOutputProtocol({ runtime: makeRuntime(), logger })
  const raw = rawChunks('RAW_PRIVATE_FINAL_SENTINEL not wrapped')
  const rejected = await collect(protocol.onModelStream(options, () => raw))
  assert.equal(allText(rejected).length, 0)
  assert.equal(JSON.stringify(rejected).includes('RAW_PRIVATE_FINAL_SENTINEL'), false)
  assert.equal(protocol.takeViolation(options.signal).reason, 'missing-envelope')
  assert.equal(protocol.takeViolation(options.signal).reason, 'missing-envelope', 'guard may inspect again without consuming the pending reply')
  assert.equal(JSON.stringify(logger.warnings), '[]')

  assert.equal(protocol.releaseRaw(options.signal), true)
  assert.equal(protocol.isFailOpen(options.signal), true)
  assert.equal(protocol.isFailOpen(options.signal), true, 'fail-open marker stays active for the complete original replay')
  let upstreamCalls = 0
  const replayed = await collect(protocol.onModelStream(options, () => {
    upstreamCalls += 1
    throw new Error('upstream must not be called during the fail-open replay')
  }))
  assert.equal(upstreamCalls, 0)
  assert.deepEqual(replayed, raw)
  assert.equal(allText(replayed), 'RAW_PRIVATE_FINAL_SENTINEL not wrapped')
  assert.equal(protocol.takeViolation(options.signal), undefined)
})

test('an auxiliary call on the same signal cannot erase or release a pending main final', async () => {
  const options = requestOptions()
  const protocol = createOutputProtocol({ runtime: makeRuntime() })
  await collect(protocol.onModelStream(options, () => rawChunks('main invalid')))
  const aux = await collect(protocol.onModelStream({ ...options, purpose: 'session-title' }, () => rawChunks('title')))
  assert.equal(allText(aux), 'title')
  assert.deepEqual(protocol.takeViolation(options.signal), { reason: 'missing-envelope' })
  assert.equal(protocol.releaseRaw(options.signal), true)
  let upstreamCalls = 0
  const replayed = await collect(protocol.onModelStream(options, () => {
    upstreamCalls += 1
    return rawChunks('must not be called')
  }))
  assert.equal(upstreamCalls, 0)
  assert.equal(allText(replayed), 'main invalid')
})

test('releaseRaw and isFailOpen reject invalid signals and a fresh main attempt clears stale pending state', async () => {
  const protocol = createOutputProtocol({ runtime: makeRuntime() })
  for (const invalid of [undefined, null, 'signal', 42]) {
    assert.equal(protocol.releaseRaw(invalid), false)
    assert.equal(protocol.isFailOpen(invalid), false)
    assert.equal(protocol.takeViolation(invalid), undefined)
  }
  const options = requestOptions()
  await collect(protocol.onModelStream(options, () => rawChunks('invalid first')))
  assert.equal(protocol.takeViolation(options.signal).reason, 'missing-envelope')
  await collect(protocol.onModelStream(options, () => rawChunks('<dsh-voiceover kind="final">incomplete second')))
  assert.equal(protocol.takeViolation(options.signal).reason, 'malformed-envelope')
  await collect(protocol.onModelStream(options, () => rawChunks(final())))
  assert.equal(protocol.takeViolation(options.signal), undefined)
})

test('unexpected projection failure fails open: original stream reaches downstream intact and only a warning is logged', async () => {
  const options = requestOptions()
  const logger = makeLogger()
  const protocol = createOutputProtocol({ runtime: makeRuntime(), logger })
  const poisoned = [
    { type: 'reasoning-delta', index: 0, text: 'hidden stays' },
    { type: 'block-end', index: Symbol('broken'), block: { type: 'text', text: 'raw text still passes through on internal failure' } },
    { type: 'text-delta', index: 0, text: 'also passes through' },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  const output = await collect(protocol.onModelStream(options, () => poisoned))
  assert.deepEqual(output, poisoned)
  assert.equal(JSON.stringify(output).includes('raw text still passes through on internal failure'), true)
  assert.equal(protocol.takeViolation(options.signal), undefined)
  assert.equal(logger.warnings.length, 1)
  assert.match(logger.warnings[0], /visible output projection failed; passing the original stream through/)
})

test('upstream stream failures are propagated to DSH untouched, never replaced by a format fallback or retry', async () => {
  const options = requestOptions()
  const protocol = createOutputProtocol({ runtime: makeRuntime() })
  await assert.rejects(() => collect(protocol.onModelStream(options, () => { throw new Error('provider failed') })), /provider failed/)
  assert.equal(protocol.takeViolation(options.signal), undefined)
  assert.equal(protocol.releaseRaw(options.signal), false)
})

test('aborted main stream ends normally with the upstream error, leaving no pending final', async () => {
  const controller = new AbortController()
  const options = requestOptions({ signal: controller.signal })
  const protocol = createOutputProtocol({ runtime: makeRuntime() })
  const raw = rawChunks('partial')
  // onModelStream buffers with for-await, so the provider error escapes before
  // any output is projected. Only iterate the generator once.
  await assert.rejects(async () => {
    await collect(protocol.onModelStream(options, async function* () {
      yield raw[0]
      controller.abort(new Error('cancelled by user'))
      throw controller.signal.reason
    }))
  }, /cancelled by user/)
  assert.equal(protocol.takeViolation(options.signal), undefined)
})
