/**
 * The human-facing `/narrator` command: status plus on/off controls for the
 * three behaviours, persisted so a restart keeps the user's choice.
 */
import { CHILDREN_MODES, SETTINGS_KEYS } from './config.js'

/** Command usage line shared by every parse error. */
const USAGE = '用法: /narrator status | on | off | narration on|off | gate on|off | interrupt on|off '
  + '| children report|soft|off | reset'

/** Human labels for the four settings. */
const LABELS = {
  narration: '旁白 narration',
  gate: '不确定先问 gate',
  interrupt: '插话即停 interrupt',
  children: '子代理 children',
}

/**
 * Render a boolean as a switch word.
 * @param {boolean} value - switch value.
 * @returns {string} `on` or `off`.
 */
function onOff(value) {
  return value ? 'on' : 'off'
}

/**
 * Where the effective value of one setting comes from.
 * @param {object} runtime - shared plugin state.
 * @param {string} key - setting name.
 * @returns {string} `/narrator`, `config`, or `默认`.
 */
function sourceOf(runtime, key) {
  if (runtime.overrides[key] !== undefined) return '/narrator'
  if (runtime.rawConfig[key] !== undefined) return 'config'
  return '默认'
}

/**
 * Multi-line status report.
 * @param {object} runtime - shared plugin state.
 * @returns {string} status text.
 */
function statusText(runtime) {
  const lines = ['Voiceover / dsh-voiceover 状态 / status']
  for (const key of SETTINGS_KEYS) {
    const value = key === 'children' ? runtime.settings.children : onOff(runtime.settings[key])
    const dormant = runtime.config.mode !== 'strict' && (key === 'gate' || key === 'interrupt' || key === 'children')
      ? '；仅 strict 模式生效'
      : ''
    lines.push(`- ${LABELS[key]}: ${value}（${sourceOf(runtime, key)}${dormant}）`)
  }
  if (runtime.config.mode === 'auxiliary') {
    lines.push('- 运行模式: auxiliary（辅助模型旁白）；主模型专注任务与工具，带工具调用的步骤由辅助模型生成单行旁白，最终答复原样通过；不拦截、不扣留、不重试、不替换任务结果')
    lines.push(runtime.settings.narration
      ? '- 旁白生成: 已开启；使用 DSH 辅助模型配置中的“旁白生成”槽位（默认跟随辅助模型）；失败或超时只省略旁白，不影响工具与最终答复'
      : '- 旁白生成: 已关闭；不调用辅助模型、不生成旁白，主模型流原样通过')
    lines.push('- 过程呈现: Web 客户端把中间助手正文渲染为紧凑旁白行；这只影响外观，最终答复保持原样')
    return lines.join('\n')
  }
  if (runtime.config.mode !== 'strict') {
    lines.push('- 运行模式: advisory（提醒与建议）；不拦截工具调用，不扣留、改写或替换模型回复，不强制重试，也不改变任务完成状态')
    lines.push(runtime.settings.narration
      ? '- 旁白建议: 已开启；以普通正文给出简短进度建议，不使用任何插件标签或信封，可自由忽略'
      : '- 旁白建议: 已关闭；不注入模型提示、过程样式或任何拦截')
    lines.push('- 过程呈现: Web 客户端把中间助手正文显示为紧凑旁白行；这只影响外观')
    return lines.join('\n')
  }
  lines.push('- 运行模式: strict（配置中显式启用）；以下为可选的严格防护')
  const limit = runtime.config.maxNarrationDenials
  lines.push(limit > 0
    ? `- 强制门禁: 每步工具调用前必须有可见正文；连续静默时最多拦截 ${limit} 次，再放行以防死锁`
    : '- 强制门禁: 仅提示词（maxNarrationDenials=0）')
  const continuations = runtime.config.maxNarrationContinuations
  lines.push(continuations > 0
    ? `- 纯旁白回复: 回合结束前检测到未完成的旁白或空回复时，最多自动续行 ${continuations} 次`
    : '- 纯旁白回复: 仅提示词（maxNarrationContinuations=0）')
  const outputRetries = runtime.config.maxOutputRetries
  lines.push(outputRetries > 0
    ? `- 输出校验: 提交前强制可见输出信封并复检内部草稿；违规或未完成输出最多自动重写 ${outputRetries} 次；仍不合规时隐藏原文并以安全降级说明收尾，不打断任务`
    : '- 输出校验: 可见输出信封仍强制生效；maxOutputRetries=0 时不自动重试，违规原文仍被隐藏并以安全降级说明收尾')
  lines.push('- 可见输出协议: 正文必须使用一个结构化信封；带工具调用只放行单行短旁白，无工具调用只放行最终答复；未验证的原始正文不进入会话')
  lines.push('- 过程呈现: Web 客户端把中间助手正文渲染为紧凑旁白行；配合原生 ui-chat.foldedReplies=final，完成后仅保留最终回答')
  return lines.join('\n')
}

/**
 * Parse and apply one `/narrator` invocation.
 * @param {object} runtime - shared plugin state.
 * @param {unknown} rawInput - text after the command name.
 * @returns {{kind: 'success'|'error', text: string}} command result.
 */
function handle(runtime, rawInput) {
  const raw = typeof rawInput === 'string' ? rawInput.trim() : ''
  if (raw.length === 0 || raw.toLowerCase() === 'status') {
    return { kind: 'success', text: statusText(runtime) }
  }
  const parts = raw.toLowerCase().split(/\s+/).filter(Boolean)
  const verb = parts[0]
  const value = parts[1]

  if (verb === 'on' || verb === 'off') {
    const enabled = verb === 'on'
    runtime.setMany({ narration: enabled, gate: enabled, interrupt: enabled })
    const suffix = runtime.config.mode === 'strict'
      ? ''
      : runtime.config.mode === 'auxiliary'
        ? '（auxiliary 模式下 narration 控制辅助旁白，其余开关仅 strict 模式生效）'
        : '（advisory 模式下只有提醒建议生效）'
    return { kind: 'success', text: `Voiceover 三开关已全部${enabled ? '开启' : '关闭'}${suffix}。\n${statusText(runtime)}` }
  }

  if (verb === 'reset') {
    runtime.reset()
    return { kind: 'success', text: `Voiceover 已恢复配置默认值。\n${statusText(runtime)}` }
  }

  if (SETTINGS_KEYS.includes(verb)) {
    if (verb === 'children') {
      if (!CHILDREN_MODES.includes(value)) {
        return { kind: 'error', text: `children 必须是 ${CHILDREN_MODES.join(' | ')}。\n${USAGE}` }
      }
      runtime.setMany({ children: value })
      return { kind: 'success', text: statusText(runtime) }
    }
    if (value !== 'on' && value !== 'off') return { kind: 'error', text: USAGE }
    runtime.setMany({ [verb]: value === 'on' })
    return { kind: 'success', text: statusText(runtime) }
  }

  return { kind: 'error', text: USAGE }
}

/**
 * Create the command definition registered on `ctx.commands`.
 * @param {{runtime: object}} options - shared plugin state.
 * @returns {object} command definition passed to `ctx.commands.register`.
 */
export function createCommand({ runtime }) {
  return {
    name: 'narrator',
    description: 'dsh-voiceover：默认由辅助模型生成简短旁白，不拦截、不扣留、不替换回复：查看与控制',
    input: { hint: 'status | on | off | gate on|off | interrupt on|off | narration on|off | children report|soft|off | reset' },
    handler(invocation) {
      try {
        return handle(runtime, invocation?.rawInput)
      } catch (error) {
        return { kind: 'error', text: `dsh-voiceover: ${error?.message ?? String(error)}` }
      }
    },
  }
}
