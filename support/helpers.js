import { normalizeConfig } from '../lib/config.js'

export function assistantEvent(seq, { id = `m${seq}`, turn = 1, step = seq + 1, content } = {}) {
  return {
    seq,
    type: 'assistant/message',
    data: {
      turn,
      step,
      message: {
        id,
        content: content ?? [{ type: 'text', text: '我先检查文件，然后继续。' }],
      },
    },
  }
}

export function createSession(initial = []) {
  return {
    events: [...initial],
    get seq() { return this.events.length },
    readEvents(from = 0, to = this.events.length) {
      return Promise.resolve(this.events.slice(from, to))
    },
    push(event) {
      const seq = this.events.length
      this.events.push({ seq, ...event })
    },
    append(type, message, options) {
      const event = { type, data: { message, ...options } }
      this.push(event)
      return Promise.resolve(event)
    },
  }
}

export function makeAgent(session, { depth = 0, cwd = 'D:/work' } = {}) {
  const appended = []
  return {
    session: {
      header: { delegationDepth: depth, cwd },
      get seq() { return session.seq },
      readEvents(from, to) { return session.readEvents(from, to) },
      append(type, message, options) {
        appended.push({ type, message, options })
        return session.append(type, message, options)
      },
    },
    sessionRef: session,
    appended,
  }
}

export function makeExec(agent, overrides = {}) {
  const callId = overrides.callId ?? 'call-1'
  return { agent, callId, rootCallId: callId, name: 'read', arguments: {}, ...overrides }
}

export function makeRuntime({ settings = {}, config = {} } = {}) {
  return {
    config: normalizeConfig(config),
    settings: { narration: true, gate: true, interrupt: true, children: 'report', ...settings },
    overrides: {},
    rawConfig: {},
  }
}

export function makeLogger() {
  return {
    warnings: [],
    warn(message) { this.warnings.push(String(message)) },
  }
}
