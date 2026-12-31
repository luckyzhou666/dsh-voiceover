# 架构与行为契约

本文件说明 `dsh-voiceover 1.0.0` 的职责边界、执行流程和验证方式。
它基于 `dsh-voiceover 0.4.5`（提交 `93f6163`），保留 0.4.5 的旁白门禁、不可逆
动作门禁、插话即停、纯旁白续行和紧凑过程呈现，并用**模型显式确认最终正文**替换
原先“靠中英文关键词判断无工具回复是不是旁白”的提交前启发式。

项目基于 `Chasterccj/dsh-narrator 0.1.0` 及其衍生版 `luckyzhou666/dsh-voiceover`；
上游原始代码保持 MIT 许可（原文见 `LICENSE-UPSTREAM-MIT`），衍生版维护者的原创
部分自 0.4.2 起采用 MITNC-1.0（根目录 `LICENSE`）。来源与署名见
[NOTICE.md](../NOTICE.md)。

## 目标与核心协议

`dsh-voiceover` 仍是“真实工具调用前先给用户一句简短旁白”的执行层约束。对
**没有真实工具调用的最终答复**，不再使用关键词启发式决定它是不是旁白，而要求模型
自己作一次可判定的确认：

- 模型写出完整最终正文，并在**同一条回复**中附带一次内部工具调用
  `confirm_final_body`（无参数），且该回复不能同时包含任何真实动作工具。
- 插件在 `llm/stream` 中截获并移除确认工具调用，把剩余可见正文作为普通
  `assistant/message` 提交；确认调用不执行、不显示，也不变成过程行。
- 如果上一条完整候选正文已被暂扣，模型也可以在下一回复**单独调用**
  `confirm_final_body`（不带可见正文）；投影器会取出为该请求 `signal` 保存的
  上一条候选正文，合成文本块提交。此路径仍由模型显式发出确认动作。
- 如果无工具回复没有合法确认，插件在 `agent/request-finish` 提交前暂扣它，追加
  `voiceover output repair` 通知并返回 DSH 原生 retry；模型必须重写为“最终正文 +
  确认调用”、下一步裸确认上一条候选，或改为“旁白 + 真实工具调用”。
- 重试预算 `maxOutputRetries`（默认 2，`0..10`）耗尽后，仍未确认的文本和泄漏草稿
  被暂扣而非提交；插件在下一模型流上**不调用提供方**，直接合成并提交一条固定安全
  说明，轮次正常 `completed`，不再抛错导致界面报红。`maxOutputRetries: 0` 即零
  自动重写，首次未确认/泄漏尝试就直接安全收尾。空回复在预算耗尽后仍交给 0.4.5 的
  `agent/turn-stopping` 续行守卫。
- 同一回复里若 `confirm_final_body` 与真实工具混用，插件只剥离确认调用并忽略该
  确认，真实工具照常执行；这些工具之后的最终正文仍需重新确认。

设计取舍：不要求模型在每一步的工具调用旁白外加信封（0.4.6+ 路线），而是只在最终
提交点增加一个显式确认动作；真实工具步骤仍沿用 0.4.5 的强制旁白规则，因此模型
不需要放弃写旁白。`confirm_final_body` 是工具 schema 里的明确选项，比纯文本约定
更不容易被忽略。

## 模块地图

| 模块 | 职责 |
| --- | --- |
| `lib/index.js` | Cordis host 入口；注册提示词、`confirm_final_body` 工具、`llm/stream` 确认投影、`tools/pre-execute` 门禁、`agent/turn-stopping` 续行、`agent/assistant-stream` 观察、`agent/request-finish` 提交前守卫、`/narrator` 命令。`inject` 包含 `systemPrompt`、`commands`、`tools`。 |
| `lib/final-confirmation.js` | 确认工具定义 `createConfirmToolDefinition()`；纯函数 `analyzeConfirmationStream(chunks, {previousCandidate})` 识别并剥离确认调用、裸确认使用上一条候选、归一 finish 原因、对齐/丢弃重放元数据；`createFinalConfirmation()` 提供按请求 `signal` 的确认状态、候选正文、安全兜底武装与 `llm/stream` 投影。 |
| `lib/output-guard.js` | 提交前守卫：重建净化后的当前尝试；检查泄漏草稿、空回复、未确认的无工具回复；管理 `maxOutputRetries` 预算与固定重写通知；预算内记住上一条候选，预算耗尽时武装安全说明或让空回复进入续行。 |
| `lib/prompt.js` | 0.4.5 旁白规则 + 最终正文确认规则；要求每个真实工具步骤先写旁白，完成时写完整正文并附带 `confirm_final_body`。 |
| `lib/narration.js` | 工具前旁白判定：`confirm_final_body` 与 `ask_user_question` 列入内置豁免；`visibleNarration`、`refreshAssistantStep` 等保持 0.4.5 行为。 |
| `lib/gate.js` | 不可逆动作门禁、旁白检查、子代理报告和回合重置。 |
| `lib/continuation.js` | `agent/turn-stopping` 兜底：对空回复或仍然出现的可见未完成纯旁白进行有限续行。 |
| `lib/interrupt.js` | 运行中用户插话的取消、重新投递与新回合提示。 |
| `lib/classify.js` | 不可逆工具与危险 shell 命令分类。 |
| `lib/config.js`、`lib/command.js`、`lib/state.js`、`lib/messages.js` | 默认值/范围校验、`/narrator` 命令与持久化覆盖、固定通知消息构造。 |
| `lib/client.js` | Web 客户端样式入口：只装饰 DSH 原生过程成员，不改最终回答。 |
| `support/helpers.js` 与 `test/*.test.js` | 零依赖测试夹具与 85 项自动化测试。 |

## 一轮执行的时序

### 1. 工具步骤：0.4.5 强制旁白

1. 模型准备调用一个或多个真实工具时，必须在同一条回复里先写至少一句普通可见正文。
2. `llm/stream` 对没有 `confirm_final_body` 的回复原样透传（工具步骤不会因为正文
   格式被重写/重试）。
3. DSH 先提交带 `tool-call` 的 `assistant/message`，再执行 `tools/pre-execute`。
   门禁通过 `Session.readEvents()` 读取当前 assistant 消息；没有实质可见正文时返回
   `NARRATOR-NO-NARRATION`，暂缓该批工具并要求模型补旁白后在同一回复中重试。
4. 连续静默达到 `maxNarrationDenials`（默认 2）后放行一次并告警，避免死锁；出现
   可见正文会清零计数。`quietTools` 匹配的工具、`ask_user_question`、`confirm_final_body`
   和子代理/嵌套调用走各自豁免路径。
5. 真实工具执行后产生的下一步继续遵循同一规则。

### 2. 最终正文：显式确认后才提交

当模型准备结束任务、回复中没有真实动作工具时：

1. 模型在可见正文中写完整最终回答，并在同一回复中调用一次 `confirm_final_body`。
   提供方以 `finish.reason.kind = 'tool-calls'` 结束该回复。
2. `llm/stream` 仅对主模型请求生效（`purpose === undefined`、非空 `sessionId`、对象
   `signal`、自有 `toolHistory`），完整缓冲 `next()` 的 chunk 后：
   - 按块索引重建可见文本、工具调用与 finish 信息；
    - 仅当存在 `confirm_final_body`、没有其他真实工具调用、结束原因不是
      `error`/`aborted`/`max-tokens`，且正文含实质字符或存在上一条完整候选时，
      标记当前请求 `signal` 已确认；裸确认时移除原空文本块并用上一条候选合成正文；
   - 删除确认调用的 `block-start`/`tool-call-delta`/`block-end` chunks；把已确认
     回复的 `finish.reason` 从 `tool-calls` 改为 `stop`；
   - 对齐 DeepSeek v1 `replayState.blocks`（保留非确认块的对应项）；无法对齐或
     未知提供方元数据则丢掉 `replayState`，不留下错位状态；
   - 向下游只吐出剥离后的流。DSH 的 `BlockAssembler` 因此只看到普通文本块，提交
     一条无工具调用的最终 `assistant/message`。
3. `agent/assistant-stream` 重建的是**投影后**的流；`agent/request-finish` 在 DSH
   决定接受该尝试、写入正式消息之前检查：
   - 若当前请求 `signal` 已确认、不是泄漏草稿且尝试无真实工具：直接放行；
   - 若仍有任意真实工具：真实工具步骤绝不因正文确认而重试或重写；
   - 若为无真实工具、非空但未确认：进入有限重写；
   - 空回复、泄漏草稿分别走自己的通知或拒绝路径。
4. 确认状态保存在进程内 `WeakSet`；上一条候选正文保存在进程内 `WeakMap`
   （键均为本次模型请求的 `signal`），不写磁盘或日志，随请求信号回收。每次新的
   主模型流开始时清除该 `signal` 的旧确认；当前回复带新正文或真实工具时丢弃旧
   候选，已确认或已安全收尾时消费/清除候选。

### 3. 未确认 / 重写与预算

`agent/request-finish` 先 `await next()`；若下游已返回 `kind: 'retry'`，尊重它、
不叠加新重试。仅在旁白开启、`maxOutputRetries` 合法、信号未取消、不是
`error`/`aborted`、尝试身份匹配时介入。

- 命中问题后，若 `previous < limit`：`outputRetryCount += 1`，返回
  `{ kind: 'retry', beforeResend }`；`beforeResend` 才向 session 追加固定通知
  （`source: { kind: 'narrator', form: 'notice', summary: 'voiceover output repair' }`）。
  对未确认文本还会把当前正文记入该 `signal` 的上一条候选。通知不引用被暂扣的
  正文，只要求模型选择“完整最终正文 + `confirm_final_body`”、下一步
  `confirm_final_body` 裸确认上一条候选，或“旁白 + 真实工具”；下一次尝试重新走
  投影和守卫。
- 预算耗尽（`previous >= limit`，含 `limit = 0`）：
  - `leaked-draft` / `unconfirmed-final`：原始尝试仍为隐藏 `assistant/attempt`，
    文本不成为正式消息；守卫调用 `armFallback(signal)` 并返回一次内部 retry。下一
    模型流由 `llm/stream` 截获，不发提供方请求，直接产出 `SAFE_FALLBACK_NOTICE`
    文本块与 `finish stop`，并标记已确认；DSH 正常提交该说明、轮次 `completed`。
    仅当兜底机制不可用（内部异常）时才保留 fail-closed 抛错；
  - `empty-reply`：记录一次警告，允许下游完成并在 `agent/turn-stopping` 交给
    0.4.5 的有限续行守卫。
- 守卫自身状态/分类异常：`logger.warn` 后 fail-open，返回下游，不把插件内部故障
  升级为任务失败；主动的拒绝错误原样重抛。
- 通知写入失败时 `beforeResend` reject，DSH 不会提交被暂扣草稿；该行为与 0.4.5
  一致。

### 4. 空回复与纯旁白续行（0.4.5 保留）

`agent/turn-stopping` 守卫在回合即将关闭时检查最后一条已提交助手消息。空回复或
保守判定为“只宣布下一步、没有工具”的短旁白，在回合预算内通过 `agent.steer(...)`
注入固定 `voiceover continuation` 通知，要求模型在同一回复中补旁白与真实工具，或
直接给完整最终回答。正常确认后的最终正文不会到达“未完成旁白”判定；预算耗尽或
关闭 `maxNarrationContinuations` 时按 0.4.5 行为放行/结束。

## 确认投影的边界

- **确认只认工具名和结构，不依赖语言。** `analyzeConfirmationStream` 只把工具调用
  `name === 'confirm_final_body'` 识别为确认；旁白 wording 不再影响最终正文是否
  被当成旁白。
- **确认与真实工具互斥。** 同时存在其他工具调用时 `confirmed=false`；确认调用被
  删除，真实工具保留，finish 仍为 `tool-calls`；工具执行语义不受影响。
- **没有实质正文不确认，除非裸确认上一条候选。** 当前回复只有空白、标点、emoji、
  零宽字符或空字符串，且没有可用的上一条完整候选时，不标记确认，由守卫按空回复
  处理。若存在上一条被暂扣的完整候选且本次仅调用 `confirm_final_body`，则确认该
  候选并在投影流中合成正文。
- **截断与失败响应不确认。** `max-tokens`、`error`、`aborted` 结束不标记确认；
  `max-tokens` 的确认调用仍被剥离，避免进入工具执行，但不会被当作完整最终正文。
- **辅助请求不拦截。** 标题、翻译、旧辅助旁白等带 `purpose` 的调用，以及非主
  模型请求直接透传；关闭 `narration` 时同样直接透传并清除旧确认状态。
- **内部异常 fail-open。** 投影分析抛出异常时写诊断并原样吐出缓冲流，不伪造确认。
- **输入 chunk 不修改。** 所有重写都返回新对象；仅内存中保留当前流 chunk，供本次
  投影使用，不写磁盘或日志。
- **安全说明固定且不含原文。** `SAFE_FALLBACK_NOTICE` 是插件常量，不引用被暂扣
  正文、内部推理或模型草稿；它只提示用户回复“继续”/重试或关闭插件。

## 提示词与工作区约定

`lib/prompt.js` 默认输出 `## dsh-voiceover policy (enforced by a plugin; follow it exactly)`：
保留 0.4.5 的旁白规则，并把“无工具回复会结束回合”的旧说明改为显式确认协议：

- 每个真实工具步骤前先写自然语言短旁白，与真实工具调用放在同一回复；
- 完成任务时写完整最终正文并附带 `confirm_final_body`，不能与真实工具混用；
- 若收到最终确认通知，可重发“完整正文 + `confirm_final_body`”，或下一步仅调用
  `confirm_final_body` 确认紧邻的上一条完整候选；若上一条是旁白则继续调真实工具；
- 旁白、计划、致谢、未来承诺绝不能调用 `confirm_final_body`；
- 收到 `output repair` 通知时重写为上述两种合法形态之一，不引用被暂扣草稿；
- 仍禁止在可见正文暴露内部推演、自纠正、协议标签或工具模拟。

## Web 呈现层

DSH 原生把带工具调用的中间助手正文标记为过程成员，并支持
`ui-chat.foldedReplies: final`。1.0.0 保持 0.4.5 的客户端样式与停止回合
折叠控制器不变：

- 只选中 `data-chat-flow-kind="assistant-step"` 且
  `data-turn-process-member="true"`、`data-chat-group-part="response"` 的行内包装层；
- 应用次要文本色、13px/20px、内联小号「旁白」标签和细强调线；
- 不覆盖外层流项的显示/折叠样式；不触碰最终回答（它没有过程成员标记）；
- 样式节点带 owner token，热刷新与卸载幂等；停止/中断/失败回合标题可展开收起。

确认后的最终正文不带工具调用、也不带过程成员标记，按普通最终回答呈现。

## 测试与验证

- `npm test`：85 项零依赖 `node:test` 用例，包括 0.4.5 原有的 65 项（门禁、续行、
  摘要/泄漏分类、提示词、配置、命令、客户端）以及新增 20 项确认协议/守卫测试。
- 新增覆盖：确认工具定义及无害回退执行、主模型请求识别、最终正文 + 确认被接受
  且剥离、确认与真实工具混用被忽略、无正文/截断/错误 finish 不确认、普通工具
  步骤与未确认最终透传、`replayState` 对齐/丢弃、`signal` 维度状态清理、辅助/
  关闭旁白透传、投影异常 fail-open、插件端到端确认、未确认重写通知、裸确认上一条
  候选、预算耗尽安全说明（无提供方请求/无异常）、空回复预算耗尽后的续行放行。
- 真实 DSH `0.4.0-rc.1` headless + 本地 OpenAI-compatible SSE mock（隔离
  `DSH_HOME`，插件作为 profile bundle 加载）5 个场景通过：
  1. `confirmed-final`：确认后的最终正文一次提交，1 次主请求，无工具事件；
  2. `unconfirmed-then-confirmed`：未确认旁白成为隐藏 `assistant/attempt`，追加
     修复通知，第二次确认正文完成，最终事件流不含旁白；
  3. `bare-confirm-previous-candidate`：先给出完整候选被暂扣，下一步裸确认工具调用
     确认上一条候选，2 次请求后提交该候选正文，无安全说明；
  4. `exhausted-safe-fallback`：连续 3 次未确认旁白，2 条修复通知后第 3 次武装兜底，
     下一流直接提交固定安全说明；退出码 0、`completed`、仅 3 次提供方请求、无错误，
     原文只存在隐藏 `assistant/attempt`；
  5. `real-tool-step`：旁白 + 真实 `get_goal` 工具 + 确认正文，2 次请求，工具只
     执行一次。
- 以上证明协议、投影、重试和 DSH 集成时序，不等同于对外部真实模型服从性的保证。

## 已知边界

- 确认依赖模型主动调用 `confirm_final_body`；模型错误地把旁白确认为正文时会按确认
  处理，需靠提示词与工具描述约束。
- 若 `tool-registry-native` 配置了 `allow` 白名单，必须同时加入
  `confirm_final_body`；否则插件可处于 active、策略和门禁生效，但模型工具清单
  不会包含确认工具。
- 预算耗尽时原文不会显示，用户只会看到固定安全说明并可回复“继续”/重试；关闭
  旁白或投影异常时可能直接透传。兜底武装本身不可用的内部异常才会保留 fail-closed
  抛错。
- 纯旁白续行仍保留 0.4.5 的保守文本启发式，仅在空回复等兜底路径生效；它不是对
  模型意图的语义证明。
- 如果 DSH 未来改变 `llm/stream` chunk 结构、`agent/request-finish` 决策协议或工具
  注册接口，需要同步调整 `final-confirmation.js`、`output-guard.js` 及其测试。
- 插件不读取或修改 DSH 安装目录；只使用公开扩展点与 Web 客户端稳定 data 属性。
