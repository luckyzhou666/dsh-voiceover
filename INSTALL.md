# dsh-voiceover 1.0.0 跨电脑安装与验收指南

本文面向另一台电脑上的 DeepSeek Harness（DSH）用户，也适合交给 DSH 里的模型按步骤执行。目标不是只让插件显示“已安装”，而是让运行时真正具备：

- 真实工具步骤前的简短可见旁白；
- 最终无工具正文必须由模型调用 `confirm_final_body` 确认；
- 未确认正文被暂扣，重试预算耗尽时以固定安全说明正常收尾而不是报错；
- 回合完成后折叠过程旁白，只保留最终回答。

## 1. 前提与安装包

- DSH 版本 `>= 0.3.0-rc.2`；推荐使用带 **插件** 管理页的 Desktop/Web profile。已在 DSH `0.4.0-rc.1` 实际验证。
- 插件零运行时依赖、无需构建；只有运行测试需要 Node.js 22+。
- 安装包来自 GitHub Release：

  <https://github.com/luckyzhou666/dsh-voiceover/releases/download/v1.0.0/dsh-voiceover-1.0.0.tgz>

- 下载后按 Release 页面标注的 SHA-256 校验安装包；Windows 可执行
  `Get-FileHash -Algorithm SHA256 <tgz路径>` 对照。

- 插件源码：<https://github.com/luckyzhou666/dsh-voiceover>

安装包不在 npm 上单独发版；请使用上面的 GitHub Release 包或仓库地址，不要只按包名安装。

## 2. 备份现有 profile

在修改前，找到当前 profile 目录：

- 默认 `$DSH_HOME` 是用户目录下的 `.dsh`；Windows 通常是 `C:\Users\<用户名>\.dsh`。
- Desktop profile 是 `$DSH_HOME\profiles\desktop`；Web/自定义 profile 换成实际名字。
- 备份该目录下的 `package.json`、`cordis.patch.yml` 与 `pnpm-lock.yaml`（如果存在）。

```powershell
$profileDir = Join-Path $env:USERPROFILE ".dsh\profiles\desktop"
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$backup = Join-Path $env:USERPROFILE "_backup\dsh-voiceover-install-$stamp"
New-Item -ItemType Directory -Path $backup -Force | Out-Null
Copy-Item (Join-Path $profileDir "package.json") $backup -ErrorAction SilentlyContinue
Copy-Item (Join-Path $profileDir "cordis.patch.yml") $backup -ErrorAction SilentlyContinue
Copy-Item (Join-Path $profileDir "pnpm-lock.yaml") $backup -ErrorAction SilentlyContinue
Write-Output "备份目录：$backup"
```

## 3. 安装插件包

### 方式一：DSH 插件管理页（推荐）

1. 在浏览器打开上面的 Release 页面，下载 `dsh-voiceover-1.0.0.tgz`，或用 Git 克隆仓库。
2. 打开 DSH 的 **插件** 页面，使用**添加插件**入口（不同 DSH 界面版本的按钮名称可能略有差异）：
   - 选择刚刚下载的 tgz 或仓库目录；或输入包的本地路径/Git 地址；
   - 如果界面只允许输入包名，则改用下面的 CLI 方式。
3. 插件管理页安装新组合包后通常会默认启用 `dsh-voiceover`；请确认其处于已启用状态。

### 方式二：CLI 安装

`dsh plugin` 会把参数转发给 profile 的 pnpm。安装本地下载的 tgz：

```powershell
# 下载后替换为你的实际 tgz 路径
dsh plugin --profile desktop add "C:\Users\<用户名>\Downloads\dsh-voiceover-1.0.0.tgz"
```

也可以直接传 URL：

```powershell
dsh plugin --profile desktop add "https://github.com/luckyzhou666/dsh-voiceover/releases/download/v1.0.0/dsh-voiceover-1.0.0.tgz"
```

**重要：** CLI 命令负责安装依赖，不保证自动把新组合包加入启用列表。安装后二选一完成启用：

- 到 DSH **插件** 页面找到 `dsh-voiceover` 并开启；或
- 编辑 `$DSH_HOME\profiles\<profile>\package.json`，确保 `dsh.profile.bundles` 数组中有 `"dsh-voiceover"`，然后重启 DSH。

如果终端找不到 `dsh` 命令，直接使用插件管理页即可，不需要手动改 profile。

## 4. 合并推荐配置

在 `$DSH_HOME\profiles\<profile>\cordis.patch.yml` 中按 `id` 合并以下项；已有相同 `id` 时只补充缺失字段，不要重复写整个顶层条目。`ui-chat` 的 `foldedReplies: final` 负责完成后折叠过程旁白，`narrator` 的 `interrupt: false` 与本插件验证环境保持一致。

```yaml
- id: ui-chat
  name: "@deepseek-ai/dsh-client-ui-chat"
  config:
    foldedReplies: final

- id: narrator
  name: dsh-voiceover
  config:
    narration: true
    maxNarrationDenials: 2
    maxNarrationContinuations: 2
    maxOutputRetries: 2
    gate: true
    interrupt: false
    children: report
    quietTools: []
```

说明：

- 不写 `narrator` 配置时插件也能加载，默认 `narration: true`、`gate: true`、`interrupt: true`；若希望与本指南完全一致，显式设置 `interrupt: false`。
- 若 `cordis.patch.yml` 不存在，可创建一个顶层 YAML 数组并写入上述条目；若文件已有其他条目，保留它们并合并。
- 若已有 `ui-chat` 配置，只追加/修改 `foldedReplies: final`，不要覆盖其他字段。

## 5. 在目标电脑的 AGENTS.md 中添加以下约定

插件的系统策略会由 `lib/prompt.js` 自动注入，`AGENTS.md` 不是运行必需；但它会被 DSH 作为全局/工作区指令加载，能让目标电脑上的模型在每一轮都看到同一套可见输出与确认约定。推荐把下面的段落写入：

- **全局生效：** `~/.dsh/AGENTS.md`（Windows：`C:\Users\<用户名>\.dsh\AGENTS.md`）；或
- **仅当前项目生效：** 目标项目根目录的 `AGENTS.md`。

如果目标文件里已有针对 `dsh-voiceover` 的旧信封/标签类段落，请先删除旧段，不要与新约定并存。将下面代码块中的 Markdown 原文追加到目标 `AGENTS.md`：

```markdown
## dsh-voiceover 1.0.0 旁白与最终正文确认约定

- 调用任何真实工具之前，必须在同一条回复中先写 1–2 句简短、具体的用户可见旁白，说明即将做什么以及为什么；工具调用照常放在同一回复中，不能只发工具调用。每一步都要重新写，不要重复上一步的旁白。
- 任务真正完成、不再调用真实工具时，写出完整最终回答，并在同一回复附带一次工具调用 `confirm_final_body`（参数 `{}`）。插件会移除确认调用并只把正文作为最终回答显示。
- 如果插件提示上一条完整最终回答被暂扣，可以重发“完整正文 + `confirm_final_body`”，或在下一步仅调用 `confirm_final_body` 确认紧接着的上一条完整候选正文。
- 绝不能为过程旁白、进度说明、计划、致谢或仍有工作待做的回复调用 `confirm_final_body`；也绝不能把 `confirm_final_body` 与任何真实工具调用放在同一回复。
- 不要把过程旁白当作最终回答单独发送。没有真实工具调用且未经确认的正文会被暂扣；若重试预算耗尽，插件会用固定安全说明收尾，该轮不会交付你的原始正文。
- 最终回答只写结论、改动与验证结果，不重复过程旁白；可正常使用 Markdown 与代码块。
- 内部推演、草稿、自纠、格式权衡只留在原生隐藏 reasoning，不写进可见正文；不要输出任何自定义信封或协议标签，按插件注入的系统策略执行。
- 不要在给用户的回复中提及确认工具的内部机制或这条约定本身。
```

保存后重启 DSH 或等到下一轮上下文重新组装。验证时可在新会话里让模型复述当前 voiceover 约定，确认它看到的是上述纯文本旁白 + `confirm_final_body` 规则。

## 6. 白名单检查（必须单独核对）

如果 profile 使用 `@deepseek-ai/dsh-tool-registry-native` 的 `allow` 白名单，必须把 `confirm_final_body` 加入同一列表：

```yaml
- id: tool-registry-native
  name: "@deepseek-ai/dsh-tool-registry-native"
  config:
    allow:
      # …保留已有全部工具名…
      - confirm_final_body
```

先检查 profile 的 `cordis.patch.yml` 是否已有 `allow:`：

```powershell
Select-String -Path (Join-Path $profileDir "cordis.patch.yml") -Pattern "tool-registry-native", "allow:", "confirm_final_body"
```

- **有 `allow` 列表：** 在列表里追加 `- confirm_final_body` 一行，保留原项；不要用本插件的短配置覆盖掉整份白名单。
- **没有 `allow` 列表：** 跳过，不要主动新建；新工具默认可见。

漏掉这一步的典型现象：插件显示 active、`/narrator status` 正常、工具前旁白也生效，但模型始终无法调用 `confirm_final_body`，最终回答会被暂扣并落到安全说明。

## 7. 重新加载并验收

1. 如果 profile 启用了 HMR/热重载，等待配置应用；不确定时在 DSH 中完全重启桌面应用或重启 DSH 服务，并**新开一个会话**。
2. 在会话中运行：

   ```text
   /narrator status
   ```

   应看到旁白为 `on`，且“输出校验”一行包含 `confirm_final_body` 与“超出预算时暂扣并用固定安全说明正常收尾（不报错）”。新会话也应已加载第 5 节写入的 `AGENTS.md` 约定。

3. 检查 `confirm_final_body` 是否已进入模型工具列表。若 DSH 版本提供 Inspector，可调用 `Tool.listTools` 搜索；否则向模型确认它能看到 `confirm_final_body` 工具。若看不到，先回到第 6 步检查白名单，再重启并新开会话。
4. 做一个只读多工具任务（例如“读取当前目标状态，然后用一两句话给出结论”）：
   - 每个真实工具调用前应有简短旁白，工具正常执行；
   - 最终回答应正常显示完整正文，而不是一句过程旁白；
   - 回合结束后过程旁白折叠，只留下最终回答；
   - 不应出现“final reply rejected …”这类红色运行失败。
5. 再让模型直接给一个无需工具的小任务最终答复：正常情况下最终答复会通过 `confirm_final_body` 提交；即使模型偶尔漏确认，也只会被暂扣并安全收尾，不会把旁白当正文，也不会把轮次变成红色错误。

## 8. 交给另一台电脑上的模型执行时的提示词

把下面整段作为用户消息发给 DSH 模型；它要求模型自行检查本机 profile 并按文档完成，而不是只口头说“已安装”。

```text
请在这台电脑当前的 DSH profile 安装并启用 dsh-voiceover 1.0.0，目标是真实具备旁白与最终正文确认功能：

1. 读取安装指南：https://github.com/luckyzhou666/dsh-voiceover/blob/master/INSTALL.md
2. 从 Release 页面下载安装包，并按该页面标注的 SHA-256 校验：
   https://github.com/luckyzhou666/dsh-voiceover/releases/download/v1.0.0/dsh-voiceover-1.0.0.tgz
   （哈希值以 Release 页面为准，下载后用 Get-FileHash 核对）
3. 备份当前 profile 的 package.json、cordis.patch.yml、pnpm-lock.yaml。
4. 通过 DSH 插件管理页安装该 tgz/仓库并启用 dsh-voiceover；若用 CLI，则执行
   dsh plugin --profile <当前profile> add <本地tgz或URL>，并确认 package.json 的
   dsh.profile.bundles 包含 dsh-voiceover。
5. 合并推荐配置：ui-chat.foldedReplies=final；narrator 配置 narration:true、gate:true、
   interrupt:false、children:report、maxOutputRetries:2。已有条目按 id 合并，不覆盖无关配置。
6. 把 INSTALL.md 第 5 节的完整约定追加到目标电脑的 ~/.dsh/AGENTS.md（或当前项目根目录
   AGENTS.md）；如已有旧 dsh-voiceover 信封/标签段，先删除旧段。保存后生效于下一轮/新会话。
7. 检查 tool-registry-native.config.allow 是否存在；存在则在原列表追加 confirm_final_body
   （保留原工具），不存在不要新建。
8. 重启或等待热加载，新开会话，执行 /narrator status 并按 INSTALL.md 第 7 节验收。
9. 告诉我：实际 profile、安装包/版本、AGENTS.md 写法与路径、是否添加白名单、/narrator status 结果、新会话验证结果。
   如果某一步失败，给出原始报错和已完成的步骤，不要声称已经成功。
```

## 9. 常见问题

- **`/narrator status` 显示正常，但最终总变成固定安全说明：** 通常是 `confirm_final_body` 不在 `tool-registry-native.allow`，或安装后没有重启/新开会话，模型仍在旧工具列表里。
- **插件已 active，但模型说没有 `confirm_final_body` 工具：** 检查白名单；确认使用的是已启用 `dsh-voiceover` bundle 的当前 profile；确认没有在另一个 profile 里安装。
- **看不到紧凑旁白标签或回合结束后不折叠：** 检查 `ui-chat` 是否有 `foldedReplies: final`，并刷新页面或重启 DSH 客户端。
- **工具调用前没旁白：** 确认 `narration: true` 且 `/narrator narration on`；检查是否把相关工具放进了 `quietTools`。
- **用户插话会中断当前回合：** 这是默认 `interrupt: true`；按第 4 节设为 `interrupt: false` 可与验证环境一致。
- **插件提示词与 `AGENTS.md` 的关系：** 插件策略由 `lib/prompt.js` 通过 `systemPrompt.context()` 自动注入；`AGENTS.md` 不是运行必需，但按第 5 节加入约定可让目标电脑上的模型稳定看到同一套行为要求。不要复制其他机器的 profile 路径或不相关约定，也不要保留旧信封段。
- **插件升级/替换后没有生效：** 重启 DSH 或新开一个会话；仅在同一会话里刷新不一定更新已捕获的模型工具列表。

## 10. 停用与回滚

- 仅关闭功能：在会话执行 `/narrator narration off`（或 `/narrator off`）。
- 停用插件：在插件管理页取消选择/停用 `dsh-voiceover`；CLI 安装的包可在确认启用状态已关闭后，通过 profile 包管理器移除。
- 若第 6 步添加了 `confirm_final_body`，停用时把它从 `tool-registry-native.allow` 中删除。
- 需要恢复整个 profile 配置时，用第 2 节的备份覆盖修改前的三份文件并重启 DSH。
- 只关闭确认/旁白功能而不改依赖时，`/narrator narration off` 会直接透传，不需要卸载插件。
