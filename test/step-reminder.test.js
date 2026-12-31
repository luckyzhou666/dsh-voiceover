import test from 'node:test'
import assert from 'node:assert/strict'
import {
  STEP_REMINDER_SUMMARY, STEP_REMINDER_TEXT, createStepReminder, createStepReminderMessage,
} from '../lib/step-reminder.js'
import { makeLogger, makeRuntime } from '../support/helpers.js'

const root = { session: { header: {} } }
const downstreamDecision = {
  kind: 'enter',
  messages: [{ id: 'real-user', role: 'user', content: [{ type: 'text', text: '真实请求' }] }],
}

function makeReminder(runtime = makeRuntime(), logger = makeLogger(), options = {}) {
  return createStepReminder({ runtime, logger, ...options })
}

test('one reminder is appended after downstream messages without mutating them', async () => {
  const payload = { agent: root, signal: new AbortController().signal, messages: [] }
  const reminder = createStepReminderMessage()
  const decision = await makeReminder().onPreStep(payload, async () => downstreamDecision)
  assert.equal(decision.kind, 'enter')
  assert.equal(decision.messages.length, 2)
  assert.deepEqual(decision.messages[0], downstreamDecision.messages[0])
  assert.equal(decision.messages[1].id === reminder.id, false)
  assert.deepEqual(decision.messages[1].content, reminder.content)
  assert.deepEqual(decision.messages[1].source, reminder.source)
  assert.notEqual(decision, downstreamDecision)
  assert.equal(Object.isFrozen(reminder), true)
  assert.equal(reminder.role, 'user')
  assert.equal(reminder.source.kind, 'narrator')
  assert.equal(reminder.source.form, 'notice')
  assert.equal(reminder.source.summary, STEP_REMINDER_SUMMARY)
  assert.equal(reminder.content[0].text, STEP_REMINDER_TEXT)
  assert.match(STEP_REMINDER_TEXT, /exactly one <dsh-voiceover kind="narration">/)
  assert.match(STEP_REMINDER_TEXT, /SAME reply/)
  assert.match(STEP_REMINDER_TEXT, /hidden reasoning does not count/)
  assert.match(STEP_REMINDER_TEXT, /fresh narration sentence for every continuation step/)
  assert.match(STEP_REMINDER_TEXT, /Do not mention this reminder/)
})

test('reminders are independent per step, without tool content or synthetic narration', async () => {
  const runtime = makeRuntime()
  const handler = makeReminder(runtime).onPreStep
  const payload = { agent: root, signal: new AbortController().signal, messages: [] }
  const first = await handler(payload, async () => downstreamDecision)
  const second = await handler({ ...payload, messages: [first.messages[1]] }, async () => ({ kind: 'enter', messages: [] }))
  assert.equal(first.messages.length, 2)
  assert.equal(second.messages.length, 1)
  assert.notEqual(first.messages[1], second.messages[1])
  assert.equal(second.messages[0].source.summary, STEP_REMINDER_SUMMARY)
  assert.equal('tool-call' in second.messages[0], false)
  assert.equal(second.kind, 'enter')
})

test('existing reminder in downstream decision is not duplicated', async () => {
  const decision = { kind: 'enter', messages: [createStepReminderMessage()] }
  const output = await makeReminder().onPreStep({ agent: root }, async () => decision)
  assert.equal(output, decision)
  assert.equal(output.messages.length, 1)
})

test('narration off, aborted signal, child agents and non-enter decisions pass through identically', async () => {
  const cases = [
    [makeRuntime({ settings: { narration: false } }), { agent: root }],
    [makeRuntime(), { agent: root, signal: AbortSignal.abort('stop') }],
    [makeRuntime(), { agent: { session: { header: { delegationDepth: 1 } } } }],
  ]
  for (const [runtime, payload] of cases) {
    const output = await makeReminder(runtime).onPreStep(payload, async () => downstreamDecision)
    assert.equal(output, downstreamDecision)
  }
  for (const decision of [{ kind: 'reject', reason: 'no' }, undefined]) {
    const output = await makeReminder().onPreStep({ agent: root }, async () => decision)
    assert.equal(output, decision)
  }
})

test('a failed reminder factory fails open and logs once', async () => {
  const logger = makeLogger()
  const handler = makeReminder(makeRuntime(), logger, { makeReminder: () => { throw new Error('factory broke') } })
  const output = await handler.onPreStep({ agent: root }, async () => downstreamDecision)
  assert.equal(output, downstreamDecision)
  assert.equal(logger.warnings.length, 1)
  assert.match(logger.warnings[0], /step reminder failed; continuing without extra context: factory broke/)
})

test('an invalid reminder result is skipped, and logger errors never affect work', async () => {
  const logger = makeLogger()
  const output = await makeReminder(makeRuntime(), logger, { makeReminder: () => null })
    .onPreStep({ agent: root }, async () => downstreamDecision)
  assert.equal(output, downstreamDecision)
  const brokenLogger = { warn() { throw new Error('logger broke') } }
  const broken = makeReminder(makeRuntime(), brokenLogger, { makeReminder: () => { throw new Error('factory broke') } })
  assert.equal(await broken.onPreStep({ agent: root }, async () => downstreamDecision), downstreamDecision)
})

test('downstream errors and rejections are not swallowed', async () => {
  const boom = new Error('downstream failed')
  await assert.rejects(() => makeReminder().onPreStep({ agent: root }, async () => { throw boom }), boom)
})
