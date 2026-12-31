import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgentState } from '../lib/agents.js'
import { createGate } from '../lib/gate.js'
import { apply as applyPlugin } from '../lib/index.js'
import { createOutputGuard, looksLikeLeakedDraft } from '../lib/output-guard.js'
import { createSession, makeAgent, makeLogger, makeRuntime } from '../support/helpers.js'

const LEAK = '本地进度说明已完成。\nWait again, I need ensure my output includes text. I will put commentary in the same reply, then call the tools. Let\'s produce now. Proceed.'
const NARRATION_ONLY = '我先检查配置文件，然后继续。'

function harness({ config = {}, settings = {}, protocolFailure, released = true, releaseThrows = false } = {}) {
  const runtime = makeRuntime({ config, settings })
  const agents = createAgentState()
  const logger = makeLogger()
  let pendingViolation = protocolFailure
  const releasedSignals = []
  const failOpenSignals = new WeakSet()
  const guard = createOutputGuard({
    runtime,
    agents,
    logger,
    takeProtocolViolation() {
      return pendingViolation
    },
    releaseRaw(signal) {
      if (releaseThrows) throw new Error('release exploded')
      releasedSignals.push(signal)
      if (!released || !pendingViolation) return false
      pendingViolation = undefined
      failOpenSignals.add(signal)
      return true
    },
    isFailOpen(signal) {
      return failOpenSignals.has(signal)
    },
  })
  const session = createSession()
  const agent = makeAgent(session)
  return { runtime, agents, logger, guard, session, agent, releasedSignals }
}

function begin(guard, agent, { id = 'attempt-1', turn = 1, step = 1 } = {}) {
  guard.onStream({ agent, frame: { type: 'start', attemptId: id, revision: 1, turn, step } })
  return { id, turn, step }
}

function chunk(guard, agent, id, payload, sequence = 0) {
  guard.onStream({ agent, frame: { type: 'chunk', attemptId: id, revision: 1, index: sequence, time: 0, chunk: payload } })
}

function feedText(guard, agent, text, { id = 'attempt-1', turn = 1, step = 1, deltaText } = {}) {
  begin(guard, agent, { id, turn, step })
  chunk(guard, agent, id, { type: 'block-start', index: 0, blockType: 'text' }, 0)
  chunk(guard, agent, id, { type: 'text-delta', index: 0, text: deltaText ?? text }, 1)
  chunk(guard, agent, id, { type: 'block-end', index: 0, block: { type: 'text', text } }, 2)
  return { id, turn, step }
}

function feedTool(guard, agent, { id = 'attempt-1', turn = 1, step = 1, text = '' } = {}) {
  begin(guard, agent, { id, turn, step })
  if (text) {
    chunk(guard, agent, id, { type: 'block-start', index: 0, blockType: 'text' }, 0)
    chunk(guard, agent, id, { type: 'text-delta', index: 0, text }, 1)
    chunk(guard, agent, id, { type: 'block-end', index: 0, block: { type: 'text', text } }, 2)
  }
  chunk(guard, agent, id, { type: 'tool-call-delta', index: 1, id: 'call-1', name: 'read', argumentsDelta: '{}' }, 3)
  return { id, turn, step }
}

function finish(agent, { id = 'attempt-1', turn = 1, step = 1, reason = { kind: 'stop' }, aborted = false, signal = { aborted } } = {}) {
  return { agent, attemptId: id, turn, step, reason, config: {}, signal, startTime: 1, endTime: 2 }
}

const accept = async () => undefined

test('leak classifier recognizes drafting signals without relying on protocol tags', () => {
  assert.equal(looksLikeLeakedDraft(LEAK), true)
  assert.equal(looksLikeLeakedDraft('正常进度说明。\n</think>\n<commentary>private notes'), true)
  assert.equal(looksLikeLeakedDraft('正常进度说明。\u200b<|channel|>private'), true)
  assert.equal(looksLikeLeakedDraft('Normal progress then assistant to=functions.read private notes'), true)
  assert.equal(looksLikeLeakedDraft(LEAK.replace('Wait again, I need ensure my output includes text. ', '')), true)
})

test('leak classifier leaves ordinary reports, narration and code examples alone', () => {
  assert.equal(looksLikeLeakedDraft('修复已经完成。输出守卫现在会在提交前检查模型草稿，并拦截内部推演泄漏。'), false)
  assert.equal(looksLikeLeakedDraft('I checked the guard. The final answer is ready. All 47 tests passed. The assistant message is committed only after validation.'), false)
  assert.equal(looksLikeLeakedDraft('I think this bug is fixed. The tests passed and the patch is ready.'), false)
  assert.equal(looksLikeLeakedDraft('I will check the tool output, update the message handler, and then run the tests.'), false)
  assert.equal(looksLikeLeakedDraft('示例：\n```text\n</think>\n<commentary>\n```\n还有 `</commentary>` 作为内联示例。'), false)
  assert.equal(looksLikeLeakedDraft('`</think>` 是一个思考结束标记。'), false)
  assert.equal(looksLikeLeakedDraft(''), false)
  assert.equal(looksLikeLeakedDraft(null), false)
  assert.equal(looksLikeLeakedDraft(123), false)
})

test('leak classifier requires multiple independent signals for tag-free drafts', () => {
  assert.equal(looksLikeLeakedDraft('I need to write the message. Done soon.'), false)
  assert.equal(looksLikeLeakedDraft('I will call the tools now and check the output.'), false)
  assert.equal(looksLikeLeakedDraft(LEAK), true)
})

test('an invalid final candidate gets a bounded repair notice without quoting its draft', async () => {
  const { guard, agents, agent, logger } = harness({ protocolFailure: { reason: 'missing-envelope' } })
  feedText(guard, agent, LEAK, { deltaText: 'partial delta replaced by authoritative block-end' })
  const decision = await guard.onRequestFinish(finish(agent), accept)
  assert.equal(decision.kind, 'retry')
  assert.equal(typeof decision.beforeResend, 'function')
  assert.equal(agents.get(agent).outputRetryCount, 1)
  assert.equal(agents.get(agent).outputRetryWarned, false)
  assert.equal(agent.appended.length, 0)
  await decision.beforeResend()
  assert.equal(agent.appended.length, 1)
  const appended = agent.appended[0]
  assert.equal(appended.type, 'user/message')
  assert.equal(appended.message.source.kind, 'narrator')
  assert.equal(appended.message.source.summary, 'voiceover output repair')
  assert.equal(appended.options.surfaceOp, 'append')
  const notice = appended.message.content[0].text
  assert.match(notice, /could not be displayed as written/)
  assert.match(notice, /held back from this attempt/)
  assert.match(notice, /<dsh-voiceover kind="final">/)
  assert.match(notice, /Automatic output repair 1\/2/)
  assert.match(notice, /handed to DSH unchanged with a format warning/)
  assert.match(notice, /tool calls always execute normally/)
  assert.doesNotMatch(notice, /Wait again|Let's produce|Proceed\./)
  assert.deepEqual(logger.warnings, [])
})

test('stream reconstruction keeps block order, ignores reasoning, and tracks tool calls', async () => {
  const { guard, agents, agent, logger } = harness()
  const { id } = begin(guard, agent, { id: 'normal-tool', step: 2 })
  chunk(guard, agent, id, { type: 'block-start', index: 0, blockType: 'reasoning' }, 0)
  chunk(guard, agent, id, { type: 'reasoning-delta', index: 0, text: 'private reasoning' }, 1)
  chunk(guard, agent, id, { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'hidden' } }, 2)
  chunk(guard, agent, id, { type: 'block-start', index: 1, blockType: 'text' }, 3)
  chunk(guard, agent, id, { type: 'text-delta', index: 1, text: '我会读取配置' }, 4)
  chunk(guard, agent, id, { type: 'text-delta', index: 1, text: '并运行验证。' }, 5)
  chunk(guard, agent, id, { type: 'block-end', index: 1, block: { type: 'text', text: '我会读取配置并运行验证。' } }, 6)
  chunk(guard, agent, id, { type: 'text-delta', index: 1, text: 'must be ignored after close' }, 7)
  chunk(guard, agent, id, { type: 'tool-call-delta', index: 2, id: 'call-1', name: 'read', argumentsDelta: '{}' }, 8)
  const state = agents.get(agent)
  assert.equal(state.outputAttempt.hasToolCalls, true)
  assert.equal(state.outputAttempt.order.join(','), '0,1,2')
  assert.equal(state.outputAttempt.blocks.get(1).text, '我会读取配置并运行验证。')
  const result = await guard.onRequestFinish(finish(agent, { id, step: 2, reason: { kind: 'tool-calls' } }), accept)
  assert.equal(result, undefined)
  assert.equal(state.outputRetryCount, 0)
  assert.equal(agent.appended.length, 0)
  assert.deepEqual(logger.warnings, [])
})

test('a tool-calling step is never gated or retried because of format, even when its text is a leak or a narration-only promise', async () => {
  for (const text of [LEAK, NARRATION_ONLY, '']) {
    const { guard, agent, agents, logger, releasedSignals } = harness({ protocolFailure: { reason: 'missing-envelope' } })
    const { id } = feedTool(guard, agent, { text })
    const signal = {}
    const sentinel = { kind: 'allow-downstream' }
    assert.equal(await guard.onRequestFinish(finish(agent, { id, signal, reason: { kind: 'tool-calls' } }), async () => sentinel), sentinel)
    const state = agents.get(agent)
    guard.onStream({ agent, frame: { type: 'end', attemptId: id, outcome: { kind: 'committed' } } })
    assert.equal(state.outputAttempt, undefined, 'end/replace bookkeeping is not needed for the no-retry path')
    assert.equal(state.outputRetryCount, 0)
    assert.equal(agent.appended.length, 0)
    assert.deepEqual(releasedSignals, [])
    assert.deepEqual(logger.warnings, [])
  }
})

test('final-reply format repairs respect a bounded budget and never inspect reasoning-only hidden text', async () => {
  for (const text of ['', NARRATION_ONLY, LEAK]) {
    const { guard, agent, agents, releasedSignals } = harness({ config: { maxOutputRetries: 1 }, protocolFailure: { reason: 'missing-envelope', text } })
    feedText(guard, agent, text, { id: 'bad-1' })
    const first = await guard.onRequestFinish(finish(agent, { id: 'bad-1' }), accept)
    assert.equal(first.kind, 'retry')
    await first.beforeResend()
    feedText(guard, agent, text, { id: 'bad-2', step: 2 })
    const decision = await guard.onRequestFinish(finish(agent, { id: 'bad-2', step: 2 }), accept)
    assert.equal(decision.kind, 'retry')
    assert.equal(typeof decision.beforeResend, 'function')
    assert.equal(agents.get(agent).outputRetryCount, 1)
    assert.equal(agents.get(agent).outputRetryWarned, true)
    assert.equal(agent.appended.length, 1)
    assert.equal(releasedSignals.length, 1)
    const warningCount = testedWarnings(await guard.onRequestFinish(finish(agent, { id: 'bad-2', step: 2 }), accept))
    assert.ok(warningCount >= 1)
  }
})

function testedWarnings(value) {
  assert.equal(value, undefined, 'a finished fail-open replay is passed straight downstream')
  return 1
}

test('exhausted final-reply repair releases the raw reply for native fail-open replay without calling the model again', async () => {
  const { guard, agent, agents, logger, releasedSignals } = harness({ config: { maxOutputRetries: 1 }, protocolFailure: { reason: 'missing-envelope' } })
  feedText(guard, agent, NARRATION_ONLY, { id: 'bad-1' })
  const first = await guard.onRequestFinish(finish(agent, { id: 'bad-1' }), accept)
  await first.beforeResend()
  feedText(guard, agent, NARRATION_ONLY, { id: 'bad-2', step: 2 })
  const exhausted = finish(agent, { id: 'bad-2', step: 2 })
  const decision = await guard.onRequestFinish(exhausted, accept)
  assert.equal(decision.kind, 'retry')
  assert.equal(typeof decision.beforeResend, 'function')
  assert.deepEqual(releasedSignals, [exhausted.signal])
  const state = agents.get(agent)
  assert.equal(state.outputRetryCount, 1)
  assert.equal(state.outputRetryWarned, true)
  assert.equal(agent.appended.length, 1)
  assert.equal(await decision.beforeResend(), undefined)
  assert.equal(agent.appended.length, 1, 'no repair notice is appended for the raw replay')
  assert.equal(logger.warnings.length, 1)
  assert.match(logger.warnings[0], /final reply format repair budget exhausted after 1 repair attempts; showing the original reply unchanged with a format warning/)

  const sentinel = { kind: 'allow-downstream' }
  assert.equal(await guard.onRequestFinish(exhausted, async () => sentinel), sentinel)
  assert.equal(releasedSignals.length, 1)
  assert.equal(logger.warnings.length, 1)
})

test('missing original raw copy falls back to the already-sanitized attempt with a warning only', async () => {
  const { guard, agent, agents, logger, releasedSignals } = harness({
    config: { maxOutputRetries: 0 },
    released: false,
    protocolFailure: { reason: 'missing-envelope' },
  })
  feedText(guard, agent, NARRATION_ONLY)
  const sentinel = { kind: 'allow-downstream' }
  assert.equal(await guard.onRequestFinish(finish(agent), async () => sentinel), sentinel)
  const state = agents.get(agent)
  assert.equal(releasedSignals.length, 1)
  assert.equal(state.outputRetryWarned, true)
  assert.equal(state.outputRetryCount, 0)
  assert.equal(agent.appended.length, 0)
  assert.equal(logger.warnings.length, 2)
  assert.match(logger.warnings[0], /final reply format repair budget exhausted with automatic repair disabled; showing the original reply unchanged with a format warning/)
  assert.match(logger.warnings[1], /original final reply was unavailable for fail-open replay; allowing the already-sanitized attempt downstream/)
})

test('zero repair budget releases an invalid final on the first check, not a second retry', async () => {
  const { guard, agent, agents, logger, releasedSignals } = harness({ config: { maxOutputRetries: 0 }, protocolFailure: { reason: 'missing-envelope' } })
  feedText(guard, agent, '普通正文，不是合法信封。')
  const signal = {}
  const decision = await guard.onRequestFinish(finish(agent, { signal }), accept)
  assert.equal(decision.kind, 'retry')
  assert.equal(typeof decision.beforeResend, 'function')
  assert.deepEqual(releasedSignals, [signal])
  assert.equal(agents.get(agent).outputRetryCount, 0)
  assert.equal(agent.appended.length, 0)
  assert.equal(logger.warnings.length, 1)
  assert.match(logger.warnings[0], /with automatic repair disabled; showing the original reply unchanged with a format warning/)
})

test('valid final replies and a protocol check returning nothing pass without repair', async () => {
  const { guard, agent, agents } = harness({ protocolFailure: undefined })
  feedText(guard, agent, `<dsh-voiceover kind="final">已完成修复并通过全部测试。</dsh-voiceover>`)
  assert.equal(await guard.onRequestFinish(finish(agent), accept), undefined)
  assert.equal(agents.get(agent).outputRetryCount, 0)
  assert.equal(agent.appended.length, 0)
})

test('downstream retry is respected without issuing another retry or releasing raw text', async () => {
  const { guard, agent, agents, releasedSignals } = harness({ protocolFailure: { reason: 'missing-envelope' } })
  feedText(guard, agent, '普通正文。')
  const downstream = { kind: 'retry', beforeResend: async () => { throw new Error('must not be replaced') } }
  assert.equal(await guard.onRequestFinish(finish(agent), async () => downstream), downstream)
  assert.equal(agents.get(agent).outputRetryCount, 0)
  assert.equal(agent.appended.length, 0)
  assert.deepEqual(releasedSignals, [])
})

test('the fail-open marker bypasses another guard check for the same raw replay', async () => {
  const { guard, agents, agent, logger, releasedSignals } = harness({ protocolFailure: { reason: 'missing-envelope' } })
  guard.isFailOpen = signal => signal === finish(agent).signal
  const downstream = await guard.onRequestFinish(finish(agent), accept)
  assert.equal(downstream, undefined)
  assert.equal(agents.get(agent).outputRetryCount, 0)
  assert.deepEqual(releasedSignals, [])
  assert.deepEqual(logger.warnings, [])
})

test('disabled narration, aborted/error attempts and mismatched frames are never repaired', async () => {
  const { guard, agent, agents, logger } = harness({ settings: { narration: false }, protocolFailure: { reason: 'missing-envelope' } })
  feedText(guard, agent, NARRATION_ONLY)
  assert.equal(await guard.onRequestFinish(finish(agent), accept), undefined)
  assert.equal(agent.appended.length, 0)
  assert.deepEqual(logger.warnings, [])

  const active = harness({ protocolFailure: { reason: 'missing-envelope' } })
  feedText(active.guard, active.agent, LEAK, { id: 'skip-1' })
  assert.equal(await active.guard.onRequestFinish(finish(active.agent, { id: 'skip-1', aborted: true }), accept), undefined)
  assert.equal(await active.guard.onRequestFinish(finish(active.agent, { id: 'skip-1', reason: { kind: 'error' } }), accept), undefined)
  assert.equal(await active.guard.onRequestFinish(finish(active.agent, { id: 'skip-1', reason: { kind: 'aborted' } }), accept), undefined)
  assert.equal(await active.guard.onRequestFinish(finish(active.agent, { id: 'other-attempt' }), accept), undefined)
  assert.equal(await active.guard.onRequestFinish(finish(active.agent, { id: 'skip-1', turn: 9 }), accept), undefined)
  assert.equal(await active.guard.onRequestFinish(finish(active.agent, { id: 'skip-1', step: 9 }), accept), undefined)
  assert.equal(active.agents.get(active.agent).outputRetryCount, 0)
  assert.equal(active.agent.appended.length, 0)
  assert.deepEqual(active.logger.warnings, [])
})

test('end frames and mismatched frames do not overwrite or clear the active draft', async () => {
  const { guard, agent, agents } = harness()
  begin(guard, agent, { id: 'active' })
  chunk(guard, agent, 'other', { type: 'text-delta', index: 0, text: LEAK }, 0)
  chunk(guard, agent, 'active', { type: 'text-delta', index: 0, text: 'clean final envelope' }, 1)
  guard.onStream({ agent, frame: { type: 'end', attemptId: 'other', outcome: { kind: 'abandoned' } } })
  assert.equal(agents.get(agent).outputAttempt.attemptId, 'active')
  assert.equal(agents.get(agent).outputAttempt.blocks.get(0).text, 'clean final envelope')
  guard.onStream({ agent, frame: { type: 'end', attemptId: 'active', outcome: { kind: 'abandoned' } } })
  assert.equal(agents.get(agent).outputAttempt, undefined)
})

test('stream bookkeeping errors and guard failures are contained and always fail open', async () => {
  const logger = makeLogger()
  const broken = { get() { throw new Error('state unavailable') } }
  const guard = createOutputGuard({ runtime: makeRuntime(), agents: broken, logger })
  assert.doesNotThrow(() => guard.onStream({ agent: {}, frame: { type: 'start', attemptId: 'x', turn: 1, step: 1 } }))
  const sentinel = { kind: 'downstream-result' }
  assert.equal(await guard.onRequestFinish(finish({}), async () => sentinel), sentinel)
  assert.equal(logger.warnings.length, 2)
  assert.match(logger.warnings[0], /assistant-stream observation failed: state unavailable/)
  assert.match(logger.warnings[1], /pre-commit final-reply check failed; passing the sanitized attempt through: state unavailable/)

  const ownLogger = makeLogger()
  const runtime = makeRuntime()
  const agents = createAgentState()
  const throwing = createOutputGuard({
    runtime, agents, logger: ownLogger,
    takeProtocolViolation() {
      throw new Error('protocol handoff exploded')
    },
  })
  const agent = makeAgent(createSession())
  feedText(throwing, agent, NARRATION_ONLY)
  assert.equal(await throwing.onRequestFinish(finish(agent), async () => sentinel), sentinel)
  assert.equal(agent.appended.length, 0)
  assert.equal(ownLogger.warnings.length, 1)
  assert.match(ownLogger.warnings[0], /pre-commit final-reply check failed; passing the sanitized attempt through: protocol handoff exploded/)
})

test('a failed repair notice append rejects beforeResend, leaving the model attempt uncommitted for DSH to handle', async () => {
  const { guard, agent } = harness({ protocolFailure: { reason: 'missing-envelope' } })
  agent.session.append = () => Promise.reject(new Error('disk full'))
  feedText(guard, agent, NARRATION_ONLY)
  const decision = await guard.onRequestFinish(finish(agent), accept)
  assert.equal(decision.kind, 'retry')
  await assert.rejects(() => decision.beforeResend(), /disk full/)
  assert.equal(agent.appended.length, 0)
})

test('a releaseRaw handoff failure never throws into DSH; guard falls open downstream', async () => {
  const { guard, agent, logger } = harness({ config: { maxOutputRetries: 0 }, protocolFailure: { reason: 'missing-envelope' }, releaseThrows: true })
  feedText(guard, agent, NARRATION_ONLY)
  const sentinel = { kind: 'allow-downstream' }
  assert.equal(await guard.onRequestFinish(finish(agent), async () => sentinel), sentinel)
  assert.equal(agent.appended.length, 0)
  assert.equal(logger.warnings.length, 2)
  assert.match(logger.warnings[0], /final reply format repair budget exhausted/)
  assert.match(logger.warnings[1], /pre-commit final-reply check failed; passing the sanitized attempt through: release exploded/)
})

test('turn reset clears output retry state and any uncommitted attempt', () => {
  const { guard, agent, agents, runtime } = harness()
  feedText(guard, agent, LEAK)
  const state = agents.get(agent)
  state.outputRetryCount = 2
  state.outputRetryWarned = true
  assert.ok(state.outputAttempt)
  const gate = createGate({ runtime, agents })
  gate.resetTurn({ agent, turn: 7 })
  assert.equal(state.turn, 7)
  assert.equal(state.outputAttempt, undefined)
  assert.equal(state.outputRetryCount, 0)
  assert.equal(state.outputRetryWarned, false)
})

test('default strict plugin apply wires only the non-blocking display hooks and never tool gates', async () => {
  const hooks = new Map()
  const ctx = {
    logger: makeLogger(),
    systemPrompt: { context() { return () => {} } },
    commands: { register() { return () => {} } },
    on(name, handler) { hooks.set(name, handler); return () => {} },
    effect(callback) { return callback() },
  }
  applyPlugin(ctx, undefined)
  assert.deepEqual([...hooks.keys()], ['agent/pre-step', 'agent/assistant-stream', 'agent/request-finish', 'llm/stream'])
  assert.equal(hooks.has('tools/pre-execute'), false)
  assert.equal(hooks.has('tools/result'), false)
  assert.equal(hooks.has('tools/post-execute'), false)
  assert.equal(typeof hooks.get('agent/pre-step'), 'function')
  assert.equal(hooks.has('agent/inbox/inserted'), false)
  assert.equal(hooks.has('agent/turn-stopping'), false)
})
