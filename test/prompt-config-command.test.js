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

test('prompt requires short in-process narration while keeping the final report clean', () => {
  const text = buildPromptText({ narration: true, gate: false, interrupt: false })
  assert.match(text, /compact progress commentary inside the execution process/)
  assert.match(text, /usually one sentence, at most two/)
  assert.match(text, /do NOT replay the process narration/)
  assert.match(text, /FINAL BODY CONFIRMATION \(REQUIRED\)/)
  assert.match(text, /ALSO call the tool confirm_final_body/)
  assert.match(text, /commits only the visible text as the final answer/)
  assert.match(text, /Never send a text-only reply with neither a real tool call nor confirm_final_body/)
  assert.match(text, /call confirm_final_body alone in the next reply to confirm that immediately previous candidate/)
  assert.match(text, /does not fail the turn with an error/)
  assert.match(text, /write the brief narration and issue the intended (?:REAL )?tool call\(s\) together in the SAME reply/)
  assert.match(text, /Never expose private working notes/)
  assert.match(text, /automatic output-repair notice/)
  assert.match(text, /do not quote or continue the discarded draft/)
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
  assert.match(result.text, /输出校验:.*confirm_final_body.*最多自动重写 2 次.*超出预算时暂扣并用固定安全说明正常收尾（不报错）/)
  assert.match(result.text, /过程呈现:.*紧凑旁白行.*foldedReplies=final.*仅保留最终回答/)
  assert.match(result.text, /旁白 narration: on/)
  const promptOnly = createCommand({ runtime: makeRuntime({ config: { maxNarrationContinuations: 0 } }) })
  assert.match(promptOnly.handler({ rawInput: 'status' }).text, /仅提示词（maxNarrationContinuations=0）/)
  const promptOnlyOutput = createCommand({ runtime: makeRuntime({ config: { maxOutputRetries: 0 } }) })
  assert.match(promptOnlyOutput.handler({ rawInput: 'status' }).text, /直接暂扣并用固定安全说明正常收尾（不报错）/)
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
