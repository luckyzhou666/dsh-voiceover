import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULTS, normalizeConfig, normalizeOverrides } from '../lib/config.js'
import { buildPromptText } from '../lib/prompt.js'
import { createCommand } from '../lib/command.js'
import { saveOverrides } from '../lib/state.js'
import { makeRuntime, makeLogger } from '../support/helpers.js'

test('configuration fills documented defaults and validates retry budget', () => {
  const config = normalizeConfig(undefined)
  assert.equal(config.narration, true)
  assert.equal(config.gate, true)
  assert.equal(config.interrupt, true)
  assert.equal(config.children, 'report')
  assert.equal(config.maxNarrationDenials, DEFAULTS.maxNarrationDenials)
  assert.equal(config.maxNarrationContinuations, DEFAULTS.maxNarrationContinuations)
  assert.equal(config.maxNarrationContinuations, 2)
  assert.equal(config.maxOutputRetries, DEFAULTS.maxOutputRetries)
  assert.equal(config.maxOutputRetries, 2)
  assert.deepEqual(config.quietTools, [])
  for (const bad of [-1, 11, 1.5, '2']) {
    assert.throws(() => normalizeConfig({ maxNarrationDenials: bad }), /between 0 and 10/)
    assert.throws(() => normalizeConfig({ maxNarrationContinuations: bad }), /between 0 and 10/)
    assert.throws(() => normalizeConfig({ maxOutputRetries: bad }), /between 0 and 10/)
  }
  assert.throws(() => normalizeConfig({ narrative: true, narration: 'yes' }), /config\.narration must be a boolean/)
  assert.throws(() => normalizeConfig({ children: 'always' }), /config\.children must be one of/)
  assert.throws(() => normalizeConfig({ irreversibleBash: ['[broken'] }), /invalid regular expression/)
})

test('configuration clones lists and override loader accepts only known typed keys', () => {
  const quietTools = ['read_*']
  const config = normalizeConfig({ quietTools })
  assert.notEqual(config.quietTools, quietTools)
  quietTools.push('write')
  assert.deepEqual(config.quietTools, ['read_*'])
  assert.deepEqual(normalizeOverrides({
    narration: false,
    gate: 'no',
    interrupt: true,
    children: 'soft',
    maxNarrationDenials: 0,
    maxNarrationContinuations: 0,
    unknown: true,
  }), { narration: false, interrupt: true, children: 'soft' })
})

test('prompt requires a strict visible-output envelope and keeps private reasoning hidden', () => {
  const text = buildPromptText({ narration: true, gate: false, interrupt: false })
  assert.match(text, /strict visible-output envelope/)
  assert.match(text, /withholds raw, unwrapped, malformed or misplaced text/)
  assert.match(text, /<dsh-voiceover kind="narration">/)
  assert.match(text, /<dsh-voiceover kind="final">/)
  assert.match(text, /one single line of polished, concrete, user-facing prose/)
  assert.match(text, /usually one sentence and at most 300 characters/)
  assert.match(text, /No line breaks, headings, lists, tables, code fences or quoted logs inside a narration envelope/)
  assert.match(text, /each reply must contain exactly one complete outer envelope/i)
  assert.match(text, /Do not wrap the envelope itself in backticks or a code fence/)
  assert.match(text, /Private reasoning belongs only in the native reasoning channel/)
  assert.match(text, /Never expose private working notes/)
  assert.match(text, /chain-of-thought/)
  assert.match(text, /thought-like or planning text inside an envelope is still leaked working material and will be rejected/)
  assert.match(text, /automatic output-repair notice/)
  assert.match(text, /do not quote or continue the discarded draft/i)
  assert.match(text, /plugin withholds your draft and ends the turn with a fixed user-facing fallback notice/)
  assert.match(text, /instead of exposing the text or turning the run into an error/)
  assert.doesNotMatch(text, /Do not narrate read-only actions/)
  assert.doesNotMatch(text, /Ask instead of guessing/)
})

test('prompt switches and cache-safe section format are retained', () => {
  assert.equal(buildPromptText({ narration: false, gate: false, interrupt: false }), '')
  const all = buildPromptText({ narration: true, gate: true, interrupt: true })
  assert.ok(all.startsWith('## dsh-voiceover policy'))
  assert.match(all, /^1\. Visible process narration/m)
  assert.match(all, /^2\. Ask instead of guessing/m)
  assert.match(all, /^3\. Gated irreversible actions/m)
  assert.match(all, /^4\. The newest instruction wins/m)
  const gateOnly = buildPromptText({ narration: false, gate: true, interrupt: false })
  assert.doesNotMatch(gateOnly, /Visible process narration/)
  assert.match(gateOnly, /^1\. Ask instead of guessing/m)
})

test('/narrator status reports enforcement and compact client presentation', () => {
  const runtime = makeRuntime()
  const command = createCommand({ runtime })
  const result = command.handler({ rawInput: 'status' })
  assert.equal(result.kind, 'success')
  assert.match(result.text, /强制门禁:.*最多拦截 2 次/)
  assert.match(result.text, /纯旁白回复:.*最多自动续行 2 次/)
  assert.match(result.text, /输出校验:.*强制可见输出信封.*最多自动重写 2 次.*仍不合规时隐藏原文并以安全降级说明收尾，不打断任务/)
  assert.match(result.text, /可见输出协议:.*带工具调用只放行单行短旁白.*无工具调用只放行最终答复/)
  assert.match(result.text, /过程呈现:.*紧凑旁白行.*foldedReplies=final.*仅保留最终回答/)
  assert.match(result.text, /旁白 narration: on/)
  const promptOnly = createCommand({ runtime: makeRuntime({ config: { maxNarrationContinuations: 0 } }) })
  assert.match(promptOnly.handler({ rawInput: 'status' }).text, /仅提示词（maxNarrationContinuations=0）/)
  const promptOnlyOutput = createCommand({ runtime: makeRuntime({ config: { maxOutputRetries: 0 } }) })
  assert.match(promptOnlyOutput.handler({ rawInput: 'status' }).text, /可见输出信封仍强制生效；maxOutputRetries=0 时不自动重试，违规原文仍被隐藏并以安全降级说明收尾/)
})

test('/narrator toggles persist only explicit overrides and reset clears them', () => {
  const previous = process.env.DSH_HOME
  const temporary = mkdtempSync(join(tmpdir(), 'dsh-voiceover-test-'))
  process.env.DSH_HOME = temporary
  try {
    const runtime = makeRuntime()
    runtime.overrides = {}
    runtime.rawConfig = {}
    runtime.setMany = function setMany(partial) {
      for (const [key, value] of Object.entries(partial)) {
        this.settings[key] = value
        this.overrides[key] = value
      }
      saveOverrides(this.overrides, makeLogger())
    }
    runtime.reset = function reset() {
      for (const key of Object.keys(this.overrides)) delete this.overrides[key]
      Object.assign(this.settings, { narration: true, gate: true, interrupt: true, children: 'report' })
      rmSync(join(temporary, 'narrator', 'state.json'), { force: true })
    }
    const command = createCommand({ runtime })
    assert.equal(command.handler({ rawInput: 'narration off' }).kind, 'success')
    assert.equal(runtime.settings.narration, false)
    assert.equal(runtime.overrides.gate, undefined)
    const path = join(temporary, 'narrator', 'state.json')
    assert.equal(existsSync(path), true)
    assert.match(readFileSync(path, 'utf8'), /"narration": false/)
    const off = command.handler({ rawInput: 'off' })
    assert.equal(off.kind, 'success')
    assert.match(off.text, /三开关已全部关闭/)
    assert.equal(command.handler({ rawInput: 'children bogus' }).kind, 'error')
    assert.equal(command.handler({ rawInput: 'nonsense' }).text.includes('用法:'), true)
    assert.equal(command.handler({ rawInput: 'reset' }).kind, 'success')
    assert.deepEqual(runtime.overrides, {})
    assert.equal(existsSync(path), false)
    assert.equal(runtime.settings.narration, true)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(temporary, { recursive: true, force: true })
  }
})
