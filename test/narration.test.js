import test from 'node:test'
import assert from 'node:assert/strict'
import {
  NARRATION_DENY_MARKER,
  checkNarration,
  isNarrationExempt,
  needsNarrationCheck,
  refreshAssistantStep,
  visibleNarration,
} from '../lib/narration.js'
import { createAgentState } from '../lib/agents.js'
import { normalizeConfig } from '../lib/config.js'
import { assistantEvent, createSession, makeAgent, makeExec, makeLogger, makeRuntime } from '../support/helpers.js'

test('visibleNarration accepts only meaningful ordinary text blocks', () => {
  assert.equal(visibleNarration([{ type: 'text', text: '开始检查配置文件。' }]), '开始检查配置文件。')
  assert.equal(visibleNarration([
    { type: 'reasoning', text: 'hidden chain of thought' },
    { type: 'text', text: '  ' },
    { type: 'text', text: '\u200B\uFEFF' },
    { type: 'text', text: '...' },
    { type: 'text', text: '🙂🙂' },
    { type: 'text', text: '嗯' },
    { type: 'text', text: 'ok' },
  ]), 'ok')
  assert.equal(visibleNarration([{ type: 'reasoning', text: 'long hidden thought' }]), '')
  assert.equal(visibleNarration('plain string is not a block array'), '')
})

test('ask_user_question and configured quiet wildcards stay callable', () => {
  const config = normalizeConfig({ quietTools: ['read_*', 'inspect'] })
  assert.equal(isNarrationExempt('ask_user_question', config), true)
  assert.equal(isNarrationExempt('read_file', config), true)
  assert.equal(isNarrationExempt('inspect', config), true)
  assert.equal(isNarrationExempt('write', config), false)
})

test('only direct root calls are subject to the narration gate', () => {
  const root = { session: { header: { delegationDepth: 0 } } }
  assert.equal(needsNarrationCheck(makeExec(root)), true)
  assert.equal(needsNarrationCheck(makeExec(root, { parent: { callId: 'outer' } })), false)
  assert.equal(needsNarrationCheck(makeExec(root, { callId: 'child', rootCallId: 'outer' })), false)
  assert.equal(needsNarrationCheck(makeExec({ session: { header: { delegationDepth: 1 } } })), false)
  assert.equal(needsNarrationCheck({ name: 'read' }), false)
})

test('a narrated action is allowed and records the event cursor', async () => {
  const session = createSession([assistantEvent(0)])
  const agent = makeAgent(session)
  const state = createAgentState().get(agent)
  const verdict = await checkNarration(makeExec(agent), state, { runtime: makeRuntime() })
  assert.equal(verdict, null)
  assert.equal(state.eventCursor, 1)
  assert.equal(state.denialStreak, 0)
})

test('a silent message is denied with recovery guidance; retrying it does not spend extra attempts', async () => {
  const session = createSession([assistantEvent(0, { id: 'silent-1', content: [{ type: 'reasoning', text: 'hidden' }] })])
  const agent = makeAgent(session)
  const state = createAgentState().get(agent)
  const first = await checkNarration(makeExec(agent), state, { runtime: makeRuntime() })
  assert.equal(first.kind, 'deny')
  assert.ok(first.reason.startsWith(NARRATION_DENY_MARKER))
  assert.match(first.reason, /同一条回复中重新调用 read/)
  assert.match(first.reason, /最多连续拦截 2 次/)
  assert.equal(state.denialStreak, 1)
  const retry = await checkNarration(makeExec(agent, { callId: 'call-2' }), state, { runtime: makeRuntime() })
  assert.equal(retry.kind, 'deny')
  assert.equal(state.denialStreak, 1)
})

test('parallel calls from one silent message share one denial decision and one attempt', async () => {
  const session = createSession([assistantEvent(0, { id: 'batch-silent', content: [] })])
  const agent = makeAgent(session)
  const state = createAgentState().get(agent)
  const runtime = makeRuntime()
  const a = await checkNarration(makeExec(agent, { callId: 'a' }), state, { runtime })
  const b = await checkNarration(makeExec(agent, { callId: 'b', name: 'write' }), state, { runtime })
  assert.equal(a.kind, 'deny')
  assert.equal(b.kind, 'deny')
  assert.equal(state.denialStreak, 1)
})

test('a visible narration resets the denial streak in the same turn', async () => {
  const session = createSession([assistantEvent(0, { id: 'silent', content: [] })])
  const agent = makeAgent(session)
  const state = createAgentState().get(agent)
  const runtime = makeRuntime()
  await checkNarration(makeExec(agent), state, { runtime })
  assert.equal(state.denialStreak, 1)
  session.push(assistantEvent(1, { id: 'spoken', content: [{ type: 'text', text: '配置已读完，接下来运行测试。' }] }))
  const verdict = await checkNarration(makeExec(agent, { callId: 'call-2' }), state, { runtime })
  assert.equal(verdict, null)
  assert.equal(state.denialStreak, 0)
  assert.equal(state.deniedStep, '')
})

test('bounded fallback eventually lets a stubborn silent model proceed and warns once', async () => {
  const session = createSession([assistantEvent(0, { id: 's1', content: [] })])
  const agent = makeAgent(session)
  const state = createAgentState().get(agent)
  const runtime = makeRuntime({ config: { maxNarrationDenials: 2 } })
  const logger = makeLogger()
  assert.equal((await checkNarration(makeExec(agent), state, { runtime, logger })).kind, 'deny')
  session.push(assistantEvent(1, { id: 's2', content: [] }))
  assert.equal((await checkNarration(makeExec(agent, { callId: 'c2' }), state, { runtime, logger })).kind, 'deny')
  assert.equal(state.denialStreak, 2)
  assert.equal(logger.warnings.length, 0)
  session.push(assistantEvent(2, { id: 's3', content: [] }))
  assert.equal(await checkNarration(makeExec(agent, { callId: 'c3' }), state, { runtime, logger }), null)
  assert.equal(state.denialStreak, 3)
  assert.equal(state.allowedStep, '1:3:s3')
  assert.equal(logger.warnings.length, 1)
  assert.equal(await checkNarration(makeExec(agent, { callId: 'c4' }), state, { runtime, logger }), null)
  assert.equal(logger.warnings.length, 1)
  session.push(assistantEvent(3, { id: 's4', content: [] }))
  assert.equal(await checkNarration(makeExec(agent, { callId: 'c5' }), state, { runtime, logger }), null)
  assert.equal(logger.warnings.length, 1)
})

test('zero denial budget or narration disabled falls back to prompt-only behavior', async () => {
  let reads = 0
  const session = { seq: 0, readEvents() { reads += 1; return Promise.resolve([]) } }
  const agent = makeAgent(session)
  const state = createAgentState().get(agent)
  const runtime = makeRuntime({ config: { maxNarrationDenials: 0 } })
  assert.equal(await checkNarration(makeExec(agent), state, { runtime }), null)
  runtime.settings.narration = false
  runtime.config.maxNarrationDenials = 2
  assert.equal(await checkNarration(makeExec(agent), state, { runtime }), null)
  assert.equal(reads, 0)
})

test('event-log failures fail open with a warning instead of blocking work', async () => {
  const broken = { seq: 1, async readEvents() { throw new Error('corrupt log') } }
  const logger = makeLogger()
  const first = await refreshAssistantStep(broken, {}, logger)
  assert.equal(first, null)
  assert.ok(logger.warnings.some(line => line.includes('failed to read session events')))
  const verdict = await checkNarration(makeExec(makeAgent(broken)), {}, { runtime: makeRuntime(), logger })
  assert.equal(verdict, null)
  assert.ok(logger.warnings.length >= 2)
})

test('incremental reads pick up the newest assistant message', async () => {
  const session = createSession([assistantEvent(0, { id: 'first' })])
  const agent = makeAgent(session)
  const state = createAgentState().get(agent)
  await refreshAssistantStep(agent.session, state)
  assert.equal(state.lastAssistant.messageId, 'first')
  session.push(assistantEvent(1, { id: 'second', content: [{ type: 'text', text: '第二步继续。' }] }))
  await refreshAssistantStep(agent.session, state)
  assert.equal(state.lastAssistant.messageId, 'second')
  assert.equal(state.lastAssistant.visible, '第二步继续。')
  assert.equal(state.eventCursor, 2)
})

test('incremental read failure retries the complete retained log', async () => {
  const session = createSession([assistantEvent(0, { id: 'kept' })])
  const agent = makeAgent(session)
  const state = createAgentState().get(agent)
  state.eventCursor = 1
  let calls = 0
  const readEvents = session.readEvents.bind(session)
  agent.session.readEvents = (from, to) => {
    calls += 1
    if (calls === 1) return Promise.reject(new Error('bad cursor'))
    return readEvents(from, to)
  }
  session.push(assistantEvent(1, { id: 'next' }))
  const logger = makeLogger()
  const latest = await refreshAssistantStep(agent.session, state, logger)
  assert.equal(calls, 2)
  assert.equal(latest.messageId, 'next')
  assert.equal(logger.warnings.length, 1)
})
