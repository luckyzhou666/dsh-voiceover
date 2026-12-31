# dsh-voiceover · 1.0.0（基于 0.4.5 的显式正文确认版）

> 以 `dsh-voiceover 0.4.5`（提交 `93f6163`）为基础，保留强制的工具前旁白门禁，并增加
> **模型显式确认最终正文**的协议：无工具回复只有在模型写出完整正文并调用
> `confirm_final_body`（同回复附带，或下一步裸确认上一条完整候选）时，才会被提交为
> 最终回答。未确认的旁白不再靠关键词猜测，而是在提交前暂扣并要求重写或继续调用
> 真实工具；重试预算真正耗尽时使用固定安全说明正常收尾，不再抛错导致轮次报红。

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

面向 DeepSeek Harness（DSH）`0.3.0-rc.2` 及以上；已在真实 DSH `0.4.0-rc.1`
headless 链路验证。运行时零第三方依赖、无需编译、不修改 DSH 安装文件。

## 解决什么问题

0.4.3 起通过 `agent/turn-stopping` 续行和 0.4.4/0.4.5 的中英文启发式识别来处理
“模型只发了一句过程旁白、没有工具调用，DSH 把它当成最终正文保存”的问题。
启发式会漏判，0.4.6 之后的逐条信封/全面重写又让模型不愿意写旁白。

本版本回到 0.4.5 的简洁旁白规则，并增加一层可判定的协议：

1. **真实工具步骤仍按 0.4.5 强制旁白。** 根代理直接调用工具前，必须在同一回复里
   先写可见正文；缺失时由 `tools/pre-execute` 以 `NARRATOR-NO-NARRATION` 暂缓该批
   工具，提示模型补旁白后立即重试，默认每回合最多拦截 2 次。
2. **最终正文必须由模型显式确认。** 模型完成任务时，在同一条回复里写完整最终正文，
   并额外调用内部工具 `confirm_final_body`（无参数）。插件在 `llm/stream` 中剥离该
   确认调用，把剩余可见正文作为唯一的最终 `assistant/message` 提交；确认调用本身
   不执行、不显示，也不产生过程行。若最终正文已被暂扣，模型也可以在下一步
   **单独调用** `confirm_final_body`（不带可见正文）来确认紧邻的上一条完整候选，
   插件会用保存的候选正文完成提交。
3. **未确认的无工具回复不会成为正文。** 没有真实工具调用、也没有合法确认的回复，
   在 `agent/request-finish` 提交前被暂扣；插件追加一条固定 `voiceover output repair`
   通知，要求模型：
   - 如果这确实是完整最终回答：重新写出完整正文并在同一回复附带一次
     `confirm_final_body` 调用，或者下一步单独调用 `confirm_final_body` 确认上一条
     完整候选正文；
   - 如果这只是旁白：不要单独重发，改为把旁白与真正要调用的工具放在同一回复。
4. **预算耗尽时安全收尾，不报红。** `maxOutputRetries`（默认 2，范围 0..10）用完后，
   未确认文本和泄漏草稿仍被暂扣、不会作为正文保存；插件改为在下一个模型流上
   **不发提供方请求**地播发一条固定安全说明，轮次正常 `completed`，不再因保护逻辑
   抛错导致界面报红。`maxOutputRetries: 0` 表示零自动重写，首次未确认/泄漏尝试就
   直接进入该安全收尾。空回复在预算耗尽后仍交给 0.4.5 原有的
   `agent/turn-stopping` 有限续行守卫。
5. **混用确认与真实工具不算确认。** 如果同一回复里除了 `confirm_final_body` 还有
   真实工具调用，插件只剥离确认调用，忽略该确认，真实工具照常执行，后续仍需为真正
   的最终正文作一次独立确认。

确认是**模型行为**而非语言启发式：模型必须主动发出确认工具调用。提示词和工具描述
都明确禁止在旁白、计划、致谢或仍有动作时调用 `confirm_final_body`。

## 模型看到的输出约定

带真实工具调用的步骤（与 0.4.5 相同）：

```text
我先读取相关文件并检查配置。

（同一回复中发出真实的 tool call，例如 read / get_goal / pwsh）
```

任务真正完成、不再调用真实工具时：

```text
（完整的最终回答，可包含 Markdown 与代码）

（同一回复中附带一次 tool call：confirm_final_body，参数为 {}）
```

如果上一条完整正文已被暂扣且尚未确认，也可以用下一步的单独确认：

```text
（仅 tool call：confirm_final_body，参数为 {}，无可正文）
```

插件移除确认工具调用后，用户看到的仍是普通最终回答；该步骤不会显示为旁白过程行。

## `/narrator` 命令

```text
/narrator status                         # 当前设置、门禁与正文确认状态
/narrator on | off                       # 同时切换旁白 / 先问 / 插话即停
/narrator narration on|off               # 只切旁白（提示词 + 工具前门禁 + 正文确认）
/narrator gate on|off                    # 只切不可逆确认
/narrator interrupt on|off               # 只切插话即停
/narrator children report|soft|off
/narrator reset                          # 清除命令覆盖，回到配置默认值
```

命令覆盖保存在 `$DSH_HOME/narrator/state.json`，只保存显式切换过的键。

## 配置

```yaml
- id: narrator
  name: dsh-voiceover
  config:
    narration: true              # 提示词 + 工具前旁白门禁 + 显式正文确认
    maxNarrationDenials: 2       # 工具前连续静默最多拦截 2 次；0..10，0 = 仅提示词
    maxNarrationContinuations: 2 # 空/未完成纯旁白的回合级续行上限；0..10
    maxOutputRetries: 2          # 未确认文本、空回复、泄漏草稿的提交前重写次数；0..10
    gate: true                   # 不可逆动作先问用户才放行
    interrupt: false             # 可选：执行中用户插话则取消并改向
    children: report             # 子代理不可逆动作：report | soft | off
    quietTools: []               # 显式豁免旁白与不可逆门禁的工具名通配
```

### 本地桌面 profile 启用

本机 `desktop` profile 通过 `dsh-narrator` 依赖指向 `D:\dsh-work\dsh-narrator`。
安装/启用后运行 `/narrator status`，应看到 `输出校验` 一行包含
`confirm_final_body` 与“固定安全说明正常收尾（不报错）”。

**工具白名单注意：** 若 profile 配置了 `@deepseek-ai/dsh-tool-registry-native`
的 `config.allow` 白名单（本机 desktop profile 就有），必须将新工具
`confirm_final_body` 也加入该 `allow` 列表；否则插件会显示为 active、提示词和
门禁也会生效，但模型看不到也不能调用确认工具。只追加这一个工具名即可，随后
配置热重载会把 `tool-addition` 记录到会话，或重启桌面应用使新请求生效。

## 实现时序

1. 插件在 `lib/index.js` 注册 `confirm_final_body` 原始工具定义（零依赖，不导入
   `@deepseek-ai/*`）、`llm/stream` 确认投影、`agent/assistant-stream` 观察与
   `agent/request-finish` 提交前守卫。
2. `llm/stream` 仅处理主模型请求（`purpose === undefined`、有 `sessionId` 与
    `toolHistory`、对象 `signal`），辅助模型请求直接透传。它缓冲整段流，按块索引
   重建可见文本与工具调用；当且仅当唯一/全部工具调用都是 `confirm_final_body`、
   结束原因为正常 `tool-calls`/`stop`，且正文非空或存在上一条完整候选时，记录
   本次 `signal` 已确认，删除确认调用相关的块，将 `finish.reason` 从 `tool-calls`
   归一为 `stop`。裸确认时会用合成文本块提交保存的候选正文。
3. 改写 DeepSeek v1 `replayState.blocks` 以匹配剩余块；无法对齐或未知提供方
   元数据保守丢弃，避免留下错位重放状态。无确认调用的流原样透传。
4. `agent/assistant-stream` 继续重建净化后的可见文本与 `hasToolCalls`；带真实
   工具的步骤不触发任何正文确认重写，只检查泄漏草稿。
5. `agent/request-finish` 对无工具尝试检查：泄漏草稿/未确认文本 → 预算内修复并
   记住上一条候选，预算耗尽后武装安全说明并返回一次内部 retry；空回复 → 修复或
   交给续行；已确认且非泄漏的无工具回复直接通过。安全说明由 `llm/stream` 直接
   合成并标记为已确认，DSH 正常提交并结束轮次。
6. 0.4.5 的 `tools/pre-execute` 旁白门禁、不可逆动作门禁、插话即停和
   `agent/turn-stopping` 纯旁白续行守卫完整保留。`confirm_final_body` 被列入
   内置豁免，即使极端情况下确认调用未被投影剥离，也不会被旁白门禁误拦。
7. Web 客户端样式与 0.4.5 相同：只装饰 DSH 原生 `data-turn-process-member="true"`
   的中间回复为紧凑旁白行；最终回答不带该标记，不受影响。

## 行为边界

- **确认是模型的明确选择。** 如果模型错误地在一段旁白后调用
  `confirm_final_body`，协议会按模型确认处理；提示词和工具描述明确禁止这种用法。
  本机制解决的是“启发式漏判导致旁白被当正文提交”，不是判断模型是否撒谎。
- **未确认文本会被暂扣，耗尽时给出安全说明。** 若模型持续不确认且重试预算耗尽，
  本轮不会提交未确认原文，也不会以红色运行错误结束；用户看到固定安全说明，提示
  回复“继续”或重新提交任务。已执行的操作和工具结果不受影响。
- **空回复与 0.4.5 兼容。** 空回复重试预算耗尽后仍允许进入原有续行守卫；续行预算
  耗尽后按 DSH 原生行为结束。
- **不修改已提交正文语义。** 确认后的最终正文按模型原文显示；插件只剥离确认工具
  调用和必要的重放元数据，不改写正文内容，不做事实或安全审查。
- **只约束根代理直接工具。** 子代理、程序化嵌套调用与 `ask_user_question` 维持
  0.4.5 的豁免路径；`quietTools` 可豁免旁白/门禁，但不会豁免最终正文确认。
- **需要工具注册表。** 插件 `inject` 包含 `tools` 服务；没有工具注册表的 profile
  不会加载它。原生/PTC 根注册表均可看到 `confirm_final_body` 的 schema。

## 验证

- `npm test`：零依赖 `node:test` 套件 **85 项全部通过**（0.4.5 基线 65 项 + 新增
  20 项确认协议/投影/守卫/插件接线测试）。覆盖：确认工具 schema、最终正文 + 确认
  被接受并剥离、裸确认上一条候选、确认与真实工具混用被忽略、无正文/截断/错误结束
  不接受确认、普通工具步骤与未确认最终原样透传、`replayState` 对齐与保守丢弃、
  按请求清理确认状态、辅助/关闭旁白透传、投影异常 fail-open、插件端到端确认、
  未确认重写与通知、预算耗尽安全说明（不发提供方请求、无异常）、空回复续行放行。
- **真实 DSH `0.4.0-rc.1` headless + 本地 OpenAI-compatible 模拟模型**：5 个隔离
  场景全部通过。
  1. `confirmed-final`：1 次主请求，确认调用被剥离，最终正文一次提交，无工具事件。
  2. `unconfirmed-then-confirmed`：先发纯旁白被暂扣为隐藏尝试，收到
     `voiceover output repair` 通知，第二次以确认后的最终正文完成；旁白未出现在
     最终正文/事件流。
  3. `bare-confirm-previous-candidate`：先给出完整候选正文被暂扣，下一步单独调用
     `confirm_final_body`（无正文），2 次请求后提交上一条候选正文，无安全说明。
  4. `exhausted-safe-fallback`：连续 3 次未确认旁白，2 条修复通知后第 3 次武装安全
     说明并由下一流直接播发；退出码 0、回合 `completed`、仅 3 次提供方请求、仅提交
     固定安全说明，原文只存在于隐藏 `assistant/attempt`。
  5. `real-tool-step`：旁白 + 真实 `get_goal` 工具 + 最终确认正文，2 次请求，
     `get_goal` 只执行一次。
- 上述结果证明协议、投影、重试和 DSH 集成时序；外部真实模型的服从性与措辞质量
  需在启用后的真实会话中观察。

## 回滚

- 当前源码仓库的历史 `master`/`dd6950e` 保存 0.8.0；备份安装包位于
  `D:\dsh-work\_backup\dsh-voiceover-0.8.0.tgz`，上一版确认包位于
  `D:\dsh-work\_backup\dsh-voiceover-0.4.5-confirm.1.tgz`，桌面 profile 备份位于
  `D:\dsh-work\_backup\desktop-profile-package-before-voiceover-confirm-20261231.json`
  与 `desktop-cordis.patch-before-voiceover-confirm-20261231.yml`。
- 回滚到旧版源码：`git -C D:\dsh-work\dsh-narrator switch master`（恢复 0.8.0
  工作树）；随后在插件管理页停用/启用或重启桌面应用。
- 回滚桌面 profile 的工具白名单：从 `tool-registry-native.config.allow` 中删除
  `confirm_final_body` 一行（本机修改前副本位于
  `D:\dsh-work\_backup\desktop-cordis.patch-before-allow-confirm-tool-20261231.yml`，
  启用插件前的原始副本位于
  `D:\dsh-work\_backup\desktop-cordis.patch-before-voiceover-confirm-20261231.yml`）。
- 回滚到旧安装包：在 `desktop` profile 中安装备份的 0.8.0 tgz 并在插件页启用；
  或保持新版本停用，恢复为原 0.4.5/0.8.0 行为。`/narrator narration off`
  可只关闭旁白/确认/门禁并直接透传，不改 profile 依赖。

## 历史与许可

项目源自 `Chasterccj/dsh-narrator 0.1.0` 及其衍生版 `luckyzhou666/dsh-voiceover`。
本版本以 `dsh-voiceover 0.4.5` 为基线，保留原上游 MIT 许可（见
[LICENSE-UPSTREAM-MIT](LICENSE-UPSTREAM-MIT)）与衍生版 MITNC-1.0 许可（见
[LICENSE](LICENSE)）；来源与分层署名见 [NOTICE.md](NOTICE.md)。
