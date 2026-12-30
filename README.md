# dsh-voiceover · 旁白提醒 0.5.0

> 给 DeepSeek Harness 的对话加一点可读性：模型可以自愿用一句简短普通文字说明下一步做什么；插件把中间过程呈现为紧凑旁白行。**默认只提醒与建议，不拦截工具、不扣留或改写回复、不替换最终答复。**

[![CI](https://github.com/luckyzhou666/dsh-voiceover/actions/workflows/ci.yml/badge.svg)](https://github.com/luckyzhou666/dsh-voiceover/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/dsh-voiceover.svg)](https://www.npmjs.com/package/dsh-voiceover)
[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

`dsh-voiceover` 是社区衍生版 `dsh-narrator 0.3.0` 的延续，原名 `dsh-narrator`；从这里开始使用独立包名、仓库和发布线。`/narrator` 命令与旧配置键继续保留。

面向 DSH `0.3.0-rc.2` 及以上。运行时零依赖、无需构建；不修改 DSH 安装文件。

## 0.5.0 的默认行为

- **提醒，不是契约。** 系统提示只建议模型在有助于理解时，用普通正文写一句简短的中文进度（接下来做什么、为什么）。没有专用标签、没有信封、没有长度或排版检查，省略也完全正常。
- **普通回复直接通过。** 不注册 `llm/stream`、`agent/request-finish`、`agent/assistant-stream`、`agent/turn-stopping`、`tools/pre-execute` 等拦截钩子。无论模型输出普通文本、Markdown、代码块还是带标签的文本，DSH 收到什么就是什么；没有自动重试、扣留、固定降级说明或替代答复。
- **任务由模型与 DSH 正常推进。** 旁白不会结束回合，也不会被计作完成；是否调用工具、何时给最终答案仍由模型自己决定。
- **界面只是呈现。** Web 客户端将 DSH 标记的中间助手正文渲染为紧凑旁白行，完成、中断或失败的回合可折叠/展开过程；它不改变任何消息内容或执行状态。
- **私人思考仍应留在隐藏 reasoning。** 提示会继续建议模型不要把草稿、自纠或内部推演写进可见正文；这是行为建议，不保证自动识别或过滤所有误输出。

## 安装与启用

```sh
# npm 安装（本版在本地源码验证后提交；npm 发布按维护者节奏进行）
npm install dsh-voiceover

# 或在 DSH profile 依赖中使用本地 checkout
# "dsh-narrator": "link:D:/dsh-work/dsh-narrator"
```

在 DSH profile 的 `dsh.profile.bundles` 加入 `dsh-narrator`，重启 DSH。默认无需任何配置：

```yaml
- id: narrator
  name: dsh-voiceover
  config:
    narration: true        # 是否注入普通正文的旁白建议，默认 true
    # 可选：mode: strict   # 只有显式写出才启用旧的严格防护；默认 advisory
```

旧配置里的 `gate: true`、`interrupt: false`、`maxNarrationDenials`、`maxOutputRetries` 等键仍会被解析，但在默认 `mode: advisory` 下不会激活拦截行为。`mode` 只从配置读取，旧状态文件中的 `/narrator` 开关不能把它切成严格模式。

### `/narrator` 命令

- `/narrator status`：显示当前模式、开关和建议状态。advisory 会明确标注“不拦截、不扣留、不替换、不强制重试”。
- `/narrator narration off`：停止注入旁白建议；`on` 恢复。
- `/narrator off` / `on`：切换兼容的旁白/门禁/插话设置；advisory 下三者的拦截或取消行为仍不启用，只影响提醒文本。
- `/narrator reset`：清除 `/narrator` 持久化覆盖，恢复配置。

## 可选严格模式（显式启用，非默认）

如果明确需要在模型流上做格式/草稿拦截，可在自己的 profile 配置中显式设置：

```yaml
- id: narrator
  name: dsh-voiceover
  config:
    mode: strict
```

严格模式保留 0.4.6/0.4.7 的实验性契约：模型必须使用 XML 风格信封包装正文，否则该次可见文本被扣留并按预算重写；耗尽后以固定安全说明收尾而不抛错。它仍可能因模型漏写格式而触发重写、延迟或固定说明替代最终答复，因此不是默认值，也不适合需要自由正文或高可靠完成任务的场景。启用前请阅读下方行为边界；它不提供“内部思考绝不泄漏”的保证。

## 行为边界

- 本插件不是安全沙箱或隐私过滤器。advisory 模式按设计不检查模型自由文本，模型仍可能把草稿、错误中间结论、标签或非中文内容写进可见回复；降低这类输出需要模型自身遵守提示、系统提示和评测约束，插件不再以隐藏原文、阻塞任务或伪造最终答复来“补救”。
- 宽度、语气、是否每步都有说明由模型决定；有旁白不等于任务已完成，没有旁白也不等于出故障。
- 客户端依赖 DSH 稳定的 `data-chat-flow-kind`、`data-turn-process-member` 等 DOM 属性；后端升级后可检查页面呈现，但不应修改 DSH 安装目录。
- `/narrator on|off` 的持久化覆盖按 DSH home 保存；`narration:false` 时不注入建议文本。

## 验证

- `npm test`：零依赖 `node:test` 套件，共 **94 项**。覆盖配置默认值与显式 strict 校验、advisory 提示不含标签/拦截/fallback 用语、插件默认不注册任何拦截 hook、`/narrator` 状态与持久化，以及可选严格模式的既有安全降级/词法/呈现测试。
- 真实隔离 DSH `0.4.0-rc.1` headless loop（官方 CLI + 本地 SSE mock）验证默认 advisory：普通未包装最终答复原样提交并正常完成（1 次主请求、无通知、无重写）；普通带工具调用的过程文字原样显示为过程消息，工具继续执行并产出最终答复；带旧式标签或长段普通文本的最终答复也不被扣留或替换。

## 历史与许可

项目源自 `Chasterccj/dsh-narrator 0.1.0`。上游 MIT 许可与版权原文见 [LICENSE-UPSTREAM-MIT](LICENSE-UPSTREAM-MIT)；衍生版维护者原创部分自 0.4.2 起采用 [MITNC-1.0](LICENSE)。来源、署名与分层许可见 [NOTICE.md](NOTICE.md)。修改记录见 [CHANGELOG.md](CHANGELOG.md)。
