import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgentState } from '../lib/agents.js'
import { createGate } from '../lib/gate.js'
import { apply as applyPlugin } from '../lib/index.js'
import { createOutputGuard, looksLikeLeakedDraft } from '../lib/output-guard.js'
import { createSession, makeAgent, makeLogger, makeRuntime } from '../support/helpers.js'

const LEAK = '本地进度说明已完成。\nWait again, I need ensure my output includes text. I will put commentary in the same reply, then call the tools. Let\'s produce now. Proceed.'
const NARRATION_ONLY = '我先检查配置文件，然后继续。'

function harness({ config = {}, settings = {}, confirmed = true, isConfirmed, armable = true } = {}) {
  const runtime = makeRuntime({ config, settings })
  const agents = createAgentState()
  const logger = makeLogger()
  const remembered = []
  const armed = []
  const guard = createOutputGuard({
    runtime,
    agents,
    logger,
    isConfirmed: isConfirmed ?? (() => confirmed),
    rememberCandidate(signal, text) {
      remembered.push({ signal, text })
      return true
    },
    armFallback(signal) {
      if (!armable) return false
      armed.push(signal)
      return true
    },
  })
  const session = createSession()
  const agent = makeAgent(session)
  return { runtime, agents, logger, guard, session, agent, remembered, armed }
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

test('unconfirmed narration-only and empty replies are retried with a notice specific to the issue', async () => {
  for (const entry of [
    { text: NARRATION_ONLY, expected: /not committed as body text.*confirm_final_body/ },
    { text: '', expected: /no user-visible answer.*confirm_final_body/ },
  ]) {
    const { guard, agent } = harness({ confirmed: false })
    begin(guard, agent)
    if (entry.text) {
      chunk(guard, agent, 'attempt-1', { type: 'text-delta', index: 0, text: entry.text }, 0)
    }
    const decision = await guard.onRequestFinish(finish(agent), accept)
    assert.equal(decision.kind, 'retry')
    await decision.beforeResend()
    const notice = agent.appended[0].message.content[0].text
    assert.match(notice, entry.expected)
    assert.match(notice, /Never call confirm_final_body for narration/)
    assert.match(notice, /Automatic final confirmation 1\/2/)
  }
})

test('an unconfirmed no-tool reply is held; the same reply is accepted only after explicit confirmation', async () => {
  let confirmed = false
  const { guard, agent, agents } = harness({ isConfirmed: () => confirmed })
  feedText(guard, agent, '修复已经完成，所有测试通过。', { id: 'candidate-1' })
  const first = await guard.onRequestFinish(finish(agent, { id: 'candidate-1' }), accept)
  assert.equal(first.kind, 'retry')
  assert.equal(agents.get(agent).outputRetryCount, 1)
  await first.beforeResend()
  assert.match(agent.appended[0].message.content[0].text, /not committed as body text/)
  assert.match(agent.appended[0].message.content[0].text, /confirm_final_body/)
  assert.doesNotMatch(agent.appended[0].message.content[0].text, /修复已经完成/)

  confirmed = true
  feedText(guard, agent, '修复已经完成，所有测试通过。', { id: 'candidate-2' })
  assert.equal(await guard.onRequestFinish(finish(agent, { id: 'candidate-2' }), accept), undefined)
  assert.equal(agents.get(agent).outputRetryCount, 1)
  assert.equal(agent.appended.length, 1)
})

test('confirmed final text passes without retry or a notice', async () => {
  const { guard, agent, agents } = harness()
  feedText(guard, agent, '修复已经完成，所有测试通过。', { id: 'confirmed-final' })
  assert.equal(await guard.onRequestFinish(finish(agent, { id: 'confirmed-final' }), accept), undefined)
  assert.equal(agents.get(agent).outputRetryCount, 0)
  assert.equal(agent.appended.length, 0)
})

test('leaked notes at budget are withheld and safe fallback is armed instead of failing', async () => {
  const { guard, agent, agents, logger, armed, remembered } = harness({ config: { maxOutputRetries: 1 } })
  feedText(guard, agent, LEAK, { id: 'bad-1' })
  const first = await guard.onRequestFinish(finish(agent, { id: 'bad-1' }), accept)
  await first.beforeResend()
  feedText(guard, agent, LEAK, { id: 'bad-2', step: 2 })
  const fallback = await guard.onRequestFinish(finish(agent, { id: 'bad-2', step: 2 }), accept)
  assert.equal(fallback.kind, 'retry')
  assert.equal(typeof fallback.beforeResend, 'function')
  await fallback.beforeResend()
  assert.equal(armed.length, 1)
  assert.equal(remembered.length, 0)
  const state = agents.get(agent)
  assert.equal(state.outputRetryCount, 1)
  assert.equal(state.outputRetryWarned, true)
  assert.equal(agent.appended.length, 1)
  assert.equal(logger.warnings.length, 1)
  assert.match(logger.warnings[0], /withholding it and finishing with a safe notice/)
})

test('unconfirmed text at budget is withheld, the last candidate is remembered, and safe fallback is armed', async () => {
  const { guard, agent, agents, logger, remembered, armed } = harness({ config: { maxOutputRetries: 1 }, confirmed: false })
  feedText(guard, agent, NARRATION_ONLY, { id: 'nar-1' })
  const first = await guard.onRequestFinish(finish(agent, { id: 'nar-1' }), accept)
  assert.equal(first.kind, 'retry')
  assert.equal(remembered.length, 1)
  assert.equal(remembered[0].text, NARRATION_ONLY)
  await first.beforeResend()
  feedText(guard, agent, NARRATION_ONLY, { id: 'nar-2', step: 2 })
  const fallback = await guard.onRequestFinish(finish(agent, { id: 'nar-2', step: 2 }), accept)
  assert.equal(fallback.kind, 'retry')
  await fallback.beforeResend()
  assert.equal(armed.length, 1)
  assert.equal(remembered.length, 1)
  assert.equal(agent.appended.length, 1)
  assert.equal(agents.get(agent).outputRetryCount, 1)
  assert.equal(agents.get(agent).outputRetryWarned, true)
  assert.equal(logger.warnings.length, 1)
  assert.match(logger.warnings[0], /withholding it and finishing with a safe notice/)
  await assert.rejects(
    async () => {
      const unavailable = harness({ config: { maxOutputRetries: 0 }, confirmed: false, armable: false })
      feedText(unavailable.guard, unavailable.agent, NARRATION_ONLY)
      await unavailable.guard.onRequestFinish(finish(unavailable.agent), accept)
    },
    /unconfirmed text was not committed as body text and the safe fallback was unavailable/,
  )
})

test('empty replies still fall through to turn-stopping continuation after their budget', async () => {
  const { guard, agent, agents, logger } = harness({ config: { maxOutputRetries: 1 }, confirmed: false })
  feedText(guard, agent, '', { id: 'empty-1' })
  const first = await guard.onRequestFinish(finish(agent, { id: 'empty-1' }), accept)
  assert.equal(first.kind, 'retry')
  await first.beforeResend()
  assert.match(agent.appended[0].message.content[0].text, /no user-visible answer/)
  feedText(guard, agent, '', { id: 'empty-2', step: 2 })
  const sentinel = { kind: 'allow-downstream' }
  assert.equal(await guard.onRequestFinish(finish(agent, { id: 'empty-2', step: 2 }), async () => sentinel), sentinel)
  assert.equal(agents.get(agent).outputRetryCount, 1)
  assert.equal(logger.warnings.length, 1)
  assert.match(logger.warnings[0], /turn-stopping guard to handle the empty reply/)
})

test('downstream retry decisions are respected without issuing another retry', async () => {
  const { guard, agent, agents } = harness()
  feedText(guard, agent, LEAK)
  const downstream = { kind: 'retry', beforeResend: async () => { throw new Error('must not be replaced') } }
  assert.equal(await guard.onRequestFinish(finish(agent), async () => downstream), downstream)
  assert.equal(agents.get(agent).outputRetryCount, 0)
  assert.equal(agent.appended.length, 0)
})

test('zero budget arms safe fallback for unconfirmed and leaked text; disabled narration, failed attempts and mismatched identities are skipped', async () => {
  const zero = harness({ config: { maxOutputRetries: 0 }, confirmed: false })
  feedText(zero.guard, zero.agent, NARRATION_ONLY)
  const zeroDecision = await zero.guard.onRequestFinish(finish(zero.agent), accept)
  assert.equal(zeroDecision.kind, 'retry')
  assert.equal(zero.armed.length, 1)
  assert.equal(zero.agent.appended.length, 0)
  const zeroLeak = harness({ config: { maxOutputRetries: 0 } })
  feedText(zeroLeak.guard, zeroLeak.agent, LEAK)
  const zeroLeakDecision = await zeroLeak.guard.onRequestFinish(finish(zeroLeak.agent), accept)
  assert.equal(zeroLeakDecision.kind, 'retry')
  assert.equal(zeroLeak.armed.length, 1)
  const disabled = harness({ settings: { narration: false }, confirmed: false })
  feedText(disabled.guard, disabled.agent, LEAK)
  assert.equal(await disabled.guard.onRequestFinish(finish(disabled.agent), accept), undefined)
  assert.equal(disabled.agent.appended.length, 0)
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
  assert.ok(state.outputAttempt)
  const gate = createGate({ runtime, agents })
  gate.resetTurn({ agent, turn: 7 })
  assert.equal(state.turn, 7)
  assert.equal(state.outputAttempt, undefined)
  assert.equal(state.outputRetryCount, 0)
  assert.equal(state.outputRetryWarned, false)
})

test('plugin apply registers the live stream and request-finish guard hooks', async () => {
  const hooks = new Map()
  const ctx = {
    logger: makeLogger(),
    systemPrompt: { context() { return () => {} } },
    commands: { register() { return () => {} } },
    on(name, handler) { hooks.set(name, handler); return () => {} },
    effect(callback) { return callback() },
  }
  applyPlugin(ctx, {})
  assert.equal(typeof hooks.get('agent/assistant-stream'), 'function')
  assert.equal(typeof hooks.get('agent/request-finish'), 'function')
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
