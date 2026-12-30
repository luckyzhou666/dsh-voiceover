# dsh-voiceover · 旁白 0.4.5

> 让 DeepSeek Harness 像 Codex 一样工作：执行时每一步先有一句简短可见的行动旁白，旁白作为紧凑过程行留在执行链里；回合结束后只保留干净的最终汇报。

[![CI](https://github.com/luckyzhou666/dsh-voiceover/actions/workflows/ci.yml/badge.svg)](https://github.com/luckyzhou666/dsh-voiceover/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/dsh-voiceover.svg)](https://www.npmjs.com/package/dsh-voiceover)
[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

> **新名字：`dsh-voiceover`。** 这是原社区衍生版 `dsh-narrator 0.3.0` 的延续。npm 上的 `dsh-narrator` 是原作者的项目，为避免重名和混淆，本衍生版从 0.4.0 起使用独立包名、独立仓库和独立发布线；原来的 `/narrator` 命令和既有配置键继续兼容。

面向 DSH `0.3.0-rc.2` 及更新版本。零运行时依赖、无需构建；host 负责强制旁白门禁，Web 客户端负责过程呈现，不修改任何上游 DSH 文件。

## 效果预览

下面三张图来自独立隔离环境中真实运行的 DSH 界面会话，不是合成示意图：模型用只读工具完成一个多步核验任务，所有旁白都是它在执行过程中真实输出的正文。成图只裁剪了界面内容区，未改动旁白文字或界面。

**1. 执行中：一句短旁白后立刻继续工具步骤**

![执行中的紧凑旁白与工具调用](docs/assets/01-running.png)

**2. 回合完成：旁白随过程收起，只剩最终答复**

![回合完成后只显示最终回答](docs/assets/02-completed.png)

**3. 展开过程：旁白作为标签行嵌在思考与工具之间**

![展开后的过程旁白](docs/assets/03-expanded.png)

### 执行层让旁白真正生效

旧版失效源于执行层的两个缺口：提示词只“建议”模型说明，并明确豁免只读动作；DSH 默认把每条带工具调用的正文都当作独立回复展示。0.4.0 从 **行为** 与 **呈现** 两个层面同时修复：

| 层 | 行为 |
| --- | --- |
| **强制契约（host）** | 历史之后注入短旁白规则。根代理每个工具步骤都必须先在**同一条回复**里输出可见正文，否则该批工具被暂缓，并提示模型补一句后立刻重试。 |
| **有上限的兜底** | 默认连续拦截 2 次；补上旁白即清零，新回合同样从严格计数开始。预算用完后放行并记警告，防死锁；`ask_user_question` 始终可调用。 |
| **纯旁白回复自动续行（host）** | 回合即将结束时若最后一条回复只是“我先检查……”式未完成旁白，或只有隐藏思考而没有可见答复，0.4.3 通过 DSH 的 `agent/turn-stopping` 在同一回合自动续行，默认每回合最多 2 次。模型须把旁白与实际工具调用写进同一回复，或直接交出完整最终回答。真实结论、提问、代码块和带工具调用的回复不触发。 |
| **提交前输出守卫（host）** | 0.4.4 在 `agent/request-finish` 提交正式助手消息前检查本次尝试重建出的可见正文。若混入内部推演、自我纠正或草稿指令，或出现空回复、只有未完成旁白而没有工具调用，就用 DSH 原生重试撤回本次草稿并自动重写，默认 `maxOutputRetries: 2`。泄漏草稿在预算耗尽后拒绝提交；不泄漏的纯旁白仍交给上一行的续行恢复处理。0.4.5 扩展了纯中文过程说明的识别，覆盖单字动作、无模态的直接计划、冒号后的步骤以及“先/继续+把/将+短宾语+动作”等表达。 |
| **原生折叠（DSH）** | 宿主 `ui-chat` 使用 `foldedReplies: final`。运行中过程保持展开；完成后只保留最后一个不带工具调用的回答。 |
| **停止/中断/失败回合（本插件 Web 端）** | DSH 原生会强制保持这些回合展开；0.4.1 起由客户端折叠其过程旁白，点击「已停止 / 已失败」标题即可再次展开或收起，普通完成回合仍完全交给 DSH。 |
| **紧凑过程行（本插件 Web 端）** | 只选中 DSH 原生标记为过程成员的中间助手正文，把排版改为 13px/20px 次要文本、细强调线和小号「旁白」标签；最终回答不带该标记，完全不碰。 |

> `foldedReplies: final` 是 `ui-chat` 的配置，插件不偷偷改写其他插件配置。未设置时旁白门禁和紧凑行仍生效，但完成后中间回复会按 DSH 默认全部展示；要获得上图完整效果，请按下方配置。

## 仅加强提示词不足以解决问题

旧实现失效有三个独立原因：

1. **提示词约束偏软**：旧版只要求“重要动作”旁白，读文件、搜索、检查被明确豁免，而这些占了执行步骤的大多数。
2. **缺少执行层保证**：模型完全可以在思考后只发工具调用；旧版没有检查当前步骤的可见正文。
3. **呈现方式不合适**：正文即使出现，也被 DSH 默认当作完整回复铺开，看起来是一串小作文，而不是过程旁白。

0.2.0 补上 host 侧强制门禁，0.3.0 补上真实界面里的紧凑过程呈现，0.4.0 统一为独立品牌 `dsh-voiceover` 并补齐 npm 安装、演示与发布文档，0.4.1 让停止、中断和失败的回合也默认折叠旁白，0.4.3 加上纯旁白提前收口的有限续行恢复，0.4.4 加上提交前的草稿撤回与输出重写守卫，0.4.5 补齐中文单字动作、直述计划、冒号后步骤和把字句的识别，减少纯中文过程说明漏检。旁白始终是模型自己写的正文，插件不伪造日志，也不改写模型已经提交的正文。

## 安装

### 方式一：DSH 插件页（推荐）

在 DeepSeek Harness 的插件页选择添加插件，输入包名：

```text
dsh-voiceover
```

### 方式二：命令行按包名安装

先安装官方 npm 包 `dsh-voiceover`，再重启 DSH 使插件与 Web 客户端进入同一代加载状态：

```powershell
dsh plugin --profile desktop add dsh-voiceover
```

把 `desktop` 换成你实际使用的 profile 名。`dsh plugin` 会把参数转发给 profile 目录里的包管理器；也可以直接使用 pnpm：

```powershell
pnpm --dir "$HOME\.dsh\profiles\desktop" add dsh-voiceover
```

离线场景可从 [Releases](https://github.com/luckyzhou666/dsh-voiceover/releases) 下载 `dsh-voiceover-<版本>.tgz`，再用 `dsh plugin --profile desktop add <tgz 的本地路径>` 或 `pnpm add <路径>` 安装。

安装后确认 profile 清单包含两项：

1. `package.json` 的依赖含 `"dsh-voiceover": "<版本>"`，`dsh.profile.bundles` 含 `"dsh-voiceover"`；包内 `cordis.patch.yml` 是 bundle 安装清单，负责启用 host 插件。
2. 配置 `ui-chat.foldedReplies: final`，并按需启用旁白门禁：

```yaml
# cordis.patch.yml
- id: ui-chat
  name: "@deepseek-ai/dsh-client-ui-chat"
  config:
    transcriptView: standard
    foldedReplies: final       # 完成后只显示最终回答；运行中过程保持可见

- id: narrator                  # 兼容旧配置的稳定实例 id
  name: dsh-voiceover            # 0.4.0 起的包名
  config:
    narration: true              # 提示词 + 执行前硬门禁
    maxNarrationDenials: 2       # 连续静默最多拦 2 次；0..10，0 = 仅提示词
    maxNarrationContinuations: 2 # 纯旁白/空回复最多自动续行 2 次；0..10，0 = 仅提示词
    gate: true                   # 不可逆动作先问用户才放行
    interrupt: false             # 可选：执行中用户插话则取消并改向
    children: report             # 子代理不可逆动作：report | soft | off
    quietTools: []               # 显式豁免的工具名通配，例如 ["todo_*"]
```

从 0.3.0 的本地源码链接升级时：把旧 profile 的依赖键、bundles 条目和 `cordis.patch.yml` 里的插件 `name` 从 `dsh-narrator` 改为 `dsh-voiceover`，重新建立包链接或直接安装 npm 正式包，然后完全重启 DSH。旧 `/narrator` 命令、状态目录和规则标记保持不变，不需要迁移会话数据。

## 配置参考

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `narration` | `true` | 强制可见短旁白：提示词 + 执行前门禁 |
| `maxNarrationDenials` | `2` | 同一回合连续静默拦截上限；旁白恢复或新回合自动清零 |
| `maxNarrationContinuations` | `2` | 同一回合中，对明显的纯旁白或空回复自动续行的上限；达到上限后放行并记一次警告。`0` 关闭执行层续行，只保留提示词 |
| `gate` | `true` | 不可逆动作需同回合先 `ask_user_question` 才放行 |
| `interrupt` | `false` | 执行中用户插话时取消当前 turn 并遵循最新指示 |
| `children` | `report` | 子代理遇到不可逆动作时把决策交回父代理；`soft`/`off` 不挡 |
| `importantTools` | `[]` | 兼容旧配置，仅影响活动描述；旁白覆盖所有根级工具 |
| `quietTools` | `[]` | 显式豁免旁白与不可逆门禁的工具名通配 |
| `irreversibleBash` | `[]` | 额外不可逆 shell 命令正则 |
| `workspaceRoot` | `""` | 空则使用会话 cwd；工作区外写入视为不可逆 |

### 命令

```text
/narrator status                         # 当前值、配置来源、强制门禁与过程呈现状态
/narrator on | off                       # 同时切换旁白 / 先问 / 插话即停
/narrator narration on|off               # 只切旁白（提示词 + 门禁）
/narrator gate on|off                    # 只切不可逆确认
/narrator interrupt on|off               # 只切插话即停
/narrator children report|soft|off
/narrator reset                          # 清除命令覆盖，回到配置默认值
```

`/narrator` 是兼容旧版的稳定命令名；`status` 首行会标明 `Voiceover / dsh-voiceover`。命令覆盖存于 `$DSH_HOME/narrator/state.json`，只保存显式切换过的键，`reset` 清除覆盖。

## 旁白判定只认当前步骤的可见正文

- 只检查**根代理直接发起**的每次工具调用；`run_code` 嵌套调用、子代理和 `ask_user_question` 不要求逐条旁白。
- 门禁只认当前这一步 `assistant/message` 里实质的 `type:'text'` 正文。至少含两个 Unicode 字母或数字；空白、标点、emoji、零宽字符、隐藏的 `reasoning` 以及 `tool-call` 参数都不算。
- 每次都看当前 assistant 消息，不拿上一步的旁白替下一步放行。同一条静默消息里的并行调用共用一次决定和一次重试预算。
- DSH 先提交 assistant 消息再执行工具；门禁在 `tools/pre-execute` 通过 `Session.readEvents()` 读取当前事件。事件读取或内部检查出错时 fail-open 并记警告，不阻断主任务。
- 拒绝原因以 `NARRATOR-NO-NARRATION` 标识，要求模型先写一句短旁白，再在同一回复里重试刚才的工具。只写旁白而不带工具调用会提前结束回合；0.4.3 对这种明显的纯旁白或空回复增加了有限续行恢复。
- 达到 `maxNarrationDenials` 上限后会放行一次并告警，防模型固执导致死锁。因此它是强约束，不是绝对强制每个 token 都先经过正文。

### 提交前输出守卫：先撤回草稿，再允许重写

模型有时会把内部推演、英文草稿、自我纠正或“接下来该输出什么”的元说明直接写进普通正文。工具前门禁无法识别这种“既有正文又似乎有工具”的污染，而一旦带工具调用被提交，它还会以旁白出现在执行链里。0.4.4 因此在提交之前增加一层检查：

- 插件观察 `agent/assistant-stream` 的当前尝试，按块顺序重组 `text`，忽略 `reasoning`，并用权威的 `block-end` 文本覆盖临时 `text-delta`。`tool-call` 仅用于判断本次是否有动作，不把工具参数当作可见正文。
- 在 `agent/request-finish` 中，当 DSH 已决定接受本次尝试但尚未写入正式 `assistant/message` 时，守卫检查重组正文。命中草稿泄漏、空回复或未完成纯旁白时，返回 DSH 原生的 `{ kind: 'retry', beforeResend }`；DSH 会把这次尝试结为隐藏的 `assistant/attempt`，客户端随之撤回临时草稿，然后在同一模型步骤重试。正常旁白加工具调用、正常最终回答和普通提问直接通过。
- `beforeResend` 才追加一条固定的纠正提示（`source.kind: 'narrator'`，`summary: 'voiceover output repair'`）。提示只说明如何重写，不复述原草稿，也不把原草稿作为新的用户内容。重写后的尝试必须重新通过同一校验。
- 预算来自 `maxOutputRetries`，默认每个回合 `2` 次，允许 `0..10`，`0` 关闭运行时校验。泄漏草稿遇到预算耗尽时采用 fail-closed：守卫抛错，本次尝试不会变成可见助手消息。空回复或未完成纯旁白耗尽预算时仍交给原有的 `agent/turn-stopping` 续行守卫，保留原来的有限兜底。
- 草稿检测优先识别思考/频道/伪造工具协议标记；没有这些强标记时，要求同时满足多个独立信号（例如第一人称谈论自己的输出、自我纠正或 previous response、未来式加输出动作、草稿停顿词、控制片段、重复长段等）并达到阈值。围栏代码与内联代码不参与判断。对当前可读的 102 份会话记录回放，历史已完成、无工具、非空最终回复里只命中本次真实故障，未见正常结案被误报。它是保守启发式，不是语义审查器。
- `narration: false`、预算为 `0`、取消或失败的尝试、身份或步骤不匹配时不介入；内部校验异常会告警并 fail-open，优先保留原流程。若写入纠正提示失败，重试 Promise 会 reject，草稿同样没有被提交。

### 纯旁白提前收口与有限续行

工具调用前的门禁看不到“没有任何工具调用”的回复，因为 DSH 会把那种回复当成正常最终回答并关闭回合。0.4.3 额外观察公开事件 `agent/turn-stopping`，在回合真正关闭前检查刚提交的最后一条助手消息：

- 只处理根代理。子代理、已经带 `tool-call` 的消息、其他回合的消息以及已被取消的回合都不续行；收到信号前若已有其他监听器排入下一步，也不再重复投递。
- 可见正文为空的回复（例如只有 `reasoning`）会被视为未交付的空回复。可见正文看起来是在宣布接下来要做的动作，例如“我先检查配置”“现在我会读取文件”“Let me check the log”，也没有工具调用时，会被视为提前收口的旁白。
- 0.4.5 将中文识别扩展到真实复发中出现的表达：单字动作（写、看、查、读、跑、连、拆等）、“我写个小脚本”“我先连上它”这类直接计划、冒号或收尾时间词引出的步骤，如“：先看…”“最后确认一下…”，以及“我继续把系统提示按段落拆开”这类“第一人称+情态词+把/将+短宾语+动作”。完成态（“我写了个小脚本…”“我运行了全部测试…”“我把问题修好了…”）、普通问候（“你想让我做点什么？”）和向用户的收尾说明不触发。
- 命中后插件用 DSH 的 `agent.steer(...)` 在当前回合的下一步注入一条 `source.kind='narrator'` 的恢复提示，要求模型把短旁白与实际工具调用放进同一回复；若工作其实已完成，则直接给完整最终回答，不再只发进度句。模型自己原来的正文不会被改写。
- 正常最终报告、以问句结束的回复、代码块或列表/表格等结构化交付、请求用户先操作的交接回复以及仅作答谢的短回复不触发；旁白模式只检查 300 字符以内的普通短文本。分类只是保守的文本启发式，不把任意短回复都当作旁白；漏判时回合仍按 DSH 原生行为结束。0.4.5 对 136 份可读会话中 494 条已完成、无工具、非空的最终回复做回放，命中 9 条宣布下一步行动却未调用工具的未完成旁白（0.4.4 命中 4 条），新增命中均为同类过程说明；未命中的短回复仍为正常结案、提问或交接。
- 每个回合独立计数，默认上限 `maxNarrationContinuations: 2`。达到上限后放行并记一次警告，状态异常或注入失败时同样 fail-open，不阻塞收尾。新回合由现有的 `agent/pre-step` 重置计数；`narration: false` 或 `maxNarrationContinuations: 0` 时不执行续行。
- 隔离的真实 DSH `0.4.0-rc.1` headless 回合与本地模拟模型验证了修复路径：复发的中文纯旁白在第一轮提交前被撤回为隐藏尝试，随后收到 `Automatic output repair` 提示，第二次干净重写正常完成；正常最终回复只请求一次且不追加提示。重试预算耗尽后，非泄漏旁白仍按原有分层设计交给有限续行恢复，最终交付干净答复。

## 界面用稳定标记呈现过程旁白

- DSH 给过程成员提供稳定标记：`data-chat-flow-kind="assistant-step"`、`data-turn-process-member="true"`、`data-chat-group-part="response"`，内层还有 `data-slot="conversation.chat.node"`。这些是选择器唯一依赖的结构，不使用会随构建变化的 CSS Modules 哈希类名。
- 客户端只改变这些过程行的**内部包装层**：次要文本色、内联小号「旁白」标签、细主题强调线、紧凑间距。最终回答没有过程成员标记，完全保持原生排版。
- 不覆盖外层流项的 `display`、边距、边框或 padding，所以 DSH 的 `content-visibility` 仍能原生折叠已完成过程，完成后不会留下“幽灵旁白”。
- 停止、中断、失败的回合由同一 Web 入口的折叠控制器处理：只接管 DSH 禁用且已展开的 Turn 标题，默认折叠顶层过程行并支持点击/键盘展开；用户选择保存在插件属性上，React 重渲染和热重载都不会丢失或误删原生状态。
- 样式通过 `ctx.effect` 安装并回收单个 `<style data-dsh-voiceover="process-narration">`，带 owner token：热刷新复用同一节点，旧一代延迟清理不会误删新样式，卸载幂等；样式异常仅告警，不影响 host 执行。
- Web 入口在 `lib/client.js`，不需要构建。浏览器端由浏览器模块加载器 `window.__ModuleLoader__.load({ id: 'dsh-voiceover', ... })` 注册，不能在 Node.js 里直接 `import('dsh-voiceover/client')`。

更细的时序、模块地图与边界见 [架构文档](docs/architecture.md)。

## 保留的旧能力

- **不确定先问**：写到工作区外、安装/移除/切换插件、发布类工具、危险 shell 命令等命中后以 `NARRATOR-GATE` 拦截；根代理需同回合成功询问用户才放行。
- **子代理交回决策**：`children: report` 时子代理的不可逆动作以 `NARRATOR-CHILD-GATE` 转交父代理处理。
- **插话即停**：开启 `interrupt` 后，运行中收到用户消息会取消当前 turn 并重新投递；新回合说明中止并服从最新指示。

## 本地开发与验证

需要 Node.js 22+、DSH `0.3.0-rc.2`+。无需编译，运行时零第三方依赖。

```powershell
npm test                 # 65 项自动化测试，覆盖 gate、提示词、配置、命令、提交前输出守卫、纯旁白续行恢复、客户端 VM、停止回合折叠与 CSS 安全断言
npm pack --dry-run       # 核对发布文件与打包清单
npm pack                 # 生成 dsh-voiceover-0.4.5.tgz
npm run pack:check
```

`prepublishOnly` 会在 `npm publish` 前重跑全部测试。发布包校验：

```powershell
$tgz = (Resolve-Path .\dsh-voiceover-0.4.5.tgz).Path
$scratch = Join-Path $env:TEMP ("voiceover-smoke-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $scratch | Out-Null
Push-Location $scratch
npm init -y | Out-Null
npm install --ignore-scripts --no-audit --no-fund $tgz
node -e "import('dsh-voiceover').then(host => console.log(Object.keys(host)))"
Pop-Location
```

测试直接执行 host 模块，并用最小 DOM/Cordis 夹具执行浏览器入口，验证样式作用域、生命周期、标签与版本；真实浏览器验收则需 DSH Desktop 中跑一轮多工具任务（本 README 的截图即来自该流程）。修改 CSS 后要重新打包/发布并重启宿主，旧客户端缓存不会自动热换整代 bundle。

## 已知边界

- 模型正文仍由模型生成，篇幅有正常波动。插件负责短旁白规则、硬门禁和有限兜底，不造旁白也不逐 token 注入。
- 只约束根代理直接工具调用；子代理不逐工具向最终用户旁白，而是把结果交回父代理。
- `maxNarrationDenials: 0`、`maxNarrationContinuations: 0`、`maxOutputRetries: 0`、`narration:false`、显式 `quietTools` 或对应预算耗尽时会放行或只保留提示词；客户端样式是独立的呈现层。
- 输出守卫只覆盖可识别的草稿泄漏信号与空/未完成纯旁白，不对任意模型正文做事实审查。它保证被识别的草稿不落为正式可见消息；没有命中信号、没有强协议标记且措辞不在启发式范围内的隐蔽自述仍可能漏过，随后才由普通旁白门禁或后续人工反馈发现。守卫也不会修改已提交的真实正文，正常代码、日志和引用中的标记会被排除。
- 纯旁白续行依靠对未来动作/空内容的保守文本启发式，而不是对模型意图做语义证明。它覆盖常见的“宣布下一步却未调用工具”和空回复；长报告、结构化交付、问句和等待用户操作的回复会跳过。启发式仍可能漏掉未列举的措辞；这种情况下回合按原生行为收口，提示词仍明确禁止只发旁白。
- DSH 若未来重命名上述 data 契约或原生折叠语义改变，需要同步更新客户端选择器和测试；本包未修改也不绑定 DSH 安装目录。
- 屏幕阅读器读到的是原生消息流与「旁白」标签；样式不会改变会话事件内容或历史可导出性。

## English quick start

`dsh-voiceover@0.4.5` is the renamed continuation of the community derivative formerly published as `dsh-narrator@0.3.0`. Install the npm package by name, enable the bundled host policy, set `@deepseek-ai/dsh-client-ui-chat` config `foldedReplies: final`, and restart DSH. During a turn, every root tool step must be preceded by substantive visible text in the same assistant reply; silent batches are held and retried with a short narration. Before an attempt is committed as a visible assistant message, the output guard reconstructs its visible text from `agent/assistant-stream` at `agent/request-finish`. A reply that leaks private working notes or drafting instructions, or that is empty or obvious unfinished narration without tool calls, is retired as a hidden attempt and retried with a targeted corrective notice. `maxOutputRetries` defaults to `2` per turn; leaked drafts fail closed when the budget is exhausted, while non-leaking narration-only replies fall through to the `agent/turn-stopping` guard, which can steer the same turn up to `maxNarrationContinuations` times (default 2). Version 0.4.5 broadens the Chinese unfinished-narration rules to single-character action verbs, direct first-person plans, colon-introduced steps and short object-before-verb constructions while keeping completed reports, questions, hand-offs and normal sign-offs separate. Completed answers, questions and clean tool-calling replies are left alone. On the Web client, only DSH-marked intermediate assistant rows are restyled as compact process commentary with a small label and accent rule. Finished turns fold process narration away and leave only the final no-tool-call report; stopped, interrupted and failed turns now fold the same way and can be expanded from their header. The legacy `/narrator` command remains available. Run `npm test` for the 65-test zero-dependency suite.

## 来源、署名与许可

本项目是基于原作者 **Chasterccj** 的 [`Chasterccj/dsh-narrator`](https://github.com/Chasterccj/dsh-narrator) `0.1.0` 的社区衍生版，不代表原作者背书。上游原始代码仍按 **MIT License** 提供，版权声明 `Copyright (c) 2026 Chasterccj` 与原许可全文原样保存在 [`LICENSE-UPSTREAM-MIT`](LICENSE-UPSTREAM-MIT)。

由衍生版维护者 **luckyzhou666** 完成的原创部分（0.2.0 起的强制门禁与测试、0.3.0 的紧凑过程呈现、0.4.0 的品牌独立与工程发布、0.4.1 的停止回合折叠修复、0.4.3 的纯旁白续行恢复，以及后续文档与维护改动）自 `0.4.2` 起按 **MIT + NO CLAUDE License (MITNC-1.0)** 提供，全文见 [`LICENSE`](LICENSE)。该许可属于 source-available，并非 OSI/FSF 认可的开源许可，并明确排除 Anthropic, PBC 及其关联方使用；许可模板来自 [`the-shop/mitnc`](https://github.com/the-shop/mitnc)。0.4.1 及更早的已发布版本仍按其发布时的 MIT 许可提供。完整分层说明见 [NOTICE.md](NOTICE.md)。

原版仓库和 npm 包不属于本项目；本衍生版的代码、问题反馈与发布见 [`luckyzhou666/dsh-voiceover`](https://github.com/luckyzhou666/dsh-voiceover)。
