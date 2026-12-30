# dsh-voiceover · 辅助旁白 0.6.0

> 给 DeepSeek Harness 的动作步骤加一点可读性：主模型专注任务和工具调用，辅助模型只写一句简短的进度旁白。旁白作为普通助手正文进入 DSH 的过程消息，继续使用紧凑的「旁白」行样式。

[![CI](https://github.com/luckyzhou666/dsh-voiceover/actions/workflows/ci.yml/badge.svg)](https://github.com/luckyzhou666/dsh-voiceover/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/dsh-voiceover.svg)](https://www.npmjs.com/package/dsh-voiceover)
[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

`dsh-voiceover` 是社区衍生版 `dsh-narrator 0.3.0` 的延续，原名 `dsh-narrator`；从这里开始使用独立包名、仓库和发布线。`/narrator` 命令与旧配置键继续保留。

面向 DSH `0.3.0-rc.2` 及以上。运行时零依赖、无需构建；不修改 DSH 安装文件。

## 0.6.0 的默认行为

- **默认使用 `auxiliary` 模式。** 主模型专注完成实际任务、调用工具和编写最终答复；它的进度文案不再交给用户。带工具调用的步骤会由 DSH 界面中配置的辅助模型重新写一条简短旁白。
- **旁白只是过程消息，不是完成条件。** 旁白作为一条普通助手文本消息，和工具调用一起提交给 DSH。工具仍照常执行；辅助模型缺失、返回错误、超时或输出不可用时，只省略这一句旁白，主任务继续，不会拦截工具、重试主回复、扣留原文、替换最终答复或报错结束。
- **最终答复原样通过。** 没有工具调用的最终答复不调用辅助模型，不改写、不包装；主模型写了什么，DSH 就提交什么。最终答复会在主模型该步流结束后整体交回 DSH，因此不是逐 token 实时显示。
- **不要求模型写任何插件标签。** 主模型可以使用原生 reasoning 思考；辅助模型只输出纯文本短句，插件将其作为标准 `text` 块插入过程消息。Web 端沿用现有 DSH 分组与样式，不引入新的协议或标签。
- **隐私是明确的取舍。** 辅助旁白请求只包含最近一条真实用户请求的可见文本（最多 1600 码点）和即将调用的工具名称（最多 6 个），不包含主模型隐藏 reasoning、原始过程文案、工具参数或工具结果。如果为「旁白生成」指定了另一家提供方，这段用户请求会发送到该辅助模型提供方。关闭旁白后不发起任何辅助模型调用。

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
    narration: true        # 辅助旁白总开关，默认 true；false 时不调用辅助模型，主模型流原样通过
    # 可选：mode: auxiliary   # 默认值，辅助模型写旁白
    # 可选：mode: advisory    # 仅普通可选建议，无流中间件
    # 可选：mode: strict      # 仅显式选择时启用旧实验性强制信封
```

### 使用哪个辅助模型

插件通过 DSH 的 `auxiliary-model` 服务注册一个内置任务槽位：id 为 `voiceover`，设置命名空间为 `auxiliary-model-voiceover`，界面标签是「旁白生成」。它默认跟随 DSH 界面里为辅助模型配置的提供方与模型（`defaultModel: 'auxiliary'`），推理强度默认使用最低档。如果希望旁白单独使用另一个模型，可在该槽位对应的辅助模型设置行里指定；也可直接在 profile 的 `auxiliary-model` 配置中指定整体默认模型，例如：

```yaml
- id: auxiliary-model
  name: "@deepseek-ai/dsh-auxiliary-model"
  config:
    model:
      provider: deepseek-official
      model: deepseek-flash
```

辅助调用复用 DSH 的凭据、提供方适配器与 `ctx.llm.prepareCall()` / stream 链路，不需要额外填写 API 地址或密钥。每次旁白调用默认最多输出 128 个 token，最多等待 8000 毫秒；超时或取消会中止该辅助请求。若运行环境没有辅助模型服务、槽位绑定失败或路由拒绝请求，插件只记录一次告警，步骤继续执行且不生成旁白。

### `/narrator` 命令

- `/narrator status`：显示模式、旁白生成状态、辅助模型路由说明与开关来源。
- `/narrator narration off`：关闭辅助旁白；不调用辅助模型，主模型流原样通过。`on` 恢复。
- `/narrator off` / `on`：兼容旧设置，同时切换旁白/门禁/插话字段；在 auxiliary 模式下只有旁白开关影响本插件，门禁与插话字段仅 strict 模式生效。
- `/narrator reset`：清除 `/narrator` 持久化覆盖，恢复 profile 配置。

## 处理细节

1. 对启用的主模型请求，插件完整缓冲本次模型流，再检查其中是否有工具调用。这里的主请求指 DSH agent loop 的普通生成，而不是标题、时间线摘要、压缩或旁白等带 `purpose` 的辅助调用；旁白调用本身标记为 `purpose: 'voiceover-narration'`，不会被递归处理。
2. 没有工具调用：原样逐块交回整个流，包括最终答复、推理块、用量、结束时元数据和重放状态，不调用辅助模型。
3. 有工具调用：丢弃主模型这一步的全部可见文本块；把最近用户请求和工具名交给辅助模型写一条旁白。旁白会清洗为零宽字符、去围栏/标题/标签/引号后的一行纯文本，中文最多 120 字符、其他语言最多 24 词；若含内部推理式标记则视为不可用并省略。
4. 重写该步流时，原生 reasoning、工具调用、用量、结束原因全部保留；辅助旁白作为一个新的标准 `text` 块放在第一个工具调用之前。没有可用旁白时不插入文本块，只保留推理与工具调用等非文本内容。
5. 对 DeepSeek 的 `deepseek-messages` 重放元数据，删除原文本项、在工具调用前补入新的文本项，并保留 reasoning 签名，使后续请求的历史块类型与原位置对齐。其他提供方的未知重放元数据在布局变化时直接省略，避免留下错位状态；这只影响提供方私有续传优化，不影响工具执行或最终答复。

## 其他模式

### `mode: advisory`

不注册流中间件或任何拦截钩子，只提供普通可选文案建议与 `/narrator`。模型自愿用普通正文写进度；是否写、怎么写都不检查。适合不希望产生任何辅助模型费用、也不希望任何流被重排的配置。

### `mode: strict`

显式选择时才加载 0.4.4–0.4.7 的实验性强制层：旧工具前门禁、旁白续行、可见输出信封和固定安全降级。它可能因模型漏写信封而重写回复、延迟提交，或在耗尽重试后用固定说明结束本轮，因此不是默认值。启用前请阅读历史契约与边界；它不提供「内部思考绝不泄漏」的保证。

## 行为边界

- 这是一层**呈现与路由中间件**，不是内容安全过滤器。辅助模型可能给出过于笼统、不准确或与下一条工具路径不完全相符的进度句；旁白只说明正在尝试什么，不代表工具结果或任务完成。最终事实仍以主模型答复和实际工具结果为准。
- auxiliary 模式只处理带工具调用的步骤。若主模型不调用工具就结束并直接把草稿或进度写在最终答复里，插件原样放行，不猜测、不纠正；主模型仍须遵守提示词与隐私要求，把内部推演留在原生 reasoning。
- 为了判断“有没有工具调用”并重写可见文本，整步流会被缓冲，用户在该步结束前看不到逐 token 输出；这不会延长或阻断任务逻辑，但会影响长答复的流式观感。
- 主模型在工具步骤写出的可见文本会被有意丢弃，即使辅助模型恰好失败也不会重新展示这些原文。这是区分「主模型任务内容」与「辅助模型旁白」的边界；若需要保留主模型过程文字，请使用 advisory 或关闭旁白。
- 辅助模型可能与你为「旁白生成」配置的其他提供方共享用户请求，请按自己的数据边界选择该槽位的模型。关闭 `narration` 可完全避免这类调用。
- 客户端依赖 DSH 稳定的 `data-chat-flow-kind`、`data-turn-process-member` 等 DOM 属性；后端升级后可检查页面呈现，但不应修改 DSH 安装目录。

## 验证

- `npm test`：零依赖 `node:test` 套件，共 **110 项**。覆盖辅助旁白清洗、输入最小化与隐私、DeepSeek 重放元数据重映射、空/失败/超时/取消降级、默认只注册一个 `llm/stream` 钩子、显式 advisory 与 strict 的独立路径、`/narrator` 状态与持久化，以及此前全部严格/呈现回归。
- 使用 DSH `0.4.0-rc.1` 官方 headless CLI + 本地 SSE mock，在隔离 profile 中把主模型设为 `deepseek-flash`、辅助模型设为 `deepseek-v4-pro`，六条真实链路全部通过：
  1. **tool-success**：主回复带隐藏推理、可见过程文本与真实 `get_goal` 工具调用；辅助模型收到最小化请求并生成旁白，提交块顺序为 reasoning → 辅助旁白 → tool-call，隐藏推理只在推理通道，主模型原文不进入界面或持久化文本；工具执行后主模型最终答复原样提交，DeepSeek 重放元数据与新块顺序对齐。
  2. **final-only**：主模型只回最终答复时一次请求完成，不调用辅助模型，内容原样。
  3. **aux-failure**：辅助模型返回错误时工具仍执行、下一步最终答复照常提交、退出码 0；该步没有可见旁白，主模型过程原文仍被隐藏。
  4. **aux-timeout**：辅助端点挂起时在 8 秒边界内取消旁白调用，随后工具与最终答复正常完成，退出码 0。
  5. **advisory-passthrough**：显式 advisory 下主模型过程文字原样保留，不调用辅助模型。
  6. **strict-safety-check**：显式 strict 仍可接收合法信封并只提交清理后的正文，证明旧模式保留为 opt-in。

## 历史与许可

项目源自 `Chasterccj/dsh-narrator 0.1.0`。上游 MIT 许可与版权原文见 [LICENSE-UPSTREAM-MIT](LICENSE-UPSTREAM-MIT)；衍生版维护者原创部分自 0.4.2 起采用 [MITNC-1.0](LICENSE)。来源、署名与分层许可见 [NOTICE.md](NOTICE.md)。修改记录见 [CHANGELOG.md](CHANGELOG.md)。
