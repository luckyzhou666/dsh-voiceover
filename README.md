# dsh-voiceover 1.0.0

> 面向 DeepSeek Harness（DSH）的旁白与最终正文确认插件：真实工具步骤先给用户一句简短旁白；无工具的最终正文必须由模型显式调用 `confirm_final_body` 确认后才会提交。

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

运行时零第三方依赖、无需编译、不修改 DSH 安装目录。已在真实 DSH `0.4.0-rc.1` headless 与桌面环境验证。

其他电脑的完整安装步骤、白名单配置、验收与故障排查见 **[INSTALL.md](INSTALL.md)**。GitHub Release：<https://github.com/luckyzhou666/dsh-voiceover/releases/tag/v1.0.0>，安装包为 `dsh-voiceover-1.0.0.tgz`。

## 行为概览

1. **真实工具步骤必须有可见旁白。** 根代理直接调用工具前，必须在同一条回复里先写自然语言正文；缺失时 `tools/pre-execute` 以 `NARRATOR-NO-NARRATION` 暂缓该批工具，要求模型补上旁白后立即重试，默认每回合最多连续拦截 2 次。
2. **最终正文必须由模型确认。** 模型完成任务时写出完整最终正文，并在同一回复附带一次内部工具调用 `confirm_final_body`（无参数）。插件在 `llm/stream` 中移除确认调用，只把正文作为普通最终 `assistant/message` 提交；确认调用不执行、不显示，也不产生旁白过程行。
3. **支持单独确认上一条候选。** 如果完整正文因缺少确认已被暂扣，模型可以在下一步只调用 `confirm_final_body`（不带正文），确认紧邻的上一条完整候选；插件会提交保存的候选正文。新正文或真实工具调用会丢弃旧候选。
4. **未确认文本不会成为正文。** 无真实工具调用、也没有合法确认的回复会在提交前被暂扣，并收到固定 `voiceover output repair` 通知要求重写。
5. **预算耗尽时安全收尾。** `maxOutputRetries`（默认 2，范围 0..10）用完后，未确认文本与泄漏草稿仍不会提交；插件在下一模型流中不调用提供方，直接提交一条固定安全说明，轮次正常 `completed`，不会因保护逻辑抛错导致界面报红。`maxOutputRetries: 0` 表示零自动重写，首次未确认/泄漏尝试就进入安全收尾。
6. **混用确认与真实工具不算确认。** 同一回复里若除 `confirm_final_body` 外还有真实工具调用，插件只移除确认调用并忽略该确认，真实工具照常执行，后续最终正文仍需重新确认。

插件提示词由 `lib/prompt.js` 通过 `systemPrompt.context()` 自动注入，安装后不需要手工复制提示词。

## 通用安装与验收

### 环境

- DSH `>= 0.3.0-rc.2`；推荐使用带插件管理页的 Web/Desktop profile。
- 插件运行时零依赖、无构建步骤；仅开发测试需要 Node.js 22+。
- 安装包：<https://github.com/luckyzhou666/dsh-voiceover/releases/download/v1.0.0/dsh-voiceover-1.0.0.tgz>
- 下载后请按 Release 页面标注的 SHA-256 校验安装包（Windows 可用 `Get-FileHash -Algorithm SHA256 <tgz路径>`）。

### 安装与启用

**方式一：插件管理页（推荐，会默认启用 bundle）**

1. 下载 Release 中的 `dsh-voiceover-1.0.0.tgz`（或克隆仓库后直接选择仓库目录）。
2. 打开 DSH 的 **插件** 页面，使用 **添加插件** 选择该 tgz 或本地仓库目录。
3. 确认列表中的 `dsh-voiceover` 已启用；如有提示则重启 DSH，或让配置热加载完成。

**方式二：命令行（CLI 只负责安装依赖，仍需启用 bundle）**

```powershell
# 直接安装 Release 安装包
dsh plugin --profile desktop add "https://github.com/luckyzhou666/dsh-voiceover/releases/download/v1.0.0/dsh-voiceover-1.0.0.tgz"

# 或安装 Git 仓库（示例）
# dsh plugin --profile desktop add "https://github.com/luckyzhou666/dsh-voiceover.git"
```

CLI 会把参数转发给 profile 的包管理器，不保证把新组合包写入启用列表。安装后在 **插件** 页面启用 `dsh-voiceover`（或使用 `plugin_manager` 的 `install_bundle` / `set_bundle`）。将 `desktop` 替换成实际 profile 名。

### 推荐配置

在 profile 的 `cordis.patch.yml` 中保留以下覆盖；若 profile 已有相同 id 的配置，合并内容而不是重复添加。

```yaml
- id: ui-chat
  name: "@deepseek-ai/dsh-client-ui-chat"
  config:
    foldedReplies: final        # 回合结束后折叠过程旁白，只留下最终回答

- id: narrator
  name: dsh-voiceover
  config:
    narration: true             # 旁白 + 工具前门禁 + 最终正文确认
    maxNarrationDenials: 2      # 同一回合连续静默最多拦截 2 次；0..10
    maxNarrationContinuations: 2
    maxOutputRetries: 2         # 未确认/泄漏/空回复的提交前重写次数；0..10
    gate: true                  # 不可逆动作先询问用户才放行
    interrupt: false            # 推荐显式关闭；省略时运行默认值为 true
    children: report            # 子代理不可逆动作：report | soft | off
    quietTools: []              # 显式豁免旁白/不可逆门禁的工具名通配
```

### AGENTS.md 行为约定

插件策略由 `lib/prompt.js` 自动注入；为让其他电脑上的模型也稳定看到同一套可见输出与确认约定，请把 [INSTALL.md 第 5 节](INSTALL.md) 的完整段落追加到目标电脑的全局 `~/.dsh/AGENTS.md`（Windows `C:\Users\<用户名>\.dsh\AGENTS.md`）或当前项目根目录的 `AGENTS.md`。若目标文件里已有旧的 dsh-voiceover 信封/标签段，先删除旧段，不要与新约定并存。

### 工具白名单（容易漏掉）

如果 profile 配置了 `@deepseek-ai/dsh-tool-registry-native` 的 `config.allow`，必须把 `confirm_final_body` 追加进已有列表：

```yaml
- id: tool-registry-native
  name: "@deepseek-ai/dsh-tool-registry-native"
  config:
    allow:
      # …保留原有全部工具名…
      - confirm_final_body
```

否则插件会显示为 active、提示词与工具前门禁也会生效，但模型看不到确认工具，正常最终正文会被暂扣并退到安全说明。若 profile 没有配置 `allow` 白名单，则无需此步骤。修改白名单后等待配置热重载，或重启 DSH 并新开一个会话。

### 验收清单

1. 运行 `/narrator status`：应看到停用词为 on，以及 `输出校验` 一行包含 `confirm_final_body` 和“超出预算时暂扣并用固定安全说明正常收尾（不报错）”。
2. 新开一个会话，让模型执行一个只读多步任务（例如“读取目标并确认当前目标状态，然后给出最终结果”）：
   - 执行中每一步工具前应出现一条简短旁白，工具正常调用；
   - 最终回答只出现一次完整正文，不把过程旁白当正文重复；
   - 回合完成后过程旁白按原生折叠，只保留最终回答。
3. 让模型直接给出最终答复（无工具调用）：正常情况下最终答复带一次 `confirm_final_body` 工具确认；若模型未确认，应看到修复通知或固定安全说明，而不是旁白被当作最终正文，也不应出现红色运行失败。
4. 在确认工具列表中应能启用/调用 `confirm_final_body`（可通过模型工具列表或插件页检查）。

### 让其他电脑上的模型安装

把下面这段发给有包安装能力的 DSH 模型即可；它引用了本仓库的安装文档与 Release 包：

```text
请阅读 https://github.com/luckyzhou666/dsh-voiceover/blob/master/INSTALL.md，
按其中步骤在这台电脑当前的 DSH profile 安装并启用 dsh-voiceover 1.0.0。
完成后请核对 /narrator status、confirm_final_body 工具可见性，并按验收清单测试。
```

## 模型看到的输出约定

带真实工具调用的步骤：

```text
我先读取相关文件并检查配置。

（同一回复中发出真实的 tool call，例如 read / get_goal / pwsh）
```

任务完成、不再调用真实工具时：

```text
（完整的最终回答，可包含 Markdown 与代码）

（同一回复中附带一次 tool call：confirm_final_body，参数为 {}）
```

如果完整正文已被暂扣且尚未确认，也可以在下一条回复单独确认：

```text
（仅 tool call：confirm_final_body，参数为 {}，无可见正文）
```

插件移除确认工具调用后，用户看到的仍是普通最终回答，不会产生旁白过程行。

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

## 主要配置项

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `narration` | `true` | 旁白提示 + 工具前门禁 + 最终正文确认总开关 |
| `maxNarrationDenials` | `2` | 同一回合连续无旁白时最多拦截次数；`0` 仅保留提示词 |
| `maxNarrationContinuations` | `2` | 空回复/纯旁白续行上限；`0` 关闭执行层续行 |
| `maxOutputRetries` | `2` | 未确认文本、空回复、泄漏草稿的提交前重写次数；`0` 直接安全收尾 |
| `gate` | `true` | 不可逆动作需同回合询问用户 |
| `interrupt` | `true` | 运行中用户插话取消当前回合（建议按需设为 `false`） |
| `children` | `report` | 子代理遇到不可逆动作时交回父代理 |
| `quietTools` | `[]` | 豁免旁白/不可逆门禁的工具名通配；不豁免最终正文确认 |

## 实现时序

1. 插件注册 `confirm_final_body` 工具、`llm/stream` 确认投影、`agent/assistant-stream` 观察与 `agent/request-finish` 提交前守卫。
2. `llm/stream` 仅处理主模型请求，缓冲整段流并按块索引重建可见文本、工具调用与 finish 信息：
   - 存在 `confirm_final_body`、没有其他真实工具调用、正文含实质字符或存在上一条完整候选、结束原因不是 `error`/`aborted`/`max-tokens` 时，标记当前请求 `signal` 已确认；
   - 删除确认调用的 `block-start`/`tool-call-delta`/`block-end` chunks，把已确认回复的 `finish.reason` 从 `tool-calls` 归一为 `stop`；
   - 裸确认时用保存的候选正文合成文本块，并丢弃无法对齐的提供方重放元数据；
   - 无确认调用的流原样透传。
3. `agent/assistant-stream` 重建投影后的可见文本与 `hasToolCalls`；带真实工具的步骤不因正文格式重试或重写。
4. `agent/request-finish` 对无工具尝试检查：泄漏草稿/未确认文本在预算内重写并记住候选，预算耗尽时武装安全说明并返回一次内部 retry；空回复可进入原有续行守卫；已确认且非泄漏的回复直接通过。
5. 确认状态保存在按 `signal` 索引的进程内 `WeakSet`，上一条候选正文保存在进程内 `WeakMap`，不写磁盘或日志，随请求信号回收。
6. 安全说明由固定常量 `SAFE_FALLBACK_NOTICE` 合成，不包含被暂扣原文、内部推理或草稿。

## 行为边界

- **确认是模型的明确选择。** 如果模型错误地用 `confirm_final_body` 确认一段旁白，协议会按确认处理；提示词和工具描述明确禁止这种用法。
- **未确认文本不会提交。** 预算耗尽后用户看到固定安全说明，可回复“继续”或重新提交任务；原文只作为隐藏尝试存在。
- **不修改正文语义。** 确认后的最终正文按模型原文显示；插件只剥离确认工具调用与必要的重放元数据，不做事实或安全审查。
- **空回复后仍可续行。** 空回复重试预算耗尽后进入有限续行守卫，续行预算耗尽后按 DSH 原生行为结束。
- **只约束根代理直接工具。** 子代理、程序化嵌套调用与 `ask_user_question` 保持豁免；`quietTools` 不影响最终正文确认。
- **需要工具注册表。** 插件 `inject` 包含 `tools` 服务；没有工具注册表的 profile 不会加载它。

## 开发与验证

```powershell
npm test
npm pack
```

- 零依赖 `node:test` 套件 **85 项全部通过**：旁白门禁、最终确认协议、裸确认上一条候选、确认与真实工具混用、重放元数据、预算耗尽安全说明、空回复续行、提示词、命令、客户端样式与插件端到端接线。
- 真实 DSH `0.4.0-rc.1` headless + 本地 OpenAI-compatible 模拟模型，5 个隔离场景全部通过：
  1. `confirmed-final`：1 次请求，确认调用被剥离，最终正文一次提交，无工具事件。
  2. `unconfirmed-then-confirmed`：先暂扣未确认旁白，再以确认后的最终正文完成。
  3. `bare-confirm-previous-candidate`：暂扣完整候选后，下一步裸调用确认工具，提交上一条候选正文。
  4. `exhausted-safe-fallback`：连续 3 次未确认，退出码 0、回合 `completed`、仅 3 次提供方请求、仅提交固定安全说明，原文只存在于隐藏尝试。
  5. `real-tool-step`：旁白 + 真实 `get_goal` 工具 + 确认正文，2 次请求，工具只执行一次。
- 验证覆盖协议、投影、重试与 DSH 集成时序；外部真实模型的服从性需在目标环境中实际观察。

## 回滚与停用

- 仅关闭功能：`/narrator narration off`（或 `/narrator off`），不改依赖与白名单。
- 临时停用插件：在插件页停用/取消选择 `dsh-voiceover`。
- 若曾为插件白名单添加 `confirm_final_body`，停用后可把该行从 `tool-registry-native.config.allow` 删除。
- 更新安装包前建议保留原 profile 的 `package.json`、`cordis.patch.yml` 与安装包备份，以便恢复。

## 安装文档

完整跨电脑步骤、白名单、验收与故障排查见 [INSTALL.md](INSTALL.md)。

## 许可与来源

项目基于上游 `Chasterccj/dsh-narrator` 及社区衍生工作；上游原始代码按 MIT 许可提供（见 [LICENSE-UPSTREAM-MIT](LICENSE-UPSTREAM-MIT)），衍生部分按 MITNC-1.0 提供（见 [LICENSE](LICENSE)）。来源、署名与分层许可见 [NOTICE.md](NOTICE.md)。
