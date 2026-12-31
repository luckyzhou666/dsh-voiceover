import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgentState } from '../lib/agents.js'
import { createContinuationGuard, looksLikeUnfinishedNarration } from '../lib/continuation.js'
import { createGate } from '../lib/gate.js'
import { apply as applyPlugin } from '../lib/index.js'
import { assistantEvent, createSession, makeAgent, makeLogger, makeRuntime } from '../support/helpers.js'

function makeSteerAgent(session, options = {}) {
  const agent = makeAgent(session, options)
  agent.inbox = { nextStep: [] }
  agent.steerCalls = []
  agent.steer = message => { agent.steerCalls.push(message) }
  return agent
}

function textEvent(seq, text, options = {}) {
  return assistantEvent(seq, { ...options, content: [{ type: 'text', text }] })
}

function stopping(agent, turn = 1, signal = new AbortController().signal) {
  return { agent, turn, signal }
}

test('classifier recognises unfinished narration in real failure samples', () => {
  const positives = [
    '我先检查插件最新的提示词、旁白门禁和本机安装状态，确认模型是在什么情况下把过程旁白变成了普通正文，再针对这个入口修复并补测试。',
    '你这句话说明了根因：我上一条回复只写了“我先检查……”却没有随附工具调用，结果这句旁白被当成了独立回复并结束了回合。现在我会读取提示词、门禁和会话事件，确认如何拦住这种“只有旁白、没有动作或结论”的空转回复。',
    '收到。我先把旁白门禁禁用，避免它继续影响当前会话；处理完根因并通过验证后再启用。先定位当前 `dsh-voiceover` 的配置与禁用入口。',
    '好的，我先检查一下配置文件。',
    '接下来开始运行测试。',
    '我先看一下日志。',
    '收到，我这就处理。',
    '让我先看看日志。',
    '正在检查会话记录。',
    "I'll inspect the prompt and add a guard.",
    'I will now run the test suite.',
    'Let me check the configuration first.',
    'Now checking the session events.',
    "I'm going to fix the hook.",
    "We're updating the docs next.",
    "First, I'll verify the package.",
    // Real recurrence: a tool-less step announced a small script and the next
    // lookups. The single-character verbs and the colon clause are meaningful.
    ' 主进程包是单行压缩代码，我写个小脚本按关键字截取上下文：先看 `new Tray`、`setToolTip`、`trayMenuThreads` 这些托盘相关调用。',
    '系统提示约 34.8K 字符，是大头。我继续把系统提示按段落拆开，看各段占比和有没有重复。',
    '手机还是这个地址。我先连上它，看看当前停在哪个界面、有没有在充电，再决定怎么唤醒。',
    '已确认手机在充电。我先跑离线自检，再唤醒并打开富民，做启动前预检。',
    '基础检查已完成。最后确认一下当前加载的是新版本，而不是旧版。',
    '我写一个小脚本验证解析结果。',
    '我再读一遍配置，看看差异在哪里。',
  ]
  for (const text of positives) assert.equal(looksLikeUnfinishedNarration(text), true, text)
})

test('classifier leaves final reports, questions, code and acknowledgements alone', () => {
  const negatives = [
    '已修复。停止及失败回合现在会默认折叠旁白，38 项测试全部通过。',
    '我已检查配置并完成修复。',
    'Done. All 38 tests pass and the fix is installed.',
    '需要我继续修改吗？',
    '你可以运行 npm test 验证。',
    '收到。',
    '好',
    '```js\nconst x = 1\n```',
    'Here is the result:\n```js\nconsole.log(1)\n```',
    "Let me know if you need anything else.",
    "I'll summarize the results for you.",
    '如果需要，我会继续协助。',
    '安装完成，测试通过。以下是完整报告：' + '结果与说明。'.repeat(58) + '我会继续观察。',
    '调试窗口已打开，请用第二个账号登录，进入控制台后回我一句已登录。我会读取并绑定它，然后打开下一个窗口。',
    '当前进度：**核心功能已实现并完成实机验证。**\n- **已完成**：路由测试通过\n- **待办**：我会重新加载插件并验证。',
    'Please log in with the second account and reply when ready. I will inspect the saved profile and continue.',
    '收到，稍后我会继续观察运行情况。请先按上面的步骤操作。',
    // Completed work often uses the same verb without an intent marker.
    '我写了个小脚本，结果已经保存在报告中。',
    '我运行了全部测试，65 项通过。',
    '我把问题修好了，测试全部通过。',
    '我已经写完脚本，下面是完整结果。',
    '后续再改用可靠方式让会话加载新版。',
    '你好！我是编码代理。你想让我做点什么？比如读写文件、跑脚本、查资料、做表格，或者处理这个项目都行。',
    '我会把结果发给你。',
    '',
    '   ',
    null,
  ]
  for (const text of negatives) assert.equal(looksLikeUnfinishedNarration(text), false, String(text))
})

test('narration-only reply queues a visible next-step notice in the same turn', async () => {
  const session = createSession([textEvent(0, '我先检查插件配置。')])
  const agent = makeSteerAgent(session)
  const agents = createAgentState()
  const guard = createContinuationGuard({ runtime: makeRuntime(), agents, logger: makeLogger() })
  assert.equal(await guard.onTurnStopping(stopping(agent)), true)
  assert.equal(agent.steerCalls.length, 1)
  const notice = agent.steerCalls[0]
  assert.equal(notice.role, 'user')
  assert.deepEqual(notice.source, { kind: 'narrator', form: 'notice', summary: 'voiceover continuation' })
  assert.match(notice.content[0].text, /was only process narration/)
  assert.match(notice.content[0].text, /Automatic continuation 1\/2/)
  assert.match(notice.content[0].text, /Never send narration alone/)
})

test('empty or reasoning-only reply is continued once without counting hidden text as an answer', async () => {
  const session = createSession([
    assistantEvent(0, { content: [{ type: 'reasoning', text: 'I should inspect the plugin next.' }] }),
  ])
  const agent = makeSteerAgent(session)
  const runtime = makeRuntime()
  const agents = createAgentState()
  const guard = createContinuationGuard({ runtime, agents, logger: makeLogger() })
  assert.equal(await guard.onTurnStopping(stopping(agent)), true)
  assert.equal(agent.steerCalls.length, 1)
  assert.match(agent.steerCalls[0].content[0].text, /no user-visible answer and no tool call/)
  assert.equal(agents.get(agent).continuationCount, 1)
  assert.equal(agents.get(agent).lastAssistant.text, '')
  assert.equal(agents.get(agent).lastAssistant.hasToolCalls, false)
  // A short real answer is not an empty reply.
  session.push(textEvent(1, '好', { step: 7 }))
  assert.equal(await guard.onTurnStopping(stopping(agent)), false)
  assert.equal(agent.steerCalls.length, 1)
})

test('completed answers, tool-calling steps, questions and other turns are not steered', async () => {
  const cases = [
    textEvent(0, '已完成修复，38 项测试全部通过。'),
    assistantEvent(0, {
      content: [
        { type: 'text', text: '我先检查配置。' },
        { type: 'tool-call', id: 'call-1', name: 'read', arguments: '{}' },
      ],
    }),
    textEvent(0, '还要我继续检查吗？'),
    textEvent(0, '我先检查配置。', { turn: 2 }),
  ]
  for (const event of cases) {
    const agent = makeSteerAgent(createSession([event]))
    const guard = createContinuationGuard({ runtime: makeRuntime(), agents: createAgentState() })
    assert.equal(await guard.onTurnStopping(stopping(agent, 1)), false)
    assert.equal(agent.steerCalls.length, 0)
  }
})

test('disabled switch, zero budget, child agents, aborted signal, queued inbox and duplicate boundary call are no-ops', async () => {
  const makeCase = async (runtimeOptions = {}, agentOptions = {}, setup = () => {}) => {
    const agent = makeSteerAgent(createSession([textEvent(0, '我先检查配置。')]), agentOptions)
    setup(agent)
    const runtime = makeRuntime(runtimeOptions)
    const guard = createContinuationGuard({ runtime, agents: createAgentState() })
    return { agent, runtime, guard }
  }

  const disabled = await makeCase({ settings: { narration: false } })
  assert.equal(await disabled.guard.onTurnStopping(stopping(disabled.agent)), false)
  assert.equal(disabled.agent.steerCalls.length, 0)

  const zero = await makeCase({ config: { maxNarrationContinuations: 0 } })
  assert.equal(await zero.guard.onTurnStopping(stopping(zero.agent)), false)
  assert.equal(zero.agent.steerCalls.length, 0)

  const child = await makeCase({}, { depth: 1 })
  assert.equal(await child.guard.onTurnStopping(stopping(child.agent)), false)
  assert.equal(child.agent.steerCalls.length, 0)

  const aborted = await makeCase({}, {}, () => {})
  const controller = new AbortController()
  controller.abort()
  assert.equal(await aborted.guard.onTurnStopping(stopping(aborted.agent, 1, controller.signal)), false)
  assert.equal(aborted.agent.steerCalls.length, 0)

  const queued = await makeCase({}, {}, agent => { agent.inbox.nextStep.push({ id: 'other' }) })
  assert.equal(await queued.guard.onTurnStopping(stopping(queued.agent)), false)
  assert.equal(queued.agent.steerCalls.length, 0)

  const duplicate = await makeCase()
  assert.equal(await duplicate.guard.onTurnStopping(stopping(duplicate.agent)), true)
  assert.equal(await duplicate.guard.onTurnStopping(stopping(duplicate.agent)), false)
  assert.equal(duplicate.agent.steerCalls.length, 1)
  assert.equal(duplicate.runtime.config.maxNarrationContinuations, 2)
})

test('recovery is strictly bounded per turn, warns once, and resets through the gate on a new turn', async () => {
  const runtime = makeRuntime({ config: { maxNarrationContinuations: 1 } })
  const agents = createAgentState()
  const logger = makeLogger()
  const gate = createGate({ runtime, agents, logger })
  const guard = createContinuationGuard({ runtime, agents, logger })
  const session = createSession([textEvent(0, '我先检查配置。', { turn: 1 })])
  const agent = makeSteerAgent(session)
  gate.resetTurn({ agent, turn: 1 })
  assert.equal(await guard.onTurnStopping(stopping(agent, 1)), true)
  assert.equal(agent.steerCalls.length, 1)
  assert.equal(logger.warnings.length, 0)

  session.push(textEvent(1, '现在我会读取文件。', { turn: 1, step: 2 }))
  assert.equal(await guard.onTurnStopping(stopping(agent, 1)), false)
  assert.equal(agent.steerCalls.length, 1)
  assert.equal(logger.warnings.length, 1)
  assert.match(logger.warnings[0], /reached its 1-attempt limit/)
  session.push(textEvent(2, '我继续检查文件。', { turn: 1, step: 3 }))
  assert.equal(await guard.onTurnStopping(stopping(agent, 1)), false)
  assert.equal(logger.warnings.length, 1)

  // Same turn is not reset; a new turn gets a fresh bounded allowance.
  gate.resetTurn({ agent, turn: 1 })
  assert.equal(agents.get(agent).continuationCount, 1)
  gate.resetTurn({ agent, turn: 2 })
  assert.equal(agents.get(agent).continuationCount, 0)
  assert.equal(agents.get(agent).continuationWarned, false)
  session.push(textEvent(3, '我先检查新的请求。', { turn: 2, step: 4 }))
  assert.equal(await guard.onTurnStopping(stopping(agent, 2)), true)
  assert.equal(agent.steerCalls.length, 2)
})

test('steer or log failures fail open with a warning and never throw through turn-stopping', async () => {
  const steering = makeSteerAgent(createSession([textEvent(0, '我先检查配置。')]))
  steering.steer = () => { throw new Error('agent stopped') }
  const logger = makeLogger()
  const guard = createContinuationGuard({ runtime: makeRuntime(), agents: createAgentState(), logger })
  assert.equal(await guard.onTurnStopping(stopping(steering)), false)
  assert.match(logger.warnings[0], /failed to request narration-only continuation: agent stopped/)
  assert.equal(steering.steerCalls.length, 0)

  const brokenSession = {
    header: { delegationDepth: 0 },
    seq: 1,
    async readEvents() { throw new Error('corrupt log') },
  }
  const brokenAgent = {
    session: brokenSession,
    inbox: { nextStep: [] },
    steerCalls: [],
    steer(message) { this.steerCalls.push(message) },
  }
  const brokenLogger = makeLogger()
  const brokenGuard = createContinuationGuard({ runtime: makeRuntime(), agents: createAgentState(), logger: brokenLogger })
  assert.equal(await brokenGuard.onTurnStopping(stopping(brokenAgent)), false)
  assert.equal(brokenAgent.steerCalls.length, 0)
  assert.ok(brokenLogger.warnings.some(line => line.includes('failed to read session events')))
})

test('strict plugin apply stays non-blocking and does not register the legacy turn-stopping hook', async () => {
  const hooks = new Map()
  const ctx = {
    logger: makeLogger(),
    systemPrompt: { context() { return () => {} } },
    commands: { register() { return () => {} } },
    on(name, handler) { hooks.set(name, handler); return () => {} },
    effect(callback) { return callback() },
  }
  applyPlugin(ctx, { mode: 'strict', maxNarrationContinuations: 1, maxNarrationDenials: 1 })
  assert.deepEqual([...hooks.keys()], ['agent/pre-step', 'agent/assistant-stream', 'agent/request-finish', 'llm/stream'])
  assert.equal(hooks.has('agent/turn-stopping'), false)
  assert.equal(hooks.has('tools/pre-execute'), false)
})
