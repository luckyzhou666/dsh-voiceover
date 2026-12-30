import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgentState } from '../lib/agents.js'
import { createGate } from '../lib/gate.js'
import { apply as applyPlugin } from '../lib/index.js'
import { createOutputGuard, looksLikeLeakedDraft } from '../lib/output-guard.js'
import { createSession, makeAgent, makeLogger, makeRuntime } from '../support/helpers.js'

const LEAK = '本地进度说明已完成。\nWait again, I need ensure my output includes text. I will put commentary in the same reply, then call the tools. Let\'s produce now. Proceed.'
const NARRATION_ONLY = '我先检查配置文件，然后继续。'

function harness({ config = {}, settings = {}, protocolFailure, armFallbackResult = true } = {}) {
  const runtime = makeRuntime({ config, settings })
  const agents = createAgentState()
  const logger = makeLogger()
  let pendingViolation = protocolFailure
  const armedSignals = []
  const guard = createOutputGuard({
    runtime,
    agents,
    logger,
    takeProtocolViolation() {
      const violation = pendingViolation
      pendingViolation = undefined
      return violation
    },
    armFallback(signal) {
      armedSignals.push(signal)
      return armFallbackResult
    },
  })
  const session = createSession()
  const agent = makeAgent(session)
  return { runtime, agents, logger, guard, session, agent, armedSignals }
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

function finish(agent, { id = 'attempt-1', turn = 1, step = 1, reason = { kind: 'stop' }, aborted = false } = {}) {
  return { agent, attemptId: id, turn, step, reason, config: {}, signal: { aborted }, startTime: 1, endTime: 2 }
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

test('leaked visible text is discarded with a bounded retry and corrective notice', async () => {
  const { guard, agents, agent } = harness()
  feedText(guard, agent, LEAK, { deltaText: 'partial draft is replaced by authoritative block-end text' })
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
  assert.match(notice, /private working notes/)
  assert.match(notice, /discarded before it could be saved or shown/)
  assert.match(notice, /Do not quote or continue the discarded draft/)
  assert.match(notice, /Automatic output repair 1\/2/)
  assert.doesNotMatch(notice, /Wait again|Let's produce|Proceed\./)
})

test('stream reconstruction keeps block order, ignores reasoning, and tracks tool calls', async () => {
  const { guard, agents, agent, logger } = harness()
  const { id } = begin(guard, agent, { id: 'normal-tool', step: 2 })
  chunk(guard, agent, id, { type: 'block-start', index: 0, blockType: 'reasoning' }, 0)
  chunk(guard, agent, id, { type: 'reasoning-delta', index: 0, text: '</think> I need my output includes text. Wait again.' }, 1)
  chunk(guard, agent, id, { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'hidden' } }, 2)
  chunk(guard, agent, id, { type: 'block-start', index: 1, blockType: 'text' }, 3)
  chunk(guard, agent, id, { type: 'text-delta', index: 1, text: '我会读取配置' }, 4)
  chunk(guard, agent, id, { type: 'text-delta', index: 1, text: '并运行验证。' }, 5)
  chunk(guard, agent, id, { type: 'block-end', index: 1, block: { type: 'text', text: '我会读取配置并运行验证。' } }, 6)
  chunk(guard, agent, id, { type: 'text-delta', index: 1, text: 'must be ignored after close' }, 7)
  chunk(guard, agent, id, { type: 'block-start', index: 2, blockType: 'tool-call' }, 8)
  chunk(guard, agent, id, { type: 'tool-call-delta', index: 2, id: 'call-1', name: 'read', argumentsDelta: '{}' }, 9)
  const state = agents.get(agent)
  assert.equal(state.outputAttempt.hasToolCalls, true)
  assert.equal(state.outputAttempt.order.join(','), '0,1,2')
  const result = await guard.onRequestFinish(finish(agent, { id, step: 2, reason: { kind: 'tool-calls' } }), accept)
  assert.equal(result, undefined)
  assert.equal(state.outputRetryCount, 0)
  assert.equal(agent.appended.length, 0)
  assert.deepEqual(logger.warnings, [])
})

test('authoritative clean block-end overrides a suspicious delta', async () => {
  const { guard, agent } = harness()
  feedText(guard, agent, '修复已完成，所有测试通过。', { deltaText: LEAK })
  assert.equal(await guard.onRequestFinish(finish(agent), accept), undefined)
  assert.equal(agent.appended.length, 0)
})

test('a retried attempt can succeed on the next clean stream', async () => {
  const { guard, agent, agents } = harness()
  feedText(guard, agent, LEAK, { id: 'draft-1' })
  const first = await guard.onRequestFinish(finish(agent, { id: 'draft-1' }), accept)
  assert.equal(first.kind, 'retry')
  await first.beforeResend()
  const second = begin(guard, agent, { id: 'draft-2' })
  chunk(guard, agent, second.id, { type: 'block-start', index: 0, blockType: 'text' }, 0)
  chunk(guard, agent, second.id, { type: 'tool-call-delta', index: 1, id: 'call-1', name: 'get_goal', argumentsDelta: '{}' }, 1)
  assert.equal(await guard.onRequestFinish(finish(agent, { id: second.id, reason: { kind: 'tool-calls' } }), accept), undefined)
  assert.equal(agents.get(agent).outputRetryCount, 1)
  assert.equal(agent.appended.length, 1)
})

test('narration-only and empty replies are retried with a notice specific to the issue', async () => {
  for (const entry of [
    { text: NARRATION_ONLY, expected: /only process narration/ },
    { text: '', expected: /no user-visible answer/ },
  ]) {
    const { guard, agent } = harness()
    begin(guard, agent)
    if (entry.text) {
      chunk(guard, agent, 'attempt-1', { type: 'text-delta', index: 0, text: entry.text }, 0)
    }
    const decision = await guard.onRequestFinish(finish(agent), accept)
    assert.equal(decision.kind, 'retry')
    await decision.beforeResend()
    const notice = agent.appended[0].message.content[0].text
    assert.match(notice, entry.expected)
    assert.match(notice, /Never send narration alone/)
    assert.match(notice, /Automatic output repair 1\/2/)
  }
})

test('leaked notes switch to a deterministic safe fallback when the retry budget is exhausted', async () => {
  const { guard, agent, agents, logger, armedSignals } = harness({ config: { maxOutputRetries: 1 } })
  feedText(guard, agent, LEAK, { id: 'bad-1' })
  const first = await guard.onRequestFinish(finish(agent, { id: 'bad-1' }), accept)
  await first.beforeResend()
  feedText(guard, agent, LEAK, { id: 'bad-2', step: 2 })
  const exhausted = finish(agent, { id: 'bad-2', step: 2 })
  const decision = await guard.onRequestFinish(exhausted, accept)
  assert.equal(decision.kind, 'retry')
  assert.equal(typeof decision.beforeResend, 'function')
  assert.deepEqual(armedSignals, [exhausted.signal])
  const state = agents.get(agent)
  assert.equal(state.outputRetryCount, 1)
  assert.equal(state.outputRetryWarned, true)
  assert.equal(state.outputFallbackUsed, true)
  assert.equal(agent.appended.length, 1)
  assert.equal(await decision.beforeResend(), undefined)
  assert.equal(agent.appended.length, 1)
  assert.equal(logger.warnings.length, 1)
  assert.match(logger.warnings[0], /leaked working notes after 1 repair attempts; withholding it and switching to a safe fallback/)

  const sentinel = { kind: 'allow-downstream' }
  assert.equal(await guard.onRequestFinish(exhausted, async () => sentinel), sentinel)
  assert.equal(armedSignals.length, 1)
  assert.equal(logger.warnings.length, 1)
})

test('strict exhaustion degrades downstream without throwing when a fallback cannot be armed', async () => {
  const { guard, agent, agents, logger, armedSignals } = harness({
    config: { maxOutputRetries: 0 },
    armFallbackResult: false,
  })
  feedText(guard, agent, LEAK)
  const sentinel = { kind: 'allow-downstream' }
  assert.equal(await guard.onRequestFinish(finish(agent), async () => sentinel), sentinel)
  const state = agents.get(agent)
  assert.equal(armedSignals.length, 1)
  assert.equal(state.outputFallbackUsed, false)
  assert.equal(state.outputRetryWarned, true)
  assert.equal(state.outputRetryCount, 0)
  assert.equal(agent.appended.length, 0)
  assert.equal(logger.warnings.length, 2)
  assert.match(logger.warnings[0], /with automatic repair disabled; withholding it and switching to a safe fallback/)
  assert.match(logger.warnings[1], /safe output fallback is unavailable; allowing only the already-sanitized attempt downstream/)
})

test('non-leaking output repair fails open after its budget and warns once', async () => {
  const { guard, agent, agents, logger } = harness({ config: { maxOutputRetries: 1 } })
  feedText(guard, agent, NARRATION_ONLY, { id: 'nar-1' })
  const first = await guard.onRequestFinish(finish(agent, { id: 'nar-1' }), accept)
  await first.beforeResend()
  feedText(guard, agent, NARRATION_ONLY, { id: 'nar-2', step: 2 })
  const sentinel = { kind: 'allow-downstream' }
  assert.equal(await guard.onRequestFinish(finish(agent, { id: 'nar-2', step: 2 }), async () => sentinel), sentinel)
  assert.equal(agents.get(agent).outputRetryCount, 1)
  assert.equal(logger.warnings.length, 1)
  assert.match(logger.warnings[0], /turn-stopping guard to handle unfinished-narration/)
  assert.equal(await guard.onRequestFinish(finish(agent, { id: 'nar-2', step: 2 }), async () => sentinel), sentinel)
  assert.equal(logger.warnings.length, 1)
})

test('downstream retry decisions are respected without issuing another retry', async () => {
  const { guard, agent, agents } = harness()
  feedText(guard, agent, LEAK)
  const downstream = { kind: 'retry', beforeResend: async () => { throw new Error('must not be replaced') } }
  assert.equal(await guard.onRequestFinish(finish(agent), async () => downstream), downstream)
  assert.equal(agents.get(agent).outputRetryCount, 0)
  assert.equal(agent.appended.length, 0)
})

test('zero budget still withholds strict violations via safe fallback while soft recovery and disabled narration are skipped', async () => {
  const disabled = harness({ settings: { narration: false } })
  feedText(disabled.guard, disabled.agent, LEAK)
  assert.equal(await disabled.guard.onRequestFinish(finish(disabled.agent), accept), undefined)
  assert.equal(disabled.agent.appended.length, 0)
  assert.equal(disabled.armedSignals.length, 0)

  const zeroLeak = harness({ config: { maxOutputRetries: 0 } })
  feedText(zeroLeak.guard, zeroLeak.agent, LEAK)
  const zeroLeakDecision = await zeroLeak.guard.onRequestFinish(finish(zeroLeak.agent), accept)
  assert.equal(zeroLeakDecision.kind, 'retry')
  assert.equal(typeof zeroLeakDecision.beforeResend, 'function')
  assert.equal(zeroLeak.armedSignals.length, 1)
  assert.equal(zeroLeak.agents.get(zeroLeak.agent).outputFallbackUsed, true)
  assert.equal(zeroLeak.agent.appended.length, 0)
  assert.equal(zeroLeak.logger.warnings.length, 1)
  assert.match(zeroLeak.logger.warnings[0], /automatic repair disabled; withholding it and switching to a safe fallback/)

  const zeroProtocol = harness({ config: { maxOutputRetries: 0 }, protocolFailure: { reason: 'missing-envelope' } })
  feedText(zeroProtocol.guard, zeroProtocol.agent, '普通正文，不是合法信封。')
  const zeroProtocolDecision = await zeroProtocol.guard.onRequestFinish(finish(zeroProtocol.agent), accept)
  assert.equal(zeroProtocolDecision.kind, 'retry')
  assert.equal(zeroProtocol.armedSignals.length, 1)
  assert.equal(zeroProtocol.agents.get(zeroProtocol.agent).outputFallbackUsed, true)
  assert.equal(zeroProtocol.agent.appended.length, 0)
  assert.equal(zeroProtocol.logger.warnings.length, 1)
  assert.match(zeroProtocol.logger.warnings[0], /output envelope was not satisfied with automatic repair disabled; withholding it and switching to a safe fallback/)

  const zeroSoft = harness({ config: { maxOutputRetries: 0 } })
  feedText(zeroSoft.guard, zeroSoft.agent, NARRATION_ONLY)
  assert.equal(await zeroSoft.guard.onRequestFinish(finish(zeroSoft.agent), accept), undefined)
  assert.equal(zeroSoft.agent.appended.length, 0)
  assert.equal(zeroSoft.armedSignals.length, 0)

  const { guard, agent, agents, logger } = harness()
  feedText(guard, agent, LEAK, { id: 'skip-1' })
  assert.equal(await guard.onRequestFinish(finish(agent, { id: 'skip-1', aborted: true }), accept), undefined)
  assert.equal(await guard.onRequestFinish(finish(agent, { id: 'skip-1', reason: { kind: 'error' } }), accept), undefined)
  assert.equal(await guard.onRequestFinish(finish(agent, { id: 'skip-1', reason: { kind: 'aborted' } }), accept), undefined)
  assert.equal(await guard.onRequestFinish(finish(agent, { id: 'other-attempt' }), accept), undefined)
  assert.equal(await guard.onRequestFinish(finish(agent, { id: 'skip-1', turn: 9 }), accept), undefined)
  assert.equal(await guard.onRequestFinish(finish(agent, { id: 'skip-1', step: 9 }), accept), undefined)
  assert.equal(agents.get(agent).outputRetryCount, 0)
  assert.equal(agent.appended.length, 0)
  assert.deepEqual(logger.warnings, [])

  feedText(guard, agent, NARRATION_ONLY, { id: 'partial', step: 3 })
  assert.equal(await guard.onRequestFinish(finish(agent, { id: 'partial', step: 3, reason: { kind: 'max-tokens' } }), accept), undefined)
})

test('leaked text is still rejected when the successful attempt stopped at max tokens', async () => {
  const { guard, agent } = harness()
  feedText(guard, agent, LEAK, { id: 'leak-max' })
  const decision = await guard.onRequestFinish(finish(agent, { id: 'leak-max', reason: { kind: 'max-tokens' } }), accept)
  assert.equal(decision.kind, 'retry')
  await decision.beforeResend()
  assert.match(agent.appended[0].message.content[0].text, /private working notes/)
})

test('a protocol violation retries with envelope guidance even when the visible text looks clean', async () => {
  const { guard, agent, agents, logger } = harness({ protocolFailure: { reason: 'missing-envelope' } })
  feedText(guard, agent, '普通正文没有信封。')
  const decision = await guard.onRequestFinish(finish(agent), accept)
  assert.equal(decision.kind, 'retry')
  assert.equal(agents.get(agent).outputRetryCount, 1)
  assert.equal(agent.appended.length, 0)
  await decision.beforeResend()
  assert.equal(agent.appended.length, 1)
  const notice = agent.appended[0].message.content[0].text
  assert.match(notice, /did not satisfy the required visible-output envelope/)
  assert.match(notice, /withheld before it could reach the user or session history/)
  assert.match(notice, /<dsh-voiceover kind="narration">/)
  assert.match(notice, /<dsh-voiceover kind="final">/)
  assert.match(notice, /Automatic output repair 1\/2/)
  assert.deepEqual(logger.warnings, [])
})

test('repeated protocol violations switch to a safe fallback after the repair budget', async () => {
  let violations = 3
  const runtime = makeRuntime()
  const agents = createAgentState()
  const logger = makeLogger()
  const armedSignals = []
  const guard = createOutputGuard({
    runtime,
    agents,
    logger,
    takeProtocolViolation: () => (violations-- > 0 ? { reason: 'missing-envelope' } : undefined),
    armFallback: signal => { armedSignals.push(signal); return true },
  })
  const agent = makeAgent(createSession())
  let exhaustedSignal
  for (let step = 1; step <= 3; step += 1) {
    feedText(guard, agent, '普通正文没有信封。', { id: `protocol-${step}`, step })
    const finishPayload = finish(agent, { id: `protocol-${step}`, step })
    if (step < 3) {
      const decision = await guard.onRequestFinish(finishPayload, accept)
      assert.equal(decision.kind, 'retry')
      await decision.beforeResend()
    } else {
      const decision = await guard.onRequestFinish(finishPayload, accept)
      assert.equal(decision.kind, 'retry')
      assert.equal(typeof decision.beforeResend, 'function')
      exhaustedSignal = finishPayload.signal
    }
  }
  assert.equal(agent.appended.length, 2)
  assert.deepEqual(armedSignals, [exhaustedSignal])
  assert.equal(agents.get(agent).outputFallbackUsed, true)
  assert.equal(logger.warnings.length, 1)
  assert.equal(logger.warnings.filter(item => /output envelope was not satisfied after 2 repair attempts; withholding it and switching to a safe fallback/.test(item)).length, 1)

  feedText(guard, agent, '普通正文没有信封。', { id: 'protocol-4', step: 4 })
  const sentinel = { kind: 'allow-downstream' }
  assert.equal(await guard.onRequestFinish(finish(agent, { id: 'protocol-4', step: 4 }), async () => sentinel), sentinel)
  assert.equal(armedSignals.length, 1)
})

test('end frames and mismatched frames do not overwrite or clear the active draft', async () => {
  const { guard, agent, agents } = harness()
  begin(guard, agent, { id: 'active' })
  chunk(guard, agent, 'other', { type: 'text-delta', index: 0, text: LEAK }, 0)
  chunk(guard, agent, 'active', { type: 'text-delta', index: 0, text: 'clean progress' }, 1)
  guard.onStream({ agent, frame: { type: 'end', attemptId: 'other', outcome: { kind: 'abandoned' } } })
  assert.equal(agents.get(agent).outputAttempt.attemptId, 'active')
  assert.equal(agents.get(agent).outputAttempt.blocks.get(0).text, 'clean progress')
  guard.onStream({ agent, frame: { type: 'end', attemptId: 'active', outcome: { kind: 'abandoned' } } })
  assert.equal(agents.get(agent).outputAttempt, undefined)
})

test('stream bookkeeping errors are contained and validation errors fail open', async () => {
  const logger = makeLogger()
  const broken = { get() { throw new Error('state unavailable') } }
  const guard = createOutputGuard({ runtime: makeRuntime(), agents: broken, logger })
  assert.doesNotThrow(() => guard.onStream({ agent: {}, frame: { type: 'start', attemptId: 'x', turn: 1, step: 1 } }))
  const sentinel = { kind: 'downstream-result' }
  assert.equal(await guard.onRequestFinish(finish({}), async () => sentinel), sentinel)
  assert.equal(logger.warnings.length, 2)
  assert.match(logger.warnings[0], /assistant-stream observation failed: state unavailable/)
  assert.match(logger.warnings[1], /pre-commit output validation failed: state unavailable/)
})

test('a failed notice append rejects beforeResend and never commits the draft', async () => {
  const { guard, agent } = harness()
  agent.session.append = () => Promise.reject(new Error('disk full'))
  feedText(guard, agent, LEAK)
  const decision = await guard.onRequestFinish(finish(agent), accept)
  assert.equal(decision.kind, 'retry')
  await assert.rejects(() => decision.beforeResend(), /disk full/)
  assert.equal(agent.appended.length, 0)
})

test('turn reset clears output retry state and any uncommitted attempt', () => {
  const { guard, agent, agents, runtime } = harness()
  feedText(guard, agent, LEAK)
  const state = agents.get(agent)
  state.outputRetryCount = 2
  state.outputRetryWarned = true
  state.outputFallbackUsed = true
  assert.ok(state.outputAttempt)
  const gate = createGate({ runtime, agents })
  gate.resetTurn({ agent, turn: 7 })
  assert.equal(state.turn, 7)
  assert.equal(state.outputAttempt, undefined)
  assert.equal(state.outputRetryCount, 0)
  assert.equal(state.outputRetryWarned, false)
  assert.equal(state.outputFallbackUsed, false)
})

test('explicit strict plugin apply registers the live stream and request-finish guard hooks', async () => {
  const hooks = new Map()
  const ctx = {
    logger: makeLogger(),
    systemPrompt: { context() { return () => {} } },
    commands: { register() { return () => {} } },
    on(name, handler) { hooks.set(name, handler); return () => {} },
    effect(callback) { return callback() },
  }
  applyPlugin(ctx, { mode: 'strict' })
  assert.equal(typeof hooks.get('agent/assistant-stream'), 'function')
  assert.equal(typeof hooks.get('agent/request-finish'), 'function')
  assert.equal(typeof hooks.get('llm/stream'), 'function')
  const agent = makeAgent(createSession())
  hooks.get('agent/assistant-stream')({
    agent,
    frame: { type: 'start', attemptId: 'wired-attempt', revision: 1, turn: 1, step: 1 },
  })
  hooks.get('agent/assistant-stream')({
    agent,
    frame: {
      type: 'chunk',
      attemptId: 'wired-attempt',
      revision: 1,
      index: 0,
      chunk: { type: 'block-end', index: 0, block: { type: 'text', text: LEAK } },
    },
  })
  const decision = await hooks.get('agent/request-finish')(
    finish(agent, { id: 'wired-attempt' }),
    async () => undefined,
  )
  assert.equal(decision.kind, 'retry')
  await decision.beforeResend()
  assert.equal(agent.appended.length, 1)
  assert.equal(agent.appended[0].message.source.summary, 'voiceover output repair')
})
