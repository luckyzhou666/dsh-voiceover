# dsh-voiceover · 非阻塞 strict 展示层 0.8.0

> 严格只约束“显示什么”，不决定“任务能否继续”。0.8.0 加强总提示词，并在每个主模型步骤前追加一条普通上下文提醒，鼓励每一步在调用工具前写出合法旁白信封；它只是建议，不是门禁或重试条件。带工具的步骤只把合法信封正文展示为短旁白：格式不对就隐藏该步原文并直接省略该步旁白，不显示占位提示，工具照常执行；最终答复在有限修复耗尽后原样放行并给出格式警告，不抛错、不替换固定降级文案。

[![CI](https://github.com/luckyzhou666/dsh-voiceover/actions/workflows/ci.yml/badge.svg)](https://github.com/luckyzhou666/dsh-voiceover/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/dsh-voiceover.svg)](https://www.npmjs.com/package/dsh-voiceover)
[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

`dsh-voiceover` 是社区衍生版 `dsh-narrator 0.3.0` 的延续，原名 `dsh-narrator`；从这里开始使用独立包名、仓库和发布线。`/narrator` 命令与旧配置键继续保留。

面向 DSH `0.3.0-rc.2` 及以上。运行时零依赖、无需构建；不修改 DSH 安装文件。

## 0.8.0 的默认行为

- **加强旁白提示与逐步提醒。** 总提示词明确要求：每个调用工具的步骤都在同一条回复的工具调用之前写出恰好一个 `narration` 信封，写清这一步要做什么；工具结果之后继续下一步时重新写一句具体的旁白，不重复泛泛的句子，也不等到最终答复才描述过程。启用旁白时，插件还通过 `agent/pre-step` 在每个主模型步骤前追加一条普通的 `narrator` 上下文提醒。提醒只存在于对话上下文（不是真实用户输入），不拦截、不改写、不伪造旁白、不调用辅助模型，也不影响工具与结束状态；关闭旁白时不追加，子代理不追加。模型忽略提醒时仍按下面的展示层规则处理。
- **默认使用 `strict`，但它是非阻塞展示层。** 模型仍可使用唯一的外层信封描述可见输出；信封只决定插件怎样展示正文，不决定工具是否执行、是否重试，也不决定任务能否结束。
- **工具调用始终放行。** 带工具步骤从不因正文格式重试整段模型回复，因此不会重复执行工具。合法的 `<dsh-voiceover kind="narration">…</dsh-voiceover>` 剥掉标签后显示内部短句；缺失、畸形、超长、带格式或被判为可疑内容的旁白会隐藏该步主模型可见正文，并直接省略该步旁白，不生成任何占位提示。原生 `reasoning`、工具调用、参数、结果、用量与结束信号原样保留。
- **候选最终回复只做有限修复，耗尽即原样 fail-open。** 没有工具调用的合法 `final` 信封只显示内部完整答复。格式不合格的候选最终回复只暂扣当前次尝试，向模型追加格式修复通知；到达 `maxOutputRetries`（默认 2）后记录一次警告，在同一请求信号上原样回放真实回复并正常完成。不会抛错、取消、改写内容或替换固定降级文案。设为 `0` 时关闭自动重写，直接原样放行并正常完成。
- **透明兜底。** 显示投影、守卫或交接内部出错时只写诊断告警并放行已有输出，绝不把呈现问题升级为请求、回合或任务失败。
- **提醒本身 fail-open。** 逐步提醒的监听在 `await next()` 之后才追加消息；下游 `reject`、取消、异常原样传递，提醒构造或日志自身出错只记录诊断并返回原决策，不阻断步骤。
- **不要求辅助模型。** 默认不调用任何辅助模型，不增加模型费用或延迟；显式 `advisory` 与旧 `auxiliary` 仅保留为 opt-in。
- **隐私与安全边界明确。** 插件不新增外部传输，不在日志或磁盘另存原始草稿；投影只校验可见文本，不拦截 DSH 原生隐藏 `reasoning`，也不把格式合同当作事实或安全过滤器。

## 安装与启用

```sh
npm install dsh-voiceover

# 或在 DSH profile 依赖中使用本地 checkout
# "dsh-narrator": "link:D:/dsh-work/dsh-narrator"
```

在 DSH profile 的 `dsh.profile.bundles` 加入 `dsh-narrator`，重启 DSH。默认无需任何配置：

```yaml
- id: narrator
  name: dsh-voiceover
  config:
    narration: true        # 旁白展示总开关，默认 true；false 时清空提示并直接透传主模型流
    # maxOutputRetries: 2  # 无工具候选最终回复的最多格式重写次数；0 = 不重写，直接原样 fail-open
    # mode: strict         # 默认值：非阻塞展示层
    # mode: advisory       # 仅普通可选建议，无流中间件，不校验任何格式
    # mode: auxiliary      # 显式选择旧版辅助模型写旁白
```

### 模型看到的输出约定

默认 `strict` 提示要求主模型在可见回复外使用恰好一个完整信封：

```text
带工具调用的步骤：
<dsh-voiceover kind="narration">我先读取当前目标，再继续处理。</dsh-voiceover>

无工具且真正完成的最终答复：
<dsh-voiceover kind="final">完整最终答复，可包含 Markdown 或代码。</dsh-voiceover>
```

`narration` 正文只允许一行简短纯文本，最多 300 字符，不用 Markdown、列表、标题、引用、表格或代码围栏；`final` 正文可正常使用 Markdown 和代码。内部推演、自纠正、草稿或对协议/工具的心理模拟只留在 DSH 原生隐藏 `reasoning`，不写进信封或可见正文。工作区 `AGENTS.md` 也已同步这套约定。

### `/narrator` 命令

- `/narrator status`：显示当前模式、旁白开关、重试预算、非阻塞展示与 fail-open 行为。
- `/narrator narration off`：关闭展示层，提示词清空且主模型流直接透传；`on` 恢复。模式本身不变。
- `/narrator off` / `on`：兼容旧设置；`strict` 下同时切换旁白/历史门禁/插话字段，默认非阻塞展示只使用旁白开关。
- `/narrator reset`：清除 `/narrator` 持久化覆盖，恢复 profile 配置。

持久化覆盖不能更改模式；是否启用默认非阻塞 `strict`、显式 `advisory` 或显式 `auxiliary` 由 profile 配置决定。

## 处理细节

0. 默认 `strict` 且开启旁白时，`agent/pre-step` 监听器先让下游完成上下文组装，再向 `enter` 决策的 `messages` 末尾追加一条普通 `user` 角色消息（`source: { kind: 'narrator', form: 'notice', summary: 'narration reminder' }`）。DSH 把它作为该步的上下文提交给模型，不显示为真实用户请求。每个新步骤各追加一条，已含同 summary 提醒时不重复；关闭旁白、信号已取消、子代理或非 `enter` 决策直接透传。
1. `llm/stream` 只拦截主 agent loop 的普通请求（`purpose === undefined`、非空 `sessionId`、对象 `signal` 且带自有 `toolHistory`）。标题、压缩、翻译、旧辅助旁白等带 `purpose` 的请求直接透传。
2. 启用时插件先缓冲该步的完整模型流，再按最先出现的块索引重建主模型可见文本；`reasoning` 从不计入可见文本。`block-end` 的文本块是权威值，输出投影时所有原可见 `text` 块会被移除并按结果重建。
3. **带工具调用：** 只接受合法 `narration` 信封；合法则把清理后的内部短句作为合成文本块放在第一个工具调用相关 chunk 之前；否则删除该步全部可见文本，直接省略旁白，不合成提示文本。原生 `reasoning`、`tool-call`、`usage`、`finish` 原样透传，重放元数据同步为不含该文本的结构。该分支不记录待修复违规，不触发任何整段重试，因此工具只执行一次。
4. **无工具且合法 `final`：** 清理后仅显示内部正文。DeepSeek v1 `replayState` 的块类型/数量必须同步对齐；无法安全映射时丢弃该次尝试的私有重放元数据，不留下错位状态。其他提供方的未知元数据同样保守省略。
5. **无工具且格式不合格：** 本次尝试的可见文本为空，原缓冲 chunk 只暂存在进程内存的 `WeakMap` 中，供守卫有限修复或耗尽后回放。首次违规追加说明信封规则的 `voiceover output repair` 通知并重试同一步；修复成功只提交干净正文。
6. **耗尽或零预算：** 守卫记录一次格式警告并取得原回复，要求 DSH 在同一请求信号上原生重放一次；`llm/stream` 在调用上游模型前直接吐出保存的原始 chunk，不再请求提供方。DSH 正常提交真实回复并将回合标为 `completed`；没有抛错，没有固定 fallback 文案替代任务结果。
7. **透明兜底：** `sanitizeBufferedChunks`、守卫检查或释放原回复任一环节异常时，只记录 `logger.warn` 并放行原流/已净化结果。内部错误不阻断工具、不改变结束状态。

## 其他模式

### `mode: advisory`

不注册任何流中间件或拦截钩子，只提供普通可选文案建议与 `/narrator`。模型用普通正文写进度；是否写、怎么写都不检查，也无格式标签要求。

### `mode: auxiliary`

显式选择时保留旧版辅助模型写旁白路径：默认跟随 DSH 界面配置的辅助模型，缓冲带工具步骤并替换为辅助短旁白；最终答复原样通过。它不是默认值，也不再是本次推荐路径。

## 行为边界

- 这是**展示层**，不是内容安全、事实正确性或推理保密保证。合法信封里的普通错误结论仍会原样显示；原生隐藏 `reasoning` 不被拦截或改写。
- 带工具步骤若旁白格式错误，主模型该步过程原文不会展示，该步也不显示旁白或占位提示；这是为了不让草稿混入可见旁白，不影响工具继续执行。
- 候选最终回复耗尽修复后原样 fail-open，所以真实回复可能仍含畸形信封标签、普通草稿或多余说明，并带诊断格式警告。任务会正常完成，但格式约定并没有被强制执行到底；这是用户选定的取舍。
- 修复阶段会整步缓冲，不是逐 token 展示；工具调用步骤本身不会因格式被重试或延迟执行逻辑。
- 为了在耗尽时原样回放且不重复调用提供方，最终候选原始 chunks 会在内存短暂保留；不写额外日志或磁盘。失败的修复尝试可能按 DSH 原生方式作为隐藏 `assistant/attempt` 持久化，但不会投影为可见助手正文。
- 客户端只依据稳定 DOM 属性给过程成员加紧凑旁白样式；不修改 DSH 安装目录。

## 验证

- `npm test`：零依赖 `node:test` 套件，共 **125 项通过**。覆盖逐步提醒的去重、每步独立、关闭旁白/子代理/取消/下游拒绝透传、下游异常不吞与提醒自身 fail-open，加强后的提示词措辞，以及原有严格信封校验、工具调用声明永不被回退重试、非法最终回复有限修复与耗尽原样回放、零预算 fail-open、内部异常透明放行、`replayState` 对齐、显式 advisory/auxiliary 兼容路径、`/narrator` 文案及历史回归。
- 使用 DSH `0.4.0-rc.1` 官方 headless CLI + 本地 Anthropic SSE mock，在隔离 profile 中跑六条真实循环，全部通过（报告见本次交付摘要；退出码均 0、回合均为 `completed`）：
  1. **valid-final**：合法最终信封只显示内部正文；主请求 1 次，无修复通知。
  2. **valid-narration-with-tool**：合法旁白正文显示为纯文本，随后真实 `get_goal` 工具调用/结果执行；最终答复原样显示。
  3. **invalid-narration-with-tool-still-runs**：主模型未写合法旁白时，原文被隐藏且不显示旁白或占位提示；主请求仍只有 2 次（工具步骤 + 最终答复），真实 `get_goal` 只调用 1 次，逗号/草稿哨兵未出现在 stdout 或会话日志，最终答复正常。
  4. **invalid-final-repaired-in-budget**：第一条非法最终回复被暂扣，模型只收到一条 `output repair` 通知；第二次合法最终答复正常提交，首个草稿未进入 stdout 或会话日志。
  5. **invalid-final-budget-exhausted-fail-open**：前两次非法最终回复各触发一次修复；预算耗尽后第三次真实回复**原样提交**，进程退出码 0、回合 `completed`、无抛错；前两次隐藏草稿未投影。
  6. **invalid-final-zero-budget-fail-open**：`maxOutputRetries: 0` 时非法最终回复一次原样提交，退出码 0、无通知、无重试。
- **0.8.0 逐步提醒的真实链路**：同一隔离环境另跑两条新增场景，全部退出码 0、回合 `completed`。三步均合法时，四次主模型请求分别带上累计 1、2、3、4 条 `narration reminder`，三步合法旁白与最终答复正常显示；三步中一步缺少旁白时，四个主步骤同样逐次收到提醒，缺失步骤静默省略旁白、不合成占位、不重试，工具仍只执行一次，其余旁白与最终答复正常。提醒只是上下文，不保证模型一定服从。

## 历史与许可

项目源自 `Chasterccj/dsh-narrator 0.1.0`。上游 MIT 许可与版权原文见 [LICENSE-UPSTREAM-MIT](LICENSE-UPSTREAM-MIT)；衍生版维护者原创部分自 0.4.2 起采用 [MITNC-1.0](LICENSE)。来源、署名与分层许可见 [NOTICE.md](NOTICE.md)。修改记录见 [CHANGELOG.md](CHANGELOG.md)。
