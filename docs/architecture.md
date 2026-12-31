# 架构与行为契约

本文件说明 `dsh-voiceover 0.8.0` 的职责边界与验证方式。项目是基于
`Chasterccj/dsh-narrator 0.1.0` 的社区衍生版；上游原始代码及版权声明保留 MIT
许可（原文见 `LICENSE-UPSTREAM-MIT`）；维护者原创部分自 0.4.2 起采用
MITNC-1.0（根目录 `LICENSE`）。来源、署名与分层许可见 [NOTICE.md](../NOTICE.md)。

## 0.8.0 的目标

默认 `mode: 'strict'` 是**非阻塞的可见输出展示层**。它只决定哪些文本以什么形式
显示，不决定工具能否执行、是否重试、回合能否完成。0.8.0 在不改变这些边界的
前提下，加强总提示词，并在每个主模型步骤前追加一条普通上下文提醒，鼓励模型在
调用工具的每一步写出具体、合法的旁白信封；提醒只是建议，不改写或生成旁白：

1. **工具调用始终放行。** 带工具调用的步骤只展示合法旁白正文；旁白缺失或格式
   不对时隐藏该步主模型可见正文并直接省略该步旁白，不合成任何占位提示。不重试
   整段回复，因此不会重复执行工具；`reasoning`、工具调用、参数、结果、用量与
   `finish` 都保留。
2. **候选最终回复有限修复。** 合法 `final` 信封只显示内部完整正文。格式不合格
   时仅暂扣本次尝试并追加有限次 `output repair` 通知；预算耗尽（或设为 0）时
   记录一次格式警告，把真实原始回复原样交给 DSH 收尾。任务保持 `completed`，
   没有抛错、中止、固定 fallback 文案或对答复内容的改写。
3. **内部异常透明 fail-open。** 显示投影、守卫或原答复释放发生异常时只向日志
   写诊断并放行已有输出。不能把呈现问题升级为请求、回合或任务失败。
4. **辅助模型不是默认依赖。** `advisory` 与旧 `auxiliary` 仅作为显式 opt-in
   保留；默认不调用辅助模型、不增加外部传输或费用。

这不是内容安全、事实正确性或推理保密过滤器。格式约定有边界：耗尽后真实回复
原样放行可能仍带标签或草稿；合法信封内的错误结论也不会被纠正。原生隐藏
`reasoning` 不被拦截或改写；模型仍应把内部推演留在 reasoning 通道。

## 模块地图

- `lib/output-protocol.js`：主模型流缓冲、信封校验、显示投影、原回复临时保存
  与按信号回放；导出 `sanitizeModelOutput`、`sanitizeBufferedChunks`、
  `isVoiceoverModelRequest`、`createOutputProtocol`。
- `lib/output-guard.js`：只检查无工具非法最终回复；管理有界修复次数，耗尽时
  触发原样回放；不检查或重试带工具步骤，不向 DSH 抛错。
- `lib/prompt.js`：按模式给出提示。默认非阻塞 `strict` 描述可见输出信封、
  隐私与显示层责任，并明确要求每个调用工具的步骤在工具调用之前写一句具体的
  旁白；`advisory` 仅普通可选建议；`auxiliary` 保留旧说明。
- `lib/step-reminder.js`：默认 `strict` 的逐步提醒。`createStepReminder` 导出
  fail-open 的 `onPreStep(payload, next)`；`createStepReminderMessage` 生成普通
  冻结用户角色消息，source 为 `narrator/notice/narration reminder`，指令要求
  每个工具步骤在同一回复中先写具体旁白、结果后继续也重新写、不把提醒当用户
  要求。不含工具、信封输出或任何模型调用。
- `lib/index.js`：默认把 `agent/pre-step`（仅追加普通上下文提醒）、
  `agent/assistant-stream`、`agent/request-finish`、`llm/stream` 四个钩子接到
  非阻塞展示层。没有工具前置门禁、续行 steer、无效重试或固定 fallback 注册。
- `lib/config.js` / `lib/command.js` / `lib/state.js`：配置默认值、`/narrator`
  状态与开关、持久化覆盖。开关不改变模式。
- `lib/client.js`：仅样式，沿用 DSH 对带工具过程消息的分组，加左紫边和「旁白」
  标签；不改 DSH 安装文件。
- `lib/gate.js`、`lib/narration.js`、`lib/continuation.js`、`lib/interrupt.js`、
  `lib/auxiliary-narration.js`：历史独立模块及显式 opt-in 路径，默认不接线。

## 模式与配置

`OUTPUT_MODES = ['strict', 'advisory', 'auxiliary']`，默认
`mode: 'strict'`、`narration: true`、`maxOutputRetries: 2`（整数 0..10）。

`lib/index.js` 的 `apply(ctx, rawConfig)`：

1. 归一化配置并加载 `/narrator` 持久化覆盖；始终注册 `narrator:policy` 提示与
   `/narrator` 命令。
2. `mode === 'strict'`：创建 agents、protocol、output guard、step reminder，并注册：
   - `agent/pre-step`：仅在下游 `enter` 之后追加一条逐步旁白提醒；下游拒绝、
     取消、子代理、关闭旁白或提醒构造出错都保持原决策，绝不阻断；
   - `agent/assistant-stream`：只做诊断性可见文本记账；
   - `agent/request-finish`：候选最终回复的有界修复与耗尽回放；
   - `llm/stream`：主模型流的显示投影。
3. `mode === 'advisory'`：仅提示与命令，无流中间件。
4. `mode === 'auxiliary'`：显式选择时只注册旧辅助旁白 `llm/stream` 路径。

旧 `gate`、`interrupt`、`children`、`maxNarrationDenials`、
`maxNarrationContinuations` 保留解析以兼容既有配置/命令，但在默认展示层中没有
执行路径，也不能通过 `/narrator` 覆盖打开阻塞功能。

## 严格只约束展示

### 信封规则

主 agent loop 的普通主模型请求须用恰好一个完整外层信封：

- `<dsh-voiceover kind="narration">…</dsh-voiceover>`：仅当该回复声明工具调用；
  正文一行短纯文本，≤300 字符，无换行、Markdown、列表、引用、表格、围栏。
- `<dsh-voiceover kind="final">…</dsh-voiceover>`：仅当无工具调用；内部可含正常
  Markdown、代码和完整答复。
- 信封外不能有前后缀或第二个信封；内部不可嵌套；空正文或无实质字符无效。
- 可见正文中出现思考/工具协议式强标签或多个泄漏草稿信号时仅影响展示：带工具
  步骤省略旁白，最终候选触发有限修复。判定是额外第二层防线，不是唯一防线。

### 主模型流边界（`llm/stream`）

仅拦截满足 `isVoiceoverModelRequest` 的普通请求：`purpose === undefined`、非空
字符串 `sessionId`、对象 `signal`、自有 `toolHistory`。旁白、标题等带 `purpose`
的辅助调用及其他非主请求原样透传。`narration: false` 时同样直接透传。

1. 完整缓冲 `next()` 的所有 `StreamChunk`，不向下游逐 token 输出。
2. `sanitizeBufferedChunks` 分析原流：按块索引聚合 `text`，`block-end` 文本为权威；
   `block-start`/`tool-call-delta`/`block-end` 的工具块决定 `hasToolCalls`；
   `reasoning` 从不计入可见文本。输入原始可见文本不出现在返回结构中。
3. **带工具步骤**：合法 `narration` → `display: 'narration'`；其他任意原因
   （缺失、畸形、类型错、过长、格式、可疑内容或空）→ `display: 'omitted-tool'`。
   重写时删去所有原可见 `text` chunk，只有合法旁白才在首个工具相关 chunk 之前
   插入普通文本块；其余情况不合成任何文本或占位提示；其余 chunk 保持。该步骤
   不产生待修复违规、不回写、不重试。因此工具调用次数与顺序不受格式影响。
4. **无工具步骤**：合法 `final` → `rewriteFinalDisplay` 仅显示内部正文；如果原回复
   有多个文本块，布局变化时省略该尝试的私有重放元数据。非法时
   `display: 'withheld-final'`，输出移除全部可见文本但保留其余 chunk；原始完整
   `buffered` 只暂存在进程内 `WeakMap`，供守卫有界修复/耗尽回放，不写日志或磁盘。
5. **重放元数据**：DeepSeek v1 `replayState.blocks` 必须与最终块顺序/类型对齐。
   工具步骤删除原 `text` metadata；只有存在合法合成旁白时才在首个 `tool-call`
   前插入文本项，省略旁白时不插入。保留 `reasoning.signature`；无法安全映射时
   删掉整个 `finish.replayState`。未知 adapter 的私有元数据在布局变化时保守
   省略，不能留下错位状态。
6. **异常 fail-open**：投影内部抛出异常时只告警，直接逐条吐出缓冲上游流。

`createOutputProtocol` 的状态仅按 `signal` 作键，不存跨请求文本：

- `pendingFinals(signal)`：非法最终候选的 `{reason, raw}`，`takeViolation` 只读原因。
- `releaseRaw(signal)`：把 `raw` 从 pending 移到 `replayBuffers`，加入
  `failOpenSignals`；无原回复时返回 `false`。
- `isFailOpen(signal)`：只读判断该信号是否为耗尽后的原样回放。
- 新主请求开始时清理旧 pending/failopen；`onModelStream` 发现已有
  `replayBuffers` 时，在调用 `next()` 前直接 yield 原始 chunks 并消费副本，不再
  请求提供方。标记由弱引用集合/映射持有，随信号回收；不持久化正文。

### 提交前守卫（`agent/request-finish`）

1. 先 `await next()` 并尊重下游已有 `retry`；默认非阻塞模式只处理 `strict` 展示层。
2. `narration` 关闭、预算非整数/小于 0、信号已取消、原因是 `error`/`aborted`、
   或 `isFailOpen(signal)` 为真时直接沿下游。
3. 用 `agent/assistant-stream` 记录的已净化尝试对齐 `attemptId/turn/step`。
   `attempt.hasToolCalls` 为真时直接放行，永不整段重试。
4. 仅无工具且 `takeViolation(signal)` 有原因时进入修复：
   - `previous < limit`：计数 +1，返回原生 `{kind:'retry', beforeResend}`；
     `beforeResend` 追加 `contextMessage(..., 'voiceover output repair')` 通知，
     要求下一次在单个合法 `final` 信封内重写完整答复。通知不伪装成用户消息。
   - `previous >= limit`（含 `limit = 0`）：记录一次耗尽警告；调用
     `releaseRaw(signal)` 后返回 `{kind:'retry', beforeResend: async () => {}}`。
     该原生重试触发同一信号的回放分支，提交保存的原始回复且不再调用提供方；
     任务正常完成。若原回复不可用，则告警并放行已净化的尝试。**不 throw、不
     取消任务、不合成固定降级回复。**
5. 任何检查异常仅 `logger.warn` 后返回下游；守卫不向 DSH 传播格式类异常。

### 工具步骤为什么不会重复执行

工具步骤从未进入 `pendingFinals`/`request-finish` 的重试分支；投影只替换可见
文本而不改工具块。只有**无工具最终答复**才可能触发重试，DSH 在该分支尚未执行
任何工具时会 settle 隐藏的 `assistant/attempt`，重跑同一步生成；耗尽后的回放
不调用提供方也不重跑工具。因此格式不可能导致工具重复调用或跳过执行。

## 提示词与工作区约定

`lib/prompt.js` 默认输出 `## dsh-voiceover visible output display (non-blocking strict)`：
要求每个调用工具的步骤在工具调用之前先写且只写一个合法 `narration` 信封，结果
返回后的每个继续步骤都重新写具体旁白；同时要求唯一信封、narration/final 边界、
隐私留在原生 reasoning，并明确声明 DISPLAY ONLY：工具永不因正文格式阻断/重试/
替换，带工具步骤格式不对时省略旁白且不显示占位提示，最终回复有限修复耗尽后
原样交回带格式警告，任务仍正常完成。字号/文案由测试锁定。

## 逐步提醒（`agent/pre-step`）

`lib/step-reminder.js` 在默认 `strict` 且 `narration` 开启时注册一个 Cordis
waterfall 监听器。DSH 在每次拟议步骤组装完上下文后调用 `agent/pre-step`；插件
先 `await next()` 得到下游决策，再决定是否在其 `messages` 末尾追加一条提醒：

- `createStepReminderMessage()` 用 `contextMessage()` 生成冻结的普通 `user` 角色
  消息，`source: { kind: 'narrator', form: 'notice', summary: 'narration reminder' }`，
  指令是鼓励模型在工具调用前于同一条回复写一个具体的 `narration` 信封，下一步
  继续时重新写一句，完成时才用 `final`。不输出任何旁白或信封成稿，也不包含
  工具调用、工具结果或改变任务状态的指令。
- 每个新步骤各有一条新消息；若下游决策里已存在同 summary 的 `narrator/notice`，
  则保持原决策不重复追加。关闭旁白、信号已取消、子代理
  （`session.header.delegationDepth > 0`）或下游非 `enter` 决策直接透传。
- 监听器不调用工具、不调用模型、不抛错到 DSH。`await next()` 的异常或对下游
  `reject` 决策不吞不改；提醒构造/日志自身出错时记录诊断并返回原决策。
- 这只提高模型遵循展示约定的机会，不强制模型服从；模型不写或写坏旁白时，
  仍走下面的非阻塞展示层：工具照常执行，缺失旁白静默省略，不发生格式重试。

工作区 `AGENTS.md` 同步约定：模型只按显示约定写信封；思考草稿、自纠正及对工具/
协议的心理模拟留隐藏 reasoning；不把进度当最终答复，不为格式重做已执行步骤。
这份约定是减少格式错误的引导，不替代插件的结构化投影与 fail-open。

## 其他模式与兼容

- `advisory`：只加载可选建议提示与 `/narrator`，没有任何流/工具/守卫钩子。
- `auxiliary`：显式选择旧版辅助模型旁白路径；模型配置见历史说明与代码，默认
  不再启用，也不要求工作区模型按旧辅助模式思考。
- 旧 `gate/narration/continuation/interrupt` 代码与部分单测保留供显式调用或历史
  兼容；默认 `apply` 不注册它们。`lib/agents.js` 保留旧计数字段只为直接使用
  这些导出时不出现 NaN；它们不驱动默认显示层。

## 测试与验证

`npm test` 为 125 项 `node:test` 用例（零运行时依赖），覆盖：

- 逐步提醒追加位置、每步新实例、已提醒去重、关闭开关/取消/子代理/下游拒绝透传、
  下游异常不吞、提醒构造与日志失败 fail-open，以及加强后的提示词断言；
- 信封格式/类型/长度/格式/泄漏二次检查、工具步骤省略旁白且不生成占位、合法 final 投影；
- DeepSeek 重放元数据对齐与未知元数据省略；
- 原始最终回复暂存、单次回放、新请求清理、不重复隐藏及 fail-open 标记只读；
- 守卫预算内修复、耗尽原样回放、0 预算、工具步骤不检查不重试、下游 retry
  优先、内部异常不抛错；
- 默认 strict 仅注册四个非阻塞钩子（含逐步提醒）；显式 advisory 无钩子；显式 auxiliary 保留
  独立路径；持久化命令、状态与版本断言；历史分类器和门控模块单测。

真实链路（DSH 0.4.0-rc.1 官方 headless CLI + 隔离 DSH_HOME + 临时符号链接 +
本地 SSE mock，所有场景退出码 0、回合 `completed`）：

1. **valid-final**：合法最终信封只提交内部正文；1 次主请求，无通知/重试。
2. **valid-narration-with-tool**：合法旁白正文 + 真实 `get_goal` 调用/结果；工具后
   合法最终答复原样显示。
3. **invalid-narration-with-tool-still-runs**：未包旁白信封印章的主模型原文被隐藏，
   该步省略旁白且无可见占位提示；工具仍执行一次，随后最终答复正常；主请求总数 2。
4. **invalid-final-repaired-in-budget**：非法最终草稿只暂扣，追加一次修复通知；
   第二次合法最终答复成为唯一提交文本；原始草稿不在 stdout 或持久化可见消息。
5. **invalid-final-budget-exhausted-fail-open**：连续三个非法/最终回复，两次修复
   通知后预算耗尽；第三次真实回复原样提交，exit 0、completed；前两条隐藏尝试
   不投影为可见消息。
6. **invalid-final-zero-budget-fail-open**：预算 0 时首次非法最终回复直接原样
   提交，exit 0、无通知、不重试。

0.8.0 的逐步提醒另跑两条真实 headless 场景，均 exit 0、`completed`：

1. **三步均写合法旁白**：四次主模型请求分别携带累计 1、2、3、4 条
   `narration reminder`，三次工具步骤的合法旁白与最终答复正常显示，隐藏尝试为 0。
2. **其中一步缺失旁白**：四个主步骤同样逐次收到提醒；缺失步骤不显示正文、不合成
   占位、不重试，工具仍只执行一次，其余合法旁白与最终答复正常显示。该场景证明
   提醒已送达且展示层仍非阻塞，不证明模型必然服从提醒。

外部真实模型和桌面实例的加载核验在发布后另行记录；单元测试与本地 mock 证明的是
协议、回放和 DSH 集成时序，不等同于对外部提供方生成内容的事实审查。
