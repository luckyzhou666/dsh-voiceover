import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgentState } from '../lib/agents.js'
import { createGate } from '../lib/gate.js'
import { assistantEvent, createSession, makeAgent, makeExec, makeLogger, makeRuntime } from '../support/helpers.js'

const allow = async () => ({ kind: 'allow' })

test('gate preserves a downstream denial without running narration checks', async () => {
  let reads = 0
  const session = { seq: 0, readEvents() { reads += 1; return Promise.resolve([]) } }
  const exec = makeExec(makeAgent(session))
  const gate = createGate({ runtime: makeRuntime(), agents: createAgentState() })
  const downstream = { kind: 'deny', reason: 'other policy' }
  assert.equal(await gate.preExecute(exec, async () => downstream), downstream)
  assert.equal(reads, 0)
})

test('a narrated direct root action passes the pipeline', async () => {
  const session = createSession([assistantEvent(0, { content: [{ type: 'text', text: '我先读取项目配置。' }] })])
  const gate = createGate({ runtime: makeRuntime(), agents: createAgentState() })
  const decision = await gate.preExecute(makeExec(makeAgent(session)), allow)
  assert.deepEqual(decision, { kind: 'allow' })
})

test('a silent root action is denied before it executes', async () => {
  const session = createSession([assistantEvent(0, { content: [{ type: 'reasoning', text: 'hidden plan' }] })])
  const gate = createGate({ runtime: makeRuntime(), agents: createAgentState() })
  const decision = await gate.preExecute(makeExec(makeAgent(session)), allow)
  assert.equal(decision.kind, 'deny')
  assert.match(decision.reason, /^NARRATOR-NO-NARRATION:/)
})

test('writing outside the workspace needs a same-turn user confirmation even when narrated', async () => {
  const session = createSession([assistantEvent(0, { content: [{ type: 'text', text: '我需要修改工作区外的文件。' }] })])
  const agent = makeAgent(session)
  const agents = createAgentState()
  const runtime = makeRuntime({ config: { workspaceRoot: 'D:/work' } })
  const gate = createGate({ runtime, agents })
  gate.resetTurn({ agent, turn: 1 })
  const write = makeExec(agent, { name: 'write', arguments: { file_path: '../outside.txt' } })
  const asked = await gate.preExecute(write, allow)
  assert.equal(asked.kind, 'deny')
  assert.match(asked.reason, /^NARRATOR-GATE:/)
  const question = makeExec(agent, { callId: 'q', name: 'ask_user_question', arguments: {} })
  assert.deepEqual(await gate.preExecute(question, allow), { kind: 'allow' })
  gate.onResult(question, { isError: false })
  assert.deepEqual(await gate.preExecute(write, allow), { kind: 'allow' })
})

test('a failed user-question tool does not satisfy the irreversible-action gate', async () => {
  const session = createSession([assistantEvent(0, { content: [{ type: 'text', text: '先确认目标路径。' }] })])
  const agent = makeAgent(session)
  const gate = createGate({ runtime: makeRuntime({ config: { workspaceRoot: 'D:/work' } }), agents: createAgentState() })
  gate.resetTurn({ agent, turn: 1 })
  const question = makeExec(agent, { callId: 'q', name: 'ask_user_question' })
  gate.onResult(question, { isError: true })
  const write = makeExec(agent, { callId: 'w', name: 'write', arguments: { file_path: '../nope.txt' } })
  const verdict = await gate.preExecute(write, allow)
  assert.match(verdict.reason, /^NARRATOR-GATE:/)
})

test('child agents hand irreversible decisions back in report mode and are exempt from narration', async () => {
  const child = makeAgent(createSession([assistantEvent(0, { content: [] })]), { depth: 1 })
  const runtime = makeRuntime({ config: { workspaceRoot: 'D:/work' } })
  const gate = createGate({ runtime, agents: createAgentState() })
  const write = makeExec(child, { name: 'write', arguments: { file_path: '../outside.txt' } })
  const blocked = await gate.preExecute(write, allow)
  assert.equal(blocked.kind, 'deny')
  assert.match(blocked.reason, /^NARRATOR-CHILD-GATE:/)
  runtime.settings.children = 'soft'
  assert.deepEqual(await gate.preExecute(write, allow), { kind: 'allow' })
  const read = makeExec(child, { callId: 'r', name: 'read' })
  runtime.settings.children = 'report'
  assert.deepEqual(await gate.preExecute(read, allow), { kind: 'allow' })
})

test('a task turn reset clears stale narration denials but keeps confirmation bookkeeping', async () => {
  const session = createSession([assistantEvent(0, { content: [] })])
  const agent = makeAgent(session)
  const agents = createAgentState()
  const gate = createGate({ runtime: makeRuntime(), agents })
  gate.resetTurn({ agent, turn: 1 })
  const denied = await gate.preExecute(makeExec(agent), allow)
  assert.equal(denied.kind, 'deny')
  assert.equal(agents.get(agent).denialStreak, 1)
  agents.get(agent).askedTurn = 1
  gate.resetTurn({ agent, turn: 2 })
  const state = agents.get(agent)
  assert.equal(state.denialStreak, 0)
  assert.equal(state.deniedStep, '')
  assert.equal(state.allowedStep, '')
  assert.equal(state.askedTurn, 1)
})

test('a child gate report is surfaced to the parent as additional context', async () => {
  const parent = makeAgent(createSession(), { depth: 0 })
  const gate = createGate({ runtime: makeRuntime(), agents: createAgentState() })
  const delegated = makeExec(parent, { name: 'subagent' })
  const result = { content: [{ type: 'text', text: 'blocked: NARRATOR-CHILD-GATE: outside path' }] }
  const decision = await gate.postExecute(delegated, result, async () => ({ kind: 'allow', additionalContexts: [] }))
  assert.equal(decision.kind, 'allow')
  assert.equal(decision.additionalContexts.length, 1)
  assert.match(decision.additionalContexts[0].content[0].text, /hit the irreversible-action gate/)
  const unrelated = makeExec(parent, { callId: 'x', name: 'read' })
  const unchanged = await gate.postExecute(unrelated, result, async () => ({ kind: 'allow', additionalContexts: [] }))
  assert.equal(unchanged.additionalContexts.length, 0)
})
