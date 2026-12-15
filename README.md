# dsh-narrator ｜ 旁白 0.3.0

> 让 DeepSeek Harness 像 Codex 一样工作：执行时每一步先有一句简短可见的行动旁白，旁白作为紧凑的过程行留在执行链里；回合结束后只保留干净的最终汇报。

面向 DSH `0.3.0-rc.2` 及更新版本。零运行时依赖、无需构建；0.3.0 在 0.2.0 的强制门禁之上新增 Web 客户端呈现层。不修改任何上游 DSH 文件。

## 来源、署名与许可

这是发布在 [`luckyzhou666/dsh-narrator`](https://github.com/luckyzhou666/dsh-narrator) 的社区衍生版，基于原作者 Chasterccj 的 [`Chasterccj/dsh-narrator`](https://github.com/Chasterccj/dsh-narrator) `0.1.0`。上游采用 MIT License，允许修改、再分发与商用；本仓库保留原始 LICENSE 与版权声明，并在 [NOTICE.md](NOTICE.md) 中明确标注原作品、衍生修改与维护者。0.2.0 和 0.3.0 的改动由衍生版维护者完成，不代表原作者背书。

## 0.3.0：从“大段回复”变为过程旁白

问题不在文案，而在 DSH 的呈现默认值：`ui-chat` 的 `foldedReplies` 默认是 `all`，所以每个工具调用前的助手正文都被当成独立最终回复，以 14px/24px 正文、16px 段距完整展开，看起来就是一长串汇报。

0.3.0 用两个职责清晰的部分解决：

| 层 | 行为 |
| --- | --- |
| **原生折叠（DSH 提供）** | profile 给 `@deepseek-ai/dsh-client-ui-chat` 设置 `foldedReplies: final`。运行中的回合保持过程展开；完成后只保留最后一个无工具调用的最终回答，中间旁白随过程折叠。 |
| **客户端过程样式（本插件）** | Web 客户端只选中同时带有 `data-chat-flow-kind="assistant-step"`、`data-turn-process-member="true"`、`data-chat-group-part="response"` 的行。它们本来就属于 DSH 的执行过程，只是 DOM 上是过程组的兄弟行；本插件只改其**内部包装层**，把排版改为 13px/20px 次要文本、品牌色细左边线和内联的小号「旁白」标签，视觉上收进思考/工具调用链。最终回答不带过程成员标记，样式完全不碰它。 |

显示效果：

- **执行中**：步骤之间是一行或几行紧凑的小字旁白，随后是工具调用行，不再出现一串大号“小作文回复”。
- **完成后**：原生折叠收起中间旁白与工具过程；最终汇报独立显示，内容只讲结论、改动和验证。
- **主题/字号**：沿用 DSH 的 secondary 文本色、字号变量与用户字号缩放，浅色和深色主题均可读。
- **不依赖哈希类名**：DSH 的流式行带 CSS Modules 哈希类名（不同构建会变化），因此选择器只使用稳定的 `data-*` 契约属性和 `data-slot="conversation.chat.node"`，不依赖 `.flowItem` 等实现细节。
- **不干扰原生折叠**：DSH 通过外层的 `content-visibility` 收起已完成回合的过程成员；本插件不改外层的 `display`、边距或边框，只装饰其内部节点，所以完成后旁白随原生过程一起消失，最后一条回答保持原样。
- **热重载**：客户端通过 `ctx.effect` 挂载并清理单个 `<style>`；每次挂载带新 owner token，旧一代的延迟 dispose 不会误删新一代样式。

> `foldedReplies: final` 必须由 profile 提供，插件不私自改写别的插件配置。未设该项时样式仍可生效于显式过程成员，但完成后中间回复仍按 DSH 默认全部展示；使用 0.3.0 的完整效果时请在 profile 中设为 `final`。

## 为什么 0.1.0 没效果，以及 0.2.0 补了什么

1. **旧提示词允许不旁白**：只要求“重要动作”，还明确写 `Do not narrate read-only actions`；读、搜、查、测几乎全被豁免。
2. **旧版没有执行层保证**：`tools/pre-execute` 只看不可逆动作，从不检查模型是否真的写了正文。
3. **本机曾把旁白关掉**：desktop profile 的 narrator 行曾设置 `narration: false`；现已为 `true`。
4. **0.2.0 加了硬门禁**：每个根级工具调用前必须有可见文本，否则暂缓并让模型补说；连续静默有次数上限，防死锁。
5. **0.3.0 修呈现和篇幅**：强制有旁白还不够，换成短句过程旁白、随执行链展示、最终汇报不混入过程日志。

## 强制旁白如何工作

| 层 | 机制 |
| --- | --- |
| **短而可见的提示** | `systemPrompt.context` 固定在历史之后注入：含工具调用的回复必须在**同一条回复**里先写普通正文。通常一句话、最多两句，不用标题、不复述工具输出。最终无工具调用的回答是唯一最终汇报，不重放过程旁白。隐藏 `reasoning` 不算正文。 |
| **硬门禁** | `tools/pre-execute` 用 `Session.readEvents()` 增量读取，检查当前 `assistant/message` 是否至少有一个实质 `type:'text'` 块；没有就拒绝，原因以 `NARRATOR-NO-NARRATION:` 开头。 |
| **一步恢复** | 拒绝原因要求模型先写短旁白，再**在同一条回复里重新调用**刚才的工具；只写旁白而不重试会结束本轮，任务仍未完成。 |
| **有上限的兜底** | 同一静默 assistant 消息里的并行调用算一次尝试并一起拒绝；连续达到 `maxNarrationDenials`（默认 2）后放行并记一次警告；补上正文即清零，新回合重新严格计数。 |
| **低误伤** | `ask_user_question` 始终可调用；`quietTools` 可显式豁免；子代理和 `run_code` 嵌套调用不受根旁白门禁影响；事件读取/门禁内部异常 fail-open。 |

旁白是模型真实输出的正文，保存在会话事件中，不是插件伪造的日志，也不改写模型的正文内容。客户端只改变过程行的 CSS 呈现。

## 判定细节

- 只检查**根代理直接发起**的工具调用。
- 每次看当前这一步的 `assistant/message`，不拿上一步旁白放行下一步。
- `text` 去掉空白后至少有 2 个 Unicode 字母或数字；纯标点、emoji、零宽字符、`reasoning` / `tool-call` 都不算。
- `assistant/message` 先提交，随后才执行 `tool/call`，所以 pre-execute 能读到同一步正文。
- 客户端样式仅按 DSH 给出的过程标记选中，不根据文本关键词、长度或自建轮询猜测哪条是旁白。

## 配置

profile 的 `cordis.patch.yml`：

```yaml
- id: ui-chat
  name: "@deepseek-ai/dsh-client-ui-chat"
  config:
    transcriptView: standard
    foldedReplies: final       # 完成后只显示最终回答；运行中过程保持可见

- id: narrator
  name: dsh-narrator
  config:
    narration: true            # 注入短旁白策略并启用旁白门禁
    maxNarrationDenials: 2     # 每回合最多连续拦截的静默尝试数；0..10，0 = 仅提示词
    gate: true                 # 不可逆动作先问用户才放行
    interrupt: true            # 执行中用户发消息则取消当前 turn 并改向
    children: report           # 子代理不可逆动作：report | soft | off
    importantTools: []         # 仅活动描述/兼容旧配置；旁白覆盖所有工具
    quietTools: []             # 豁免工具名通配，例如 ["todo_*"]
    irreversibleBash: []       # 额外不可逆命令正则
    workspaceRoot: ""          # 空 = 会话 cwd；工作区外写入视为不可逆
```

`foldedReplies` 属于 `ui-chat`，不是 narrator 的 config 字段。客户端样式没有额外开关：插件启用即有，禁用或卸载时随 `ctx.effect` 清理。

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `narration` | `true` | 强制可见短旁白：提示词 + 执行前门禁 |
| `maxNarrationDenials` | `2` | 连续静默拦截上限；旁白恢复与新回合重置 |
| `gate` | `true` | 不可逆动作需同回合先 `ask_user_question` |
| `interrupt` | `true` | 用户插话取消当前 turn 并遵循最新指示 |
| `children` | `report` | `report` 让子代理把被挡决策交回父代理；`soft`/`off` 不挡 |
| `quietTools` | `[]` | 豁免旁白与不可逆门禁的工具名通配 |
| `workspaceRoot` | `""` | 工作区根；空则用会话 cwd |

## `/narrator` 命令

```text
/narrator status                         # 当前值、来源、强制门禁、拦截预算与过程呈现
/narrator on | off                       # 同时切换旁白 / 先问 / 插话即停
/narrator narration on|off               # 只切旁白（提示词 + 门禁）
/narrator gate on|off                    # 只切不可逆确认
/narrator interrupt on|off               # 只切插话即停
/narrator children report|soft|off
/narrator reset                          # 清除命令覆盖，回到配置默认值
```

命令覆盖存于 `$DSH_HOME/narrator/state.json`，只存显式切换过的键；`reset` 删除它。`/narrator status` 会同时提示当前 Web 呈现规则。

## 保留的旧能力

- **不确定先问**：写到工作区外、安装/移除/切换插件、发布类工具、危险 shell 命令等命中后返回 `NARRATOR-GATE:`；根代理必须同回合成功询问用户后才放行。
- **子代理**：`children: report` 时不可逆动作返回 `NARRATOR-CHILD-GATE:`，父代理被提醒先问用户。
- **插话即停**：运行中的 agent 收到用户消息时取消当前 turn、重新投递，下回合说明中止并遵循最新指示。

## 安装与开发

从 [Releases](https://github.com/luckyzhou666/dsh-narrator/releases) 获取 `dsh-narrator-0.3.0.tgz`，或克隆本仓库到一个固定目录。发布包是标准 npm 格式，同时包含 host 入口（`lib/index.js`）和 Web 客户端入口（`lib/client.js`）。下列步骤以 DSH Desktop 的源码链接安装为例，请按实际安装目录调整路径：

```powershell
$checkout = "C:\path\to\dsh-narrator"
$profile = "$HOME\.dsh\profiles\desktop"
$link = Join-Path $profile "node_modules\dsh-narrator"

# 如果目标位置是旧版实体目录而不是 junction，先完整移到备份位置。
if ((Test-Path -LiteralPath $link) -and -not ((Get-Item -LiteralPath $link).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
  $backup = "$checkout.old-" + (Get-Date -Format yyyyMMdd-HHmmss)
  Move-Item -LiteralPath $link -Destination $backup
}
if (-not (Test-Path -LiteralPath $link)) {
  New-Item -ItemType Junction -Path $link -Target $checkout | Out-Null
}
Get-Item -LiteralPath $link | Select-Object FullName, LinkType, Target
```

然后在 profile 中完成三项配置：

1. `package.json` 的依赖包含 `"dsh-narrator": "link:C:/path/to/dsh-narrator"`（或等效的本机包安装方式），并让 `bundles` 列表包含 `dsh-narrator`。
2. 按上方「配置」示例设置 `ui-chat.foldedReplies: final`，并按需设置 `narrator` 开关。
3. 完全重启一次 DSH Desktop，让宿主重新扫描包并让 Web 客户端加载新 bundle。只替换旧目录里的文件而不更新 junction 或安装版本时，可能继续加载旧实体包或缓存的客户端清单。

包内的 `cordis.patch.yml` 是 DSH bundle 安装清单，用于声明插入 `narrator` 插件，不需要手工改它。

本地校验（零运行时依赖，Node.js 22 及更新版本）：

```powershell
npm test
npm pack --dry-run
```

发布包校验：

```powershell
npm pack
$tgz = (Resolve-Path .\dsh-narrator-0.3.0.tgz).Path
$scratch = Join-Path $env:TEMP ("narrator-smoke-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $scratch | Out-Null
Push-Location $scratch
npm init -y | Out-Null
npm install --ignore-scripts --no-audit --no-fund $tgz
node -e "import('dsh-narrator').then(host => console.log(Object.keys(host)))"
Pop-Location
```

`dsh-narrator/client` 是浏览器端 Cordis 入口，由 DSH Web 客户端注入加载，不在 Node.js 中直接执行；它的注册、生命周期与样式作用域由 `npm test` 在测试宿主中验证。

真实界面验收要点：执行中旁白应变为带内联「旁白」标签和主题强调色左边线的 13px/20px 过程行；工具照常继续；最终完成后只剩最终回答，且最终回答不重放过程流水账。展开已完成的过程区时，中间旁白仍以紧凑旁白样式显示，不被误当作最终回答。host 端在多数情况下可热重载，但包含 Web 客户端的新安装应以重启后验证为准。

## 已知边界

- 原生 DSH 的过程成员是过程组的兄弟 DOM；本插件使用 DSH 的稳定 data 标记、`data-slot` 与主题变量做样式，不替换聊天渲染器、不接管滚动/折叠逻辑，也不修改上游安装包。DSH 若改这些公开标记，需要同步调整 CSS。
- 模型正文仍由模型生成。插件负责短旁白提示、硬门禁和有限兜底，不替模型捏造进度，也不逐 token 强插。预算耗尽后会放行以防死锁。
- 只拦截根代理直接工具调用；子代理不要求逐工具旁白，最终报告返回父代理。
- `maxNarrationDenials: 0` 或 `narration: false` 时只剩提示词或不注入提示词；客户端样式是独立的呈现层。
- `quietTools` 是显式逃生口，延续旧语义同时绕过不可逆门禁。

## English quick start

`dsh-narrator@0.3.0` keeps the enforced visible-narration gate for DSH `>=0.3.0-rc.2` and adds a Web client presentation layer. Set `@deepseek-ai/dsh-client-ui-chat` config `foldedReplies: final`; the client then styles only DSH-marked intermediate assistant process rows as compact muted commentary with a small label and accent rule, while the final answer stays unchanged and remains the only visible reply after the turn settles. The prompt asks for one short concrete sentence per action step, and explicitly keeps process narration out of the final report. The stylesheet targets only stable `data-*` contract attributes and inner wrappers, never hashed CSS-module classes or DSH's outer collapsing row. Retries remain bounded (`maxNarrationDenials`, default `2`) and event-log failures fail open. Run `npm test` in this directory for the 34-test zero-dependency suite.

Attribution: this community derivative is based on `Chasterccj/dsh-narrator` 0.1.0 (MIT, Copyright (c) 2026 Chasterccj). The original license is retained; see `NOTICE.md` for details. Questions and bug reports about this derivative belong in `luckyzhou666/dsh-narrator`; issues about the original project remain with its original author.
