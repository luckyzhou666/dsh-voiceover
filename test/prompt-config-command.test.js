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

test('configuration defaults to non-blocking strict display and validates budgets and modes', () => {
  const config = normalizeConfig(undefined)
  assert.equal(config.mode, 'strict')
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
  assert.throws(() => normalizeConfig({ mode: 'auto' }), /config\.mode must be one of strict, advisory, auxiliary/)
  assert.equal(normalizeConfig({ mode: 'auxiliary' }).mode, 'auxiliary')
  assert.equal(normalizeConfig({ mode: 'advisory' }).mode, 'advisory')
  assert.equal(normalizeConfig({ mode: 'strict' }).mode, 'strict')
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

test('advisory prompt is ordinary optional guidance without tags, interception or fallback', () => {
  const text = buildPromptText({ mode: 'advisory', narration: true, gate: true, interrupt: true })
  assert.match(text, /^## dsh-voiceover suggestions \(optional reminders, not enforced\)/)
  assert.match(text, /Brief progress narration is welcome but optional/)
  assert.match(text, /ordinary visible assistant text/)
  assert.match(text, /no plugin-specific tags, envelopes, labels/)
  assert.match(text, /Do not repeat a step just to add narration/)
  assert.match(text, /Keep private reasoning.*native hidden reasoning channel/)
  assert.doesNotMatch(text, /<dsh-voiceover|NARRATOR-NO-NARRATION|NARRATOR-GATE|withheld|withholds|fallback|MUST|automatic output-repair/)
  assert.equal(buildPromptText({ mode: 'advisory', narration: false, gate: true, interrupt: true }), '')
  assert.ok(buildPromptText({ mode: 'advisory', narration: true, gate: false, interrupt: false }).includes('optional reminders'))
})

test('auxiliary prompt explains who writes narration and leaves the final answer unchanged', () => {
  const text = buildPromptText({ mode: 'auxiliary', narration: true, gate: true, interrupt: true })
  assert.match(text, /^## dsh-voiceover auxiliary narration/)
  assert.match(text, /A separate auxiliary model writes the brief process narration/)
  assert.match(text, /Focus on completing the task and calling the tools you need/)
  assert.match(text, /discarded and replaced by one short narration/)
  assert.match(text, /never blocks, retries or replaces your tool calls/)
  assert.match(text, /Keep private reasoning.*native hidden reasoning channel/)
  assert.match(text, /final answer normally in visible text; it is shown unchanged/)
  assert.doesNotMatch(text, /<dsh-voiceover|NARRATOR-|withholds|withheld|fallback|MUST|automatic output-repair/)
  assert.equal(buildPromptText({ mode: 'auxiliary', narration: false, gate: true, interrupt: true }), '')
})

test('strict default states a non-blocking display envelope, privacy boundary and fail-open completion', () => {
  const text = buildPromptText({ mode: 'strict', narration: true, gate: false, interrupt: false })
  assert.match(text, /^## dsh-voiceover visible output display \(non-blocking strict\)/)
  assert.match(text, /Visible output display envelope \(non-blocking\)/)
  assert.match(text, /START EVERY TOOL STEP WITH NARRATION/)
  assert.match(text, /before emitting the tool calls/)
  assert.match(text, /every planned tool call, including quick checks/)
  assert.match(text, /each tool-calling step gets its own fresh, specific sentence/)
  assert.match(text, /Every main-model step includes a short reminder/)
  assert.match(text, /<dsh-voiceover kind="narration">/)
  assert.match(text, /<dsh-voiceover kind="final">/)
  assert.match(text, /single line of polished, concrete, user-facing prose/)
  assert.match(text, /usually one sentence and at most 300 characters/)
  assert.match(text, /no line breaks, headings, lists, tables, code fences or quoted logs/)
  assert.match(text, /its first and only visible text is exactly one complete envelope/)
  assert.match(text, /Do not wrap the envelope itself in backticks or a code fence/)
  assert.match(text, /PRIVACY: keep private reasoning, working notes, self-corrections/)
  assert.match(text, /chain-of-thought/)
  assert.match(text, /Put them only in the native reasoning channel/)
  assert.match(text, /DISPLAY ONLY/)
  assert.match(text, /Tool calls always execute normally/)
  assert.match(text, /never blocked, retried or replaced because of prose formatting/)
  assert.match(text, /hides that step's visible text and omits that narration without showing a placeholder while the tools keep running/)
  assert.doesNotMatch(text, /neutral progress note|shows a neutral/)
  assert.match(text, /original reply is handed to DSH unchanged with a format warning/)
  assert.match(text, /task still finishes normally/)
  assert.match(text, /do not quote or continue the discarded draft/i)
  assert.doesNotMatch(text, /fixed user-facing fallback notice|withheld from the user|will be rejected|withholds raw/)
})

test('narration off removes the strict display prompt and prompt stays a single cache-safe section', () => {
  assert.equal(buildPromptText({ mode: 'strict', narration: false, gate: false, interrupt: false }), '')
  const all = buildPromptText({ mode: 'strict', narration: true, gate: true, interrupt: true })
  assert.ok(all.startsWith('## dsh-voiceover visible output display (non-blocking strict)'))
  assert.match(all, /^1\. Visible output display envelope/m)
  assert.equal(all.split('## dsh-voiceover').length, 2, 'exactly one prompt section')
  assert.equal(all, buildPromptText({ mode: 'strict', narration: true }))
})

test('/narrator status reports the default non-blocking strict display layer and its budgets', () => {
  const runtime = makeRuntime()
  const command = createCommand({ runtime })
  const result = command.handler({ rawInput: 'status' })
  assert.equal(result.kind, 'success')
  assert.match(result.text, /运行模式: strict（非阻塞展示层）；格式校验只影响可见正文的展示，工具调用始终放行，任务不因旁白格式失败/)
  assert.match(result.text, /带工具步骤: 合法旁白信封只显示内部短句；缺省或格式不对时隐藏该步主模型正文并省略该步旁白，不生成占位提示，不回写、不重试、不阻断工具/)
  assert.match(result.text, /最终答复: 无工具调用的候选最终回复若不符合展示信封，最多自动重写 2 次；耗尽后把真实回复原样交给 DSH 收尾（可能带格式警告），不抛错、不替换固定降级文案，任务正常完成/)
  assert.match(result.text, /透明兜底: 格式判断或内部展示逻辑发生异常时原样放行，只记录诊断；插件不会把普通会话变成运行错误/)
  assert.match(result.text, /逐步提醒: 开启旁白时，每个主模型步骤前追加一条普通用户角色提醒/)
  assert.match(result.text, /只提示如何写合法旁白信封，不拦截、不伪造旁白、不改工具、不阻断任务/)
  assert.match(result.text, /过程呈现: Web 客户端把中间助手正文渲染为紧凑旁白行/)
  assert.match(result.text, /旁白 narration: on（默认）/)
  assert.match(result.text, /gate: on（默认）/)
  assert.doesNotMatch(result.text, /强制门禁:|安全降级说明收尾/)
  const narrationOff = createCommand({ runtime: makeRuntime({ settings: { narration: false } }) })
  assert.match(narrationOff.handler({ rawInput: 'status' }).text, /带工具步骤: 旁白展示已关闭；工具调用照常执行，主模型过程正文不展示/)
})

test('/narrator status for explicit advisory still reports suggestion-only behavior', () => {
  const runtime = makeRuntime({ config: { mode: 'advisory' } })
  const command = createCommand({ runtime })
  const result = command.handler({ rawInput: 'status' })
  assert.equal(result.kind, 'success')
  assert.match(result.text, /运行模式: advisory（提醒与建议）；不拦截工具调用，不扣留、改写或替换模型回复，不强制重试/)
  assert.match(result.text, /旁白建议: 已开启；以普通正文给出简短进度建议，不使用任何插件标签或信封/)
  assert.match(result.text, /过程呈现:.*紧凑旁白行；这只影响外观/)
  assert.match(result.text, /旁白 narration: on/)
  assert.doesNotMatch(result.text, /强制门禁:|最多自动重写|安全降级/)
  const narrationOff = createCommand({ runtime: makeRuntime({ config: { mode: 'advisory' }, settings: { narration: false } }) })
  assert.match(narrationOff.handler({ rawInput: 'status' }).text, /旁白建议: 已关闭；不注入模型提示、过程样式或任何拦截/)
})

test('/narrator status labels legacy controls as strict-only in advisory and auxiliary modes', () => {
  for (const mode of ['advisory', 'auxiliary']) {
    const status = createCommand({ runtime: makeRuntime({ config: { mode, narration: true } }) }).handler({ rawInput: 'status' }).text
    assert.match(status, /gate: on（默认；仅 strict 模式生效）/)
    assert.match(status, /choose — only strict|interrupt: on（默认；仅 strict 模式生效）|children: report（默认；仅 strict 模式生效）/)
  }
})

test('/narrator status reports zero repair budget and auxiliary opt-in status accurately', () => {
  const strict = makeRuntime({ config: { mode: 'strict' } })
  const strictStatus = createCommand({ runtime: strict }).handler({ rawInput: 'status' }).text
  assert.match(strictStatus, /运行模式: strict（非阻塞展示层）/)
  const promptOnlyOutput = createCommand({ runtime: makeRuntime({ config: { mode: 'strict', maxOutputRetries: 0 } }) })
  assert.match(promptOnlyOutput.handler({ rawInput: 'status' }).text, /最终答复: maxOutputRetries=0 时不自动重写；仍不符合展示信封的真实回复原样交给 DSH 收尾并附格式警告，不抛错、不替换固定文案，任务正常完成/)
  const auxiliary = createCommand({ runtime: makeRuntime({ config: { mode: 'auxiliary' } }) })
  const auxiliaryStatus = auxiliary.handler({ rawInput: 'status' }).text
  assert.match(auxiliaryStatus, /运行模式: auxiliary（辅助模型旁白）；主模型专注任务与工具.*最终答复原样通过.*不拦截、不扣留、不重试、不替换任务结果/)
  assert.match(auxiliaryStatus, /旁白生成: 已开启；使用 DSH 辅助模型配置中的“旁白生成”槽位/)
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
