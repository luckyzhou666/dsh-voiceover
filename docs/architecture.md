# 架构与行为契约

本文件说明 `dsh-voiceover 0.6.0` 的职责边界与验证方式。项目是基于
`Chasterccj/dsh-narrator 0.1.0` 的社区衍生版；上游原始代码及版权声明保留 MIT
许可（原文见 `LICENSE-UPSTREAM-MIT`）；维护者原创部分自 0.4.2 起采用
MITNC-1.0（根目录 `LICENSE`）。来源、署名与分层许可见 [NOTICE.md](../NOTICE.md)。

## 0.6.0 的目标

主模型负责**完成任务**：理解请求、选择工具、调用工具、检查结果、写最终答复。
插件不检查或改写主模型的执行规范，只负责**过程旁白这一段呈现**：

1. 默认 `mode: auxiliary`：在带工具调用的步骤中，用 DSH 配置的辅助模型写一条
   简短中文/同语言旁白，替代主模型自己写的可见进度文案。
2. 旁白与工具调用一起作为普通助手消息提交，沿用 DSH 过程分组和既有紧凑
   「旁白」样式；不要求主模型输出插件标签、信封或特定格式。
3. 旁白是尽力而为的附加信息。辅助模型缺服务、失败、超时、空回复或路由拒绝时，
   只省略该步旁白；不抛错、不拦截工具、不重试或替换主模型最终答复。
4. 没有工具调用的最终答复原样通过，主模型原生 reasoning、最终答复语义、错误和
   取消由模型与 DSH 原有循环处理。
5. `advisory`（仅建议）和实验性 `strict`（强制）保留为显式 opt-in，默认不再启用
   拦截、扣留、重写主回复、固定安全降级或因格式中断运行。

这不是内容安全或事实正确性过滤器。辅助模型写的旁白只提示正在做什么，不能证明
任务成功；模型仍应把内部草稿、纠正和心理模拟留在原生隐藏 reasoning。

## 模式与配置

`lib/config.js`：`OUTPUT_MODES = ['auxiliary', 'advisory', 'strict']`，默认
`mode: 'auxiliary'`，`narration: true`。旧 `gate`、`interrupt`、`children`、
`maxNarrationDenials`、`maxNarrationContinuations`、`maxOutputRetries` 等字段继续
解析以兼容旧配置；在 auxiliary 下它们没有执行路径。`lib/state.js` 只持久化
`/narrator` 旧开关和 `children` 覆盖，不能把模式改成 strict/auxiliary。

`lib/index.js` 的 `apply(ctx, rawConfig)`：

1. 归一化配置，创建 runtime；始终注册一个 `systemPrompt.context`
   （`narrator:policy`，order 1000）与 `/narrator` 命令。
2. `mode === 'auxiliary'` 且 `narration` 开启：创建辅助旁白运行时并只注册一个
   `llm/stream` 中间件。`narration: false`：不创建、不调用辅助模型，不注册该
   中间件，主模型流原样通过；提示词返回空。
3. `mode === 'advisory'`：只注册提示与命令，不注册任何其它钩子。
4. `mode === 'strict'`：显式选择时才加载并注册旧 gates/continuation/protocol 等模块。

### auxiliary 提示词

`lib/prompt.js` 在 auxiliary 下给出普通建议：独立辅助模型写过程旁白，主模型专注
任务和工具；带工具步骤的可见文本会被丢弃并由辅助旁白替换，不会因此重试或阻断；
模型也可以不写进度直接调用工具；内部推演留隐藏 reasoning；最终无工具答复原样
展示；不需要等待、提及或模仿旁白。提示不含标签、信封、扣留或强制格式要求。

## 辅助模型路由

`createAuxiliaryNarration` 通过 DSH 的 `auxiliary-model` 服务注册内置槽位：

- descriptor id `voiceover`，settings 命名空间 `auxiliary-model-voiceover`，界面
  标签含「旁白生成」/“Voiceover narration”，`defaultModel: 'auxiliary'`，
  `defaultEffort: 'lowest'`。默认跟随 DSH 辅助模型整体配置；可在该任务行单独指定
  提供方与模型。
- 使用 `ctx.get('auxiliaryModel').constructor.bindSlot(ctx, descriptor, 'builtin')`
  取得 `resolve(primaryRoute, signal)`；路由与 `configure` 由服务返回。无服务或
  绑定失败时只告警一次，后续步骤不产生旁白但照常执行。
- 每次生成时取 `ctx.get('llm')`（DSH 模型运行时），调用
  `prepareCall({ ...route, maxTokens: 128 }, signal, configure)`，再调用
  `prepared.stream({ ...prepared.config, messages, system, sessionId, purpose: 'voiceover-narration', signal })`。
  使用 DSH 已配置的提供方、凭据和适配器；失败路由不会回退到把请求冒充主请求。
- `purpose: 'voiceover-narration'` 使该辅助调用被本插件入口跳过，不递归生成旁白；
  其他带 `purpose` 的标题/摘要/压缩等请求也透传。
- 每次调用上限：8000ms、128 tokens；AbortController 将父请求取消与超时传到辅助
  请求。失败原因（缺服务、超时、网络、无可用文本、非正常 finish）只记稳定去重
  告警，不发 notice、不重试主回复。

## 主模型流处理（`llm/stream`）

`lib/auxiliary-narration.js` 只包裹普通主模型请求。`isVoiceoverModelRequest`
检查 `purpose === undefined`、非空字符串 `sessionId`、对象 `signal` 以及自有
`toolHistory` 属性；标题、摘要、旁白等带 `purpose` 调用直接透传。运行时如果
`narration` 被关闭，也直接 `yield* next()`。

1. **缓冲整步。** 用 `for await` 收集上游流的所有 `StreamChunk`，不立即下发。
   若读取期间父 signal 已取消，异常照常向上传播，由 DSH 处理取消。
2. **识别工具调用。** 识别 `block-start` 的 `tool-call`、`tool-call-delta`、
   `tool-end`/`block-end` 等工具事件并去重名称，最多向辅助模型列 6 个工具名。
3. **无工具调用：原样返回。** 对缓冲的每个 chunk 原对象逐条 `yield`，不调用辅助
   模型，不改写最终文本、推理、usage、finish 或 `replayState`。
4. **有工具调用：生成辅助旁白。** 组装一条请求：系统指令要求只写一句进度，不是
   答案、注释、总结、Markdown 或内部机制；用户消息由
   `latestUserRequestText(messages)` 选最后一条真实用户请求的可见纯文本，最多
   1600 码点。它只接受 `role: 'user'` 且 `source` 缺省或 `kind === 'user'` 的消息，
   跳过工具结果、narrator notice、reasoning 等。它不读取主模型隐藏 reasoning、
   原始可见文案、工具参数、工具结果或历史会话附件。若「旁白生成」使用另一提供方，
   这段最新请求与工具名会发送给该提供方；用户可关闭 narration 避免调用。
5. **清洗旁白。** `formatAuxiliaryNarration` 去零宽字符、围栏/标题/列表/旧信封
   标签/粗体/引号等，压成单行；含内部推理式标签（如 think 界标）视为不可用。
   中文字符最多 120、其他语言最多 24 词，过长截断加省略号；没有可用文字返回空。
6. **重写可见文本。** `rewriteToolStep` 先记录原块类型/索引顺序；删除主模型
   这一步的全部可见 `text` chunk（block-start/text-delta/block-end），保留原生
   reasoning、tool-call、usage、finish 等所有非文本内容。若旁白非空，取新索引
   `max(旧块索引)+1`，在第一个工具调用事件之前插入标准
   `block-start(index, 'text')`、`text-delta(index, narration)`、
   `block-end(index, { type: 'text', text: narration })` 三个 chunk。若旁白为空，
   只删除原可见文本，不插入文本块。随后逐条 `yield`。
7. **重放元数据对齐。** DeepSeek `deepseek-messages` v1 的
   `finish.replayState.blocks` 逐项对应最终内容块顺序；重写时按其类型过滤原
   text 项，旁白非空则在首个 tool-call 前插入 `{ type: 'text' }`，保留 reasoning
   signature 与 tool-call 元数据。若无法成功对齐，删除该 finish 上的
   `replayState`；未知适配器元数据无法映射时也删除而非留下错位状态。推理正文与
   工具参数本身不受影响。

这是整步缓冲而不是逐 token 投影：带工具步骤必须看完主模型流才能判断形状并生成
旁白；无工具最终答复也先缓冲完再整体原样交回 DSH。因此最终答复不逐 token 流式
显示，但任务逻辑、工具调用与正常完成不受旁白影响。

## 过程呈现（`lib/client.js`）

side-effect-only 客户端插件只注入 CSS 和停止回合折叠控制；不修改消息内容、不写
模型提示、不参与 host 流处理。DSH 原生把带工具调用的助手消息归入执行过程，并把
它的 `text` 块渲染为普通正文；客户端通过稳定的
`data-chat-flow-kind`、`data-turn-process-member`、`data-turn-process` 等属性给
这类中间助手正文加左紫边与「旁白」小标签，默认隐藏已停止回合的顶层过程行，支持
展开/收起。最终答复没有工具调用，属于 response，不被标记为旁白。没有旁白文字块
的步骤自然不显示旁白标签。

## 其他模式

### advisory

只注册建议文本与 `/narrator`，无流、工具、回合钩子。建议普通可选正文，无标签；
模型写什么就提交什么，不重写或拦截。适合不想产生辅助模型费用或不希望流被重排。

### strict（显式 opt-in）

只有 `config.mode === 'strict'` 才加载 `gate/narration/interrupt/continuation/
output-protocol/output-guard`。这是旧 0.4.4–0.4.7 实验路径：工具前检查、启发式
续行、强制 `narration`/`final` 信封、原文扣留、有限重试与耗尽时固定安全降级。
它可能重写回复或让最终答复变成固定说明；不是默认，且提供不了绝对隐私/内容安全
保证。`/narrator status` 在该模式显示旧详细计数。

## 文件职责

| 文件 | 职责 |
| --- | --- |
| `lib/index.js` | Cordis 入口；默认注册辅助旁白 `llm/stream`、提示与命令；advisory 无拦截；strict opt-in。 |
| `lib/auxiliary-narration.js` | 辅助槽位绑定、最小化输入、超时/取消、旁白清洗、主工具步骤流重写与重放元数据对齐。 |
| `lib/config.js` | 默认 `mode: auxiliary`、设置与预算归一化。 |
| `lib/prompt.js` | auxiliary/advisory 普通指导；strict 旧合同文本。 |
| `lib/command.js` | `/narrator` 状态、开关、重置及模式说明。 |
| `lib/state.js` | DSH home 下 `/narrator` 持久化覆盖。 |
| `lib/client.js` | 仅 Web 样式与停止回合折叠。 |
| `lib/output-protocol.js` 等旧模块 | 仅显式 strict 入口调用；默认 auxiliary/advisory 不进入模型或工具管线。 |

## 测试与真实回环

- `npm test` 共 **110 项**，零依赖。覆盖：旁白清洗/截断/拒绝内部标签；只取真实
  用户请求且最多 1600 码点；工具识别与名称上限；文本块移除、旁白插入顺序、保留
  reasoning/tool/usage/finish；DeepSeek 重放元数据（含 reasoning signature、空
  旁白、未知提供方、签名错位）；slot 默认路由与显式 override；主请求仅一次辅助
  调用、最终答复原样不调用辅助；辅助缺服务/失败/空回复/超时/取消的降级与告警
  去重；默认只注册一个 `llm/stream`、advisory 0 钩子、strict 旧路径仍可显式启用；
  `/narrator` 状态与覆盖、客户端样式和旧回归。
- DSH `0.4.0-rc.1` 官方 headless CLI + 本地 SSE mock，隔离 profile 中主模型设
  `deepseek-flash`、辅助模型设 `deepseek-v4-pro`，六场景全部通过：
  1. **tool-success**：主模型回复 hidden reasoning + raw 过程文案 + 真正
     `get_goal` tool_use；辅助请求确用 v4-pro、只含用户请求与工具名；提交块顺序
     reasoning → 辅助旁白纯文本 → tool-call；主原过程文案不在 NDJSON/持久化可见
     文本；工具执行后最终答复由 flash 原样提交；DeepSeek 重放元数据对新块顺序
     对齐并保留 reasoning signature。
  2. **final-only**：无工具最终文本仅一次主请求、0 次旁白调用、原文提交。
  3. **aux-failure**：旁白端点返回 400；工具照常执行，最终答复正常，退出码 0；
     步骤无可见旁白且原主文案仍不显示。
  4. **aux-timeout**：旁白端点挂起；约 8 秒截止取消辅助请求，工具和最终答复继续
     完成，退出码 0；步骤无可见旁白。
  5. **advisory-passthrough**：显式 advisory 下主过程文字和工具原样，无辅助调用。
  6. **strict-safety-check**：显式 strict 接收合法信封并提交清理后纯正文，证明旧
     模式是独立 opt-in。
- 测试脚本、隔离 home、mock 日志与解包源码放在专用 `_tmp`，收尾整目录移入
  回收站；不改真实 DSH 安装目录或用户会话。

## 边界与兼容

- 辅助旁白是表达建议/服务尽力而为：可能过于笼统或不精确，不参与工具决策，不判断
  任务是否完成，也不校核最终答复的语义或真实性。
- 主模型在带工具步骤写出的全部可见文案会被丢弃；即使辅助模型失败也不恢复原文。
  若希望保留主模型过程文字，使用 advisory 或关闭旁白。
- 最终答复（无工具）原样通过；若主模型直接把草稿/计划当最终文本，插件不纠正、
  不拦截。内部推演应留在原生 reasoning。
- 辅助提供方可能收到最新用户请求和工具名；不要在该槽位选择不信任的提供方。关闭
  narration 后完全不调用辅助模型。
- 流缓冲影响最终答复逐 token 显示，不影响工具或最终完成状态。依赖 DSH 的
  `llm/stream`、`auxiliary-model`、消息/StreamChunk 形状与 stable DOM 属性；升级
  DSH 后应回归。兼容基线 DSH `0.3.0-rc.2` 及以上，本版真实回环在 `0.4.0-rc.1`。
- 0.5.0 的 advisory-only 默认被 0.6.0 的 auxiliary 默认取代；advisory 与 strict
  继续可用。历史强制/fallback 行为不再是默认路径。
