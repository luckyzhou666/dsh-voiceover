# 架构与行为契约

本文件说明 `dsh-voiceover 0.5.0` 的职责边界与验证方式。项目是基于
`Chasterccj/dsh-narrator 0.1.0` 的社区衍生版；上游原始代码及版权声明保留 MIT
许可（原文见 `LICENSE-UPSTREAM-MIT`）；维护者原创部分自 0.4.2 起采用
MITNC-1.0（根目录 `LICENSE`）。来源、署名与分层许可见 [NOTICE.md](../NOTICE.md)。

## 0.5.0 的目标

旁白是有用的界面辅助，不应成为任务能否完成的裁决条件。默认模式是
`advisory`：

1. 给模型普通的旁白建议，语言简短可读即可，不规定标签、信封或输出格式。
2. 不拦截工具调用，不阻断回合，不因文本形状触发自动重试。
3. 不扣留、不改写、不替换模型的可见正文；最终答复由模型与 DSH 的正常循环决定。
4. 保持轻量的过程呈现：只调整中间助手消息的样式与折叠交互。

这不是安全过滤方案。是否保持简短、是否误把草稿写入正文，属于模型行为；
默认模式不承诺检测或纠正所有误输出。

## 默认执行路径（advisory）

`lib/index.js` 的 `apply(ctx, rawConfig)`：

1. `normalizeConfig` 将缺省 `mode` 设为 `advisory`；`lib/config.js` 仅接受
   `advisory` / `strict`，其他值在启动时显式报配置错误。
2. 创建 `runtime` 与设置。`lib/state.js` 仍只保存 `/narrator` 的旧开关和
   `children` 覆盖；状态文件不能把模式切成 `strict`。
3. 注册一个 `systemPrompt.context`（`narrator:policy`，order 1000，无插值）。
   `lib/prompt.js` 在 advisory 且 `narration:true` 时只输出 “可选提醒，不强制执行”
   的三条普通建议：用普通正文简短说明下一步、必要时才提问、优先新指令。文本不含
   插件标签、信封、扣留、重试或 fallback 合同；`narration:false` 返回空串。
4. 注册 `/narrator` 命令。
5. **不注册任何其它钩子。** 尤其不注册 `llm/stream`、`agent/assistant-stream`、
   `agent/request-finish`、`agent/turn-stopping`、`tools/pre-execute`、
   `tools/result`、`tools/post-execute`、`agent/inbox/inserted`、`agent/pre-step`。
   因而模型流、工具管线与回合状态完全按 DSH 默认行为运行；模型输出什么就提交什么，
   不会出现自动重写、普通文本扣留、固定安全说明或额外的运行错误。

旧配置里的 `gate`、`interrupt`、三个预算等仍可解析以保持向下兼容；在 advisory 中
它们不产生拦截或取消。`/narrator status` 会标明建议与实际模式，避免把互操作字段
误认为生效的强制策略。

## Web 呈现

`lib/client.js` 是 side-effect-only 客户端插件，只注入样式与停止回合的折叠控制。
DSH 自己决定哪些消息属于过程，以及哪条是最终答复；客户端通过稳定的
`data-chat-flow-kind`、`data-turn-process-member`、`data-turn-process` 等属性
把中间助手正文呈现为带小标签与左边线的紧凑行，并允许展开/收起。它不改消息内容、
不下发模型指令，也不影响 host 钩子或回合完成。`foldedReplies` 等聊天配置仍由
DSH 原生界面管理。

## 可选严格模式（显式 `config.mode: strict`）

严格模式仅用于明确选择旧实验行为的配置。只有 `config.mode === 'strict'` 时，
`apply` 才加载并注册以下旧模块，因此不污染默认路径：

- `lib/gate.js` + `lib/narration.js`：工具前可见旁白检查与不可逆动作门禁。
- `lib/interrupt.js`：用户插话时取消当前轮并转发新指令。
- `lib/continuation.js`：回合结束前的启发式旁白续行。
- `lib/output-protocol.js` + `lib/output-guard.js`：在模型流缓冲、要求严格
  `narration`/`final` 信封、违规时移除可见文本并自动重试；预算耗尽时通过一次
  不调用 provider 的原生 retry 合成固定安全降级说明，而非抛错。
- 旧 `/narrator status` 详细计数与 wiki 文案仅在该模式显示。

这些模块的单元测试继续保留，用于确保选择严格模式的人不会遇到旧0.4.6的抛错退路。
它们的存在不代表默认启用，也不提供比普通提示更强的隐私或事实正确性保证。
严格模式需要在自己的 profile 中设置为 `mode: strict` 并重启 DSH；它可能因模型
未遵守信封而重写或给出固定说明，因此不适合作为通用默认。

## 文件职责（默认实际参与的部分）

| 文件 | 职责 |
| --- | --- |
| `lib/index.js` | Cordis 入口：参数归一化、advisory 提示与命令接线；仅 strict 注册拦截。 |
| `lib/prompt.js` | 普通建议文本；strict 的旧合同文本单独保留。 |
| `lib/config.js` | 默认 `mode: advisory`、旧开关及预算校验。 |
| `lib/command.js` | `/narrator` 状态、开关、重置及模式说明。 |
| `lib/state.js` | DSH home 下 `/narrator` 持久化覆盖。 |
| `lib/client.js` | 仅 Web 样式与停止回合折叠，不参与模型文本路径。 |

`lib/output-protocol.js`、`lib/output-guard.js`、`lib/continuation.js`、
`lib/gate.js`、`lib/narration.js`、`lib/classify.js`、`lib/interrupt.js` 等仅在
显式严格模式被入口调用；advisory 下即使它们仍在包内，也没有进入模型或工具管线。

## 测试与真实回环

- `npm test` 共 94 项：默认配置为 advisory；advisory 提示是普通可选建议且不含
  标签、`MUST`、扣留/fallback 用语；默认 `apply` 不注册任何拦截钩子；旧开关
  不能隐式开启 strict；`/narrator` 状态在两种模式下的差别；以及原有严格模块的
  回归测试。
- 使用 DSH `0.4.0-rc.1` 官方 headless CLI 与本地模拟模型端点，在临时 profile
  中链接本包验证默认 advisory：
  1. 普通、无任何标签的最终文本原样提交，一次主请求正常完成，无通知与重写。
  2. 普通中文过程文字后接真实工具调用，文字与调用原样进入过程，工具结果回来后
     继续提交最终答复；无信封、无拦截。
  3. 带旧式 XML 文本或较长多行自由文本的最终答复仍由 DSH 原样提交，进程正常
     退出，证明默认路径既不解析也不扣留模型正文。
- 验证脚本、临时 home、模拟 SSE 日志与解包源码放在任务专用 `_tmp`，完成后移入
  回收站；不触碰真实 DSH 安装与用户会话文件。

## 边界与兼容

- advisory 只影响提示与样式，不保证模型一定会使用旁白，也不保证可见正文永不含
  草稿或内部计划。需要强制格式/隐藏原文的调用方必须自行评估风险并显式启用
  `mode: strict`；即便如此，它仍只是有限启发式与格式协议，不是内容安全证明。
- 新版本取消默认拦截是行为回退式修正：0.4.4–0.4.7 的旧实验能力仍可通过严格
  模式选用，旧配置键与 `/narrator` 保持兼容。
- 支持 DSH `0.3.0-rc.2` 及以上；Web 样式依赖观测到的稳定 DOM 属性，不修改
  DSH 安装目录。运行时无第三方依赖。
