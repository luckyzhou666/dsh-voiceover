/**
 * Recover from an assistant reply that contains only process narration.
 *
 * A tool-less assistant reply normally ends the turn. That is correct for a
 * real final report, but a model can occasionally send its "I'll check next"
 * sentence by itself. The tool-pre-execute gate never runs in that case.
 * Here we observe the public `agent/turn-stopping` boundary and, for an
 * obvious unfinished narration or an empty visible reply, steer the agent
 * once more inside the same turn. The recovery is bounded per turn and
 * fail-open so it can never trap the agent in a loop.
 *
 * Since 0.4.5 the Chinese heuristics also recognise single-character action
 * verbs in direct plans ("我写个…"), actions introduced after a colon
 * ("…：先看…"), and short object-before-verb constructions ("我继续把…拆开").
 * Completed reports, questions, hand-offs and normal sign-offs are excluded.
 */
import { contextMessage } from './messages.js'
import { refreshAssistantStep, stepIdentity } from './narration.js'
import { OUTPUT_ENVELOPE_GUIDANCE } from './output-protocol.js'

const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g

const CN_ACTION = '(?:检查|查看|读取|读一下|看看|看一下|查一下|查查|排查|分析|确认|核实|验证|测试|运行|执行|跑一下|试一下|修改|修复|改动|编辑|更新|补写|补充|补上|添加|创建|生成|重写|替换|调整|清理|安装|重装|构建|编译|打包|发布|推送|提交|下载|解压|提取|定位|处理|禁用|启用|搜索|查找|列出|打开|追踪|部署|研究|编写|搭建|整理|迁移|扫描|拆开|拆解|拆|写|看|查|读|跑|试|测|找|连|取|拉|装|删|补|建|调|换|搬|存|抓|扫|截|画|问|核|验)'
const CN_MODAL = '(?:先来|先去|来帮你|来给你|来为你|先帮你|先给你|先为你|帮你|给你|为你|先|现在|马上|接下来|下一步|这就|正在|立刻|立即|准备|将|会|要|来|去|开始|继续|重新|仔细|快速|顺便|也|还|再)'
const CN_FIRST_PERSON = new RegExp(`(?:我|我们|咱们)(?:${CN_MODAL}){1,4}${CN_ACTION}(?!了|过|完|完毕)`)
// "我写个小脚本" / "我跑一次测试" announce an immediate action without a
// modal. The aspect/measure word distinguishes an intent from a completed
// report such as "我写了…" or "我运行了…".
const CN_DIRECT = new RegExp(`(?:我|我们|咱们)${CN_ACTION}(?:一下|下|看看|个|一个|一段|段|一份|份|一次|遍)`)
const CN_PROPOSAL = new RegExp(`(?:让我|让我们)(?:先|来|去|马上|现在|开始)?${CN_ACTION}(?!了|过|完|完毕)`)
const CN_TEMPORAL = new RegExp(`(?:^|[。！!；;，,：:\\n])\\s*(?:现在|接下来|下一步|下面|随后|然后|接着|首先|开始|准备|即将|待会|稍后|正在|这就|马上|立刻|立即|继续|再|先|来|最后|同时|顺便|并)(?:先|来|去|开始|继续|再|就){0,2}${CN_ACTION}(?!了|过|完|完毕)`)
// "我继续把系统提示按段落拆开" puts an object before the verb. Require a
// modal and then an actual action after a short object, so closing remarks
// such as "我会把结果发给你" are not treated as narration.
const CN_BA = new RegExp(`(?:我|我们|咱们)(?:${CN_MODAL}){1,4}(?:把|将)[^，。！？；;：:\\n]{1,24}?${CN_ACTION}`)

const EN_VERB = '(?:check|inspect|read|look at|look into|look up|search(?: for)?|find|examine|review|trace|scan|grep|open|fix|patch|modify|edit|update|change|write|add|remove|delete|create|generate|refactor|run|execute|test|verify|validate|build|compile|package|install|reinstall|download|extract|publish|push|commit|release|debug|investigate|analy[sz]e|diagnose|confirm|locate|try|attempt|handle|address|clean(?: up)?|rewrite|replace|adjust|tune|deploy|take a (?:quick )?look(?: at)?|apply)'
const EN_FUTURE = new RegExp(
  `\\b(?:i|we)(?:'ll|\\s+will|\\s+shall|'m\\s+going\\s+to|'m\\s+about\\s+to|'re\\s+going\\s+to|'re\\s+about\\s+to|\\s+am\\s+going\\s+to|\\s+are\\s+going\\s+to|\\s+am\\s+about\\s+to|\\s+are\\s+about\\s+to)\\s+`
  + `(?:(?:now|first|also|quickly|just|carefully|next)\\s+){0,2}(?:go\\s+ahead\\s+and\\s+|try\\s+to\\s+|start\\s+by\\s+)?(?:${EN_VERB})\\b`,
)
const EN_LET = new RegExp(`\\b(?:let me|let's)\\s+(?:first\\s+|quickly\\s+|just\\s+|go ahead and\\s+)?(?:${EN_VERB})\\b`)
const EN_PROGRESSIVE = /\b(?:i'm|i am|we're|we are)\s+(?:now\s+|currently\s+|just\s+)?(?:checking|inspecting|reading|looking\s+(?:at|into|up)|searching|examining|reviewing|tracing|scanning|running|executing|testing|verifying|validating|fixing|patching|modifying|editing|updating|writing|adding|creating|generating|refactoring|building|compiling|packaging|installing|downloading|extracting|publishing|pushing|debugging|investigating|analyzing|diagnosing|locating|handling|addressing|cleaning|rewriting|replacing|adjusting|deploying)\b/
const EN_NOW_PROGRESSIVE = /(?:^|[.!?\n]\s*)(?:now\s+|next,?\s+)(?:checking|inspecting|reading|searching|running|testing|verifying|fixing|updating|editing|investigating|analy[sz]ing|reviewing)\b/

// A standalone progress note is short plain prose. Long reports, structured
// deliverables and hand-offs that ask the user to act are much more likely to
// be intentional stopping points, even if they mention a later step.
const MAX_NARRATION_CHARS = 300
const STRUCTURED_MARKDOWN = /(?:^|\n)\s{0,3}(?:#{1,6}\s|[-*+]\s+|\d+[.)]\s+|>\s|\|)/
const CN_HANDOFF = /(?:回我(?:一句|一声|一下)?|告诉我|发给我|给我(?:发|项目|截图|路径|文件|账号|名称|地址)|等你|您先|你先|请(?:你|您|先|用|把)?[^。！？\n]{0,32}(?:登录|确认|回复|发我|告诉我|打开|回我))/
const EN_HANDOFF = /\b(?:let me know|(?:once|after|when) you(?:'ve| have)? (?:logged|signed|confirmed|replied|sent|done|finished)|please [^.!?\n]{0,50}\b(?:log ?in|sign ?in|confirm|reply|send|share|tell me|provide|open|paste|try))\b/

function warn(logger, message, error) {
  if (logger && typeof logger.warn === 'function') {
    logger.warn(`dsh-voiceover: ${message}: ${error?.message ?? String(error)}`)
  }
}

/**
 * Heuristic for prose that announces work still to come instead of reporting
 * a finished result. It deliberately ignores hidden reasoning; callers pass
 * only the assistant's visible text. Completed forms ("已检查", "checked")
 * and normal question-ending replies are not treated as unfinished.
 *
 * @param {unknown} value - visible assistant text.
 * @returns {boolean} whether the text looks like an unfinished narration.
 */
export function looksLikeUnfinishedNarration(value) {
  if (typeof value !== 'string') return false
  let prose = value.replace(ZERO_WIDTH, '').replace(/\r\n?/g, '\n').trim()
  if (prose.length === 0) return false
  // Code blocks are usually part of a real deliverable; inspect only the
  // prose that precedes them.
  const fence = prose.indexOf('```')
  if (fence === 0) return false
  if (fence > 0) prose = prose.slice(0, fence)
  prose = prose.trim()
  if (prose.length === 0) return false
  if (prose.length > MAX_NARRATION_CHARS) return false
  if (STRUCTURED_MARKDOWN.test(prose)) return false
  // A reply that asks the user something is a legitimate stopping point.
  if (/[?？]["”'’\s]*$/.test(prose)) return false
  if (CN_HANDOFF.test(prose)) return false
  if (EN_HANDOFF.test(prose.replace(/[’‘]/g, "'").toLowerCase())) return false

  // Do not classify quoted examples or inline formatting as the model's own
  // live announcement.
  const plain = prose
    .replace(/“[^”]{0,240}”|"[^"\n]{1,240}"|「[^」]{0,240}」|『[^』]{0,240}』/g, ' ')
    .replace(/`/g, '')
    .replace(/\*\*|__/g, '')
    .slice(0, 640)
  if (CN_FIRST_PERSON.test(plain) || CN_DIRECT.test(plain) || CN_PROPOSAL.test(plain) || CN_TEMPORAL.test(plain) || CN_BA.test(plain)) {
    return true
  }
  const english = plain.replace(/[’‘]/g, "'").toLowerCase()
  return EN_FUTURE.test(english)
    || EN_LET.test(english)
    || EN_PROGRESSIVE.test(english)
    || EN_NOW_PROGRESSIVE.test(english)
}

function noticeFor(kind, attempt, limit) {
  const opening = kind === 'empty'
    ? 'Your previous reply contained no user-visible answer and no tool call, so the turn was about to end.'
    : 'Your previous reply was only process narration / a promise of future work, with no tool call, so the turn was about to end.'
  return `${opening} `
    + 'Continue the assigned task now. In the SAME next reply: if there is still work to do, use the narration '
    + 'envelope together with the intended tool call(s); if the task is actually complete, do not call tools and '
    + 'deliver the complete final answer inside the final envelope, with concrete results instead of a progress update. '
    + OUTPUT_ENVELOPE_GUIDANCE + ' '
    + 'Never send narration alone. Do not mention this recovery notice to the user. '
    + `(Automatic continuation ${attempt}/${limit}.)`
}

/**
 * Create the bounded narration-only recovery guard.
 * @param {{runtime: object, agents: {get: Function}, logger?: object}} options - shared state.
 */
export function createContinuationGuard({ runtime, agents, logger }) {
  return {
    /**
     * Observe the public turn boundary. If the model announced unfinished
     * work without calling a tool, steer one visible continuation notice into
     * the same turn. Returns whether a continuation was queued.
     * @param {{agent: object, turn: number, signal?: AbortSignal}} payload - turn-stopping payload.
     * @returns {Promise<boolean>} whether a continuation was queued.
     */
    async onTurnStopping(payload) {
      let state
      try {
        if (!runtime.settings.narration) return false
        const limit = runtime.config.maxNarrationContinuations
        if (!Number.isInteger(limit) || limit <= 0) return false
        const agent = payload?.agent
        if (!agent || typeof agent.steer !== 'function') return false
        if (payload.signal?.aborted) return false
        const depth = agent.session?.header?.delegationDepth
        if (typeof depth === 'number' && depth > 0) return false
        // Another listener has already queued work in this turn.
        if (Array.isArray(agent.inbox?.nextStep) && agent.inbox.nextStep.length > 0) return false

        state = agents.get(agent)
        const assistant = await refreshAssistantStep(agent.session, state, logger)
        if (!assistant) return false
        if (assistant.turn !== payload.turn) return false
        // Tool-calling steps are checked by the pre-execute narration gate.
        if (assistant.hasToolCalls) return false

        const text = typeof assistant.text === 'string' ? assistant.text.trim() : ''
        const kind = text.length === 0 ? 'empty' : (looksLikeUnfinishedNarration(text) ? 'narration' : null)
        if (kind === null) return false

        const id = stepIdentity(assistant)
        if (state.continuationLastStep === id) return false
        if (state.continuationCount >= limit) {
          state.continuationLastStep = id
          if (!state.continuationWarned) {
            state.continuationWarned = true
            if (logger && typeof logger.warn === 'function') {
              logger.warn(`dsh-voiceover: narration-only recovery reached its ${limit}-attempt limit for this turn; allowing the turn to finish`)
            }
          }
          return false
        }

        // The turn can be interrupted while the session log is being read.
        if (payload.signal?.aborted) return false
        if (Array.isArray(agent.inbox?.nextStep) && agent.inbox.nextStep.length > 0) return false
        const attempt = state.continuationCount + 1
        const notice = contextMessage(noticeFor(kind, attempt, limit), 'voiceover continuation')
        try {
          agent.steer(notice)
        } catch (error) {
          warn(logger, 'failed to request narration-only continuation', error)
          return false
        }
        state.continuationCount = attempt
        state.continuationLastStep = id
        return true
      } catch (error) {
        warn(logger, 'narration-only continuation failed', error)
        return false
      }
    },
  }
}
