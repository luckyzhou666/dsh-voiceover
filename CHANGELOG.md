# Changelog

## 0.8.0 — stronger narration guidance and per-step reminders

- **Stronger default strict prompt.** The default non-blocking strict instructions
  now explicitly require a fresh, concrete `narration` envelope before every
  tool-calling step, including read-only lookups and continuations after tool
  results, rather than only describing the envelope shape. The example uses a
  brief ordinary progress sentence without adding a new tag or protocol.
- **Ordinary context reminder before each main-model step.** When strict display
  and narration are enabled, the plugin now listens to `agent/pre-step`. After
  downstream assembly it appends one frozen user-role
  `narrator/notice/narration reminder` context message asking for the same
  per-step envelope. It never outputs the narration itself, never calls a tool or
  model, never edits tools/results or task state, and never duplicates an already
  present reminder. Narration off, child agents, aborted signals and non-`enter`
  downstream decisions pass through unchanged.
- **Fail-open reminder hook.** Downstream errors and `reject` decisions are not
  swallowed or rewritten. A reminder-construction or logging failure is contained
  with one diagnostic and the original downstream decision is returned, so the
  reminder cannot turn presentation guidance into a run error.
- **Bounds unchanged.** Tool calls still never retry or block because of prose;
  missing or malformed narration is silently omitted with no placeholder; final
  replies get bounded repair and then fail open to the original reply. Explicit
  `advisory` and `auxiliary` modes are unchanged. Version metadata, prompt/status
  wording, README, architecture notes and workspace guidance are synchronized at
  0.8.0.
- **Verification.** Zero-dependency suite: 125 passing tests, including seven new
  step-reminder tests for append-only handling, fresh per-step messages,
  deduplication, pass-through conditions, error containment and logger failure.
  The real DSH headless integration run verifies that the reminder reaches each
  main model step: steps supplying valid narration display it, while a missing
  narration is silently omitted without retrying or blocking the tool. Final
  fail-open behavior remains unchanged; the reminder is advisory and does not
  guarantee model compliance.

## 0.7.1 — omit missing narration without a placeholder

- **No synthesized progress placeholder.** In default non-blocking `strict`
  mode, a tool-calling step with missing, malformed, formatted, overlong or
  otherwise invalid narration now simply has no visible narration text. The
  original main-model text is still withheld from display; tool calls, native
  reasoning, usage, finish metadata and final-reply fail-open behavior stay
  unchanged. Valid narration envelopes still display their inner sentence.
- **No text block or replay metadata is fabricated for omitted narration.**
  The projection removes the main model's visible text blocks and inserts a
  synthetic narration block only when one is valid. DeepSeek replay metadata is
  aligned to the remaining blocks, and an explicit tool-call-only reply keeps
  its tool-call metadata without an added text entry.
- **Generated guidance and documentation updated.** Prompt, `/narrator status`,
  README, architecture notes and workspace guidance say that missing narration
  is omitted silently with no placeholder; the display-only and fail-open final
  guarantees remain. Version metadata is synchronized at 0.7.1.
- **Verification.** The zero-dependency suite has 117 passing tests, including
  no-text and no-placeholder assertions for invalid or missing narration,
  metadata alignment for tool-call-only replies, and preserved tool/final
  behavior. See README and docs/architecture.md for contracts and boundaries.

## 0.7.0 — non-blocking strict display layer with fail-open final replies

- **Default strict becomes a display-only layer.** `mode` now defaults to
  `strict` and registers only `agent/assistant-stream`, `agent/request-finish`
  and `llm/stream`. Successful display-envelope text is shown as clean inner
  prose; formatting never decides whether tools execute or whether a turn may
  continue. Explicit `advisory` remains suggestion-only and explicit
  `auxiliary` keeps the previous opt-in auxiliary-model path.
- **Tools are never gated or retried by prose.** A tool-calling step displays
  its valid narration body, or hides the main-model text and shows the fixed
  neutral note `正在调用工具，继续处理中。` when narration is missing or
  malformed. Reasoning, tool calls and results, usage and finish chunks stay
  intact. There is no whole-response retry on a tool step, so formatting can
  neither repeat nor block tool execution. The legacy tool gate, turn-stopping
  steer and fixed fallback hooks are no longer wired by default.
- **Bounded repair, then unchanged fail-open.** Only an invalid no-tool final
  candidate is withheld for the current attempt and its raw chunks are kept in
  memory. Within `maxOutputRetries` (default 2) the guard asks the model to
  rewrite inside one final envelope. At exhaustion — including budget 0 — it
  warns, replays the original reply once on the same request signal without
  calling the provider again, and lets DSH finish normally with the real text.
  No error is thrown, no turn is cancelled, and no fixed fallback message
  replaces the model's reply. The raw replay may still contain format tags or
  draft-like prose; this is the deliberate limit of fail-open.
- **Internal errors stay transparent.** Projection, guard or release failures
  log diagnostics and pass through the upstream or sanitized stream. They are
  never converted into request, turn or task failures. Native hidden reasoning
  is neither validated nor modified, and projection keeps no extra logs or
  files containing raw text; a withheld final's chunks live only transiently
  in process memory.
- **Workspace guidance matches the display contract.** `AGENTS.md`, README and
  architecture describe the envelope as presentation only, keep private
  drafting in hidden reasoning, and do not ask the model to wait for or imitate
  any auxiliary narration. `/narrator status`, configuration defaults and
  client version annotations are synchronized at 0.7.0.
- **Verification.** Zero-dependency suite: 117 passing tests. Six isolated
  real DSH 0.4.0-rc.1 headless scenarios with a local SSE mock all completed
  successfully: valid final passthrough; valid narration with a real tool;
  invalid narration with the tool still executing; invalid final repaired in
  budget; exhausted budget replaying the third real reply unchanged with exit
  0 and hidden earlier drafts; zero-budget immediate fail-open replay with no
  retry. See README and docs/architecture.md for contracts and boundaries.

## 0.6.0 — auxiliary-model narration for process steps

- **Let an auxiliary model write the progress narration**: `mode` now defaults
  to `auxiliary`. The plugin registers a built-in `voiceover` task slot
  (`auxiliary-model-voiceover`, labelled “旁白生成” / “Voiceover narration”,
  defaulting to the auxiliary model and lowest effort) and buffers ordinary
  main-model streams. For a tool-calling step, the main model's visible text
  is replaced by a short plain-text narration generated by that auxiliary
  route; reasoning, tool calls, usage and finish metadata are preserved and
  the narration is inserted before the first tool call. Final answers with no
  tool calls pass through unchanged without calling the auxiliary model.
- **Task progress is never blocked by narration**: missing auxiliary-model
  service, unroutable provider, HTTP/stream failure, empty narration, the
  8000 ms timeout or a 128-token limit only omit that step's narration. Tools
  and the final answer continue normally; there are no retries, withheld
  replies, fixed fallback replacements or thrown plugin errors.
- **Small, explicit input surface**: only the latest real user request's
  visible text (up to 1600 code points) and the names of up to six tools
  scheduled for the step are sent to the auxiliary call. Main-model hidden
  reasoning, discarded process text, tool arguments and tool results are not
  included. The configured narration provider may differ from the main
  model's provider; disabling narration prevents these calls.
- **Standard blocks and replay alignment**: narration is emitted as ordinary
  `text` stream chunks, so DSH's existing compact process-group styling still
  applies with no required model tags or envelopes. DeepSeek v1 replay
  metadata is remapped to keep block types aligned (including reasoning
  signatures); unknown provider metadata is omitted when the layout changes.
- **Opt-in compatibility preserved**: `advisory` still contributes only
  optional prose guidance and no hooks. Legacy forced-envelope, retry,
  withholding and safe-fallback machinery is loaded only with explicit
  `mode: strict`. `/narrator status` reports auxiliary routing and degrades
  clearly; the workspace AGENTS guidance no longer requires protocol tags.
- **Verification**: zero-dependency suite expanded to 110 passing tests. Six
  isolated real DSH 0.4.0-rc.1 headless scenarios passed with separate local
  main/auxiliary SSE routes: narration-plus-tool success with replay
  metadata, final-only no auxiliary call, auxiliary HTTP failure, 8-second
  timeout, advisory passthrough, and explicit strict safety check. See
  README and docs/architecture.md for the full path and boundaries.

## 0.5.0 — advisory by default; strict interception is explicit opt-in

- **Default to reminders and suggestions, not enforcement**: `mode` now
  defaults to `advisory`. The host contributes only optional ordinary-prose
  narration advice and `/narrator`; it registers no stream, tool, retry,
  turn-stopping or completion hooks. Normal answers pass through unchanged;
  there is no withholding, rewriting, fixed fallback replacement, automatic
  retry or format-triggered run failure.
- **No protocol tags in the default prompt**: advisory guidance asks for a
  brief plain-text sentence only when useful, explicitly allows skipping it,
  and tells the model to keep private reasoning hidden. It never mentions or
  requires `<dsh-voiceover>` envelopes.
- **Opt-in compatibility only**: the previous strict gate, continuation and
  output-protocol machinery is registered only when configuration explicitly
  says `mode: strict`. Legacy truthy toggles and persisted `/narrator`
  overrides cannot enable it. `/narrator status` reports advisory and marks
  strict-only settings. The 0.4.7 safe fallback stays available only to
  explicit strict users; it is no longer the default experience.
- **Docs and workspace guidance simplify**: README, architecture and
  AGENTS.md recommend ordinary prose without protocol labels. Tests cover
  default non-interception, advisory/strict prompt separation, status and
  explicit strict wiring (94 total).

## 0.4.7 — bounded safe fallback instead of a turn-fatal error

- **Keep invalid drafts hidden without crashing the turn**: after the default
  two repair attempts, and when automatic repair is disabled with
  `maxOutputRetries: 0`, a strict protocol violation or detected leaked draft
  is still never committed. Instead of throwing the rejection error that
  aborted the whole run in 0.4.6, the pre-commit guard now arms a one-shot
  fallback for the matching request signal and returns one native retry
  without another model call or corrective notice. The model-stream
  middleware recognises the armed signal and emits only a fixed, visible
  safe-fallback text block with a normal `stop` reason. DSH then commits that
  plain notice and completes the turn normally.
- **Explicit, honest user-facing degradation**: the notice is
  `本轮没有生成可安全展示的最终答复。原始草稿已隐藏，以免内部推演混入正文；请重试或继续本任务。`
  followed by `This turn did not produce a verified final answer. The raw
  draft was withheld; please retry or continue the task.` It explains that
  the draft was hidden and asks the user to retry or continue; it does not
  claim that the task succeeded and never includes rejected model text. The
  fallback is bounded to once per turn, while ordinary in-budget repairs and
  successful final answers are unchanged.
- **Defensive failure boundaries**: arming stores only the signal in a
  `WeakSet`, not the draft. If the fallback cannot be armed or was already
  used, the guard warns and hands back the already-sanitized downstream
  result without throwing or restoring withheld text. Guard validation
  errors are likewise reported and fail open only to sanitized output. Soft
  issues such as an empty reply or unfinished narration keep their existing
  bounded continuation path instead of ending in the strict fallback.
- **Regression coverage and real-loop evidence**: the zero-dependency suite
  grew from 84 to 88 tests, adding fallback arming/idempotence and missing
  interface cases, one-shot replacement of the next main stream without
  calling the upstream provider, auxiliary calls not consuming the fallback,
  and reset of per-turn fallback state. Against real DSH `0.4.0-rc.1` in
  isolated headless homes, six end-to-end scenarios passed: a clean final
  completes on one main request; an unwrapped or tagged draft is withheld and
  repaired into a clean final; exhausting three invalid replies exits `0`
  with only the fixed fallback committed, empty hidden attempts, two repair
  notices, an unused fourth queued upstream reply, and no draft sentinels in
  stdout, stderr or the decompressed session; a zero-budget violation exits
  `0` with one main request and no notice; and a valid narration envelope
  with a real `get_goal` call still produces clean narration, tool result and
  final answer. Neither the old rejection error nor a fatal run failure
  occurs in the exhaustion paths.
- **Workspace guidance**: the local workspace `AGENTS.md` now states the
  visible-output envelope rules explicitly for sessions where the
  `dsh-voiceover policy` is loaded, including narration/final shapes and
  what to do after repair or continuation notices. These instructions are
  active only while the plugin is enabled and do not change plugin behavior
  or bypass the host-side validation.

## 0.4.6 — structural visible-output envelope

- **Enforce an explicit protocol at the model-stream boundary**: the lexical
  detector added in 0.4.4 and widened in 0.4.5 still had to guess whether free
  prose was finished, narration, or private planning. A real recurrence also
  showed the long-running desktop host had never loaded those releases. This
  version stops relying on a keyword verdict as the only boundary: main
  agent-loop responses are buffered, validated as one explicit visible-output
  envelope, and only the extracted body is handed to DSH.
- **Withhold invalid text before it can reach the live message or history**:
  the new `llm/stream` middleware wraps main-agent requests only; title and
  other auxiliary calls pass through unchanged. It reconstructs visible text
  from provider chunks and keeps native reasoning, tool calls, usage and
  finish chunks intact. Unwrapped, malformed, nested, empty, wrongly typed or
  suspicious bodies lose all visible text. A hidden tool call is never
  accepted as an excuse for polluted visible text. Raw invalid text is not
  appended to the session; DSH receives at most its sanitized non-text chunks.
- **Separate action narration from the final answer**: a narration envelope
  is accepted only with a tool call and must be one plain line of at most 300
  characters without block formatting. A final envelope is accepted only
  without tool calls and may contain Markdown or code. The validated wrapper
  is removed, so users see only the clean narration body or final answer.
  Private reasoning, self-corrections and drafting instructions are forbidden
  inside either envelope and belong only in the hidden reasoning channel.
- **Fail closed with a bounded correction loop**: the pre-commit guard now
  consumes a reason-only protocol-violation record for the matching request
  signal and asks DSH for a native retry with a fixed corrective notice. The
  previous draft is never quoted. `maxOutputRetries` still defaults to `2`
  per turn. Exhaustion—and any violation with automatic repair disabled
  (`maxOutputRetries: 0`)—rejects the attempt instead of falling through to a
  visible narration-only ending. The legacy lexical leak score remains as a
  second check inside an envelope; the earlier continuation and in-band tool
  checks remain as additional layers rather than the primary boundary.
- **Real-loop verification**: the zero-dependency suite grew from 65 to 84
  tests. Against real DSH `0.4.0-rc.1` in an isolated headless home with a
  local simulated model, six end-to-end scenarios passed: a clean final
  completes in one request; unwrapped narration, narration wrongly typed as a
  final answer, and a body containing private thinking markers are withheld,
  repaired and completed on the second main request; three invalid replies
  with the default budget exhaust retries, end in an error and commit zero
  visible assistant messages; and a valid narration envelope with a real
  `get_goal` tool call passes through as clean narration, executes the tool,
  and completes with a clean final. No raw draft, sentinel or envelope tag
  appeared in projected output; invalid drafts were also absent from the
  decompressed durable session log.

## 0.4.5 — wider Chinese narration-only detection

- **Recover missed Chinese progress-only replies**: a real session showed
  both the pre-commit output guard and turn-stopping recovery passing a
  tool-less Chinese progress update. The 0.4.4 classifier only had modal-led
  verbs and missed a direct plan such as “我写个小脚本…：先看…”. Broaden the
  conservative Chinese rules to single-character action verbs, verb-first
  intent forms with a measure word, actions after a colon or closing time
  word, and “先/继续 + 把/将 + short object + action” constructions.
- **Keep normal endings separate**: completed forms (“写了个…”“运行了…”
  “修好了…”), ordinary questions, greetings such as “你想让我做点什么？”,
  offers that refer to a later hand-off, and normal final summaries remain
  outside the heuristic. The English rules and the leaked-draft guard are
  unchanged.
- **Regression evidence**: added the recurrence text and related historical
  samples to the existing classifier tests; the full suite still has 65
  passing tests. Replaying 136 readable sessions (494 completed, non-empty,
  tool-free final replies) matched 9 unfinished narration-only replies versus
  4 before; the five additional matches were all progress notes announcing
  work with no tool call. An isolated real DSH 0.4.0-rc.1 headless loop with
  a local mock model confirmed that the recurrence reply is retired as a
  hidden attempt, receives an `Automatic output repair` notice, and completes
  with a clean rewrite on the second main request. A normal final passes
  once without a notice. When the retry budget is exhausted, a non-leaking
  narration-only reply still falls through to bounded `turn-stopping`
  continuation and reaches a clean final.

## 0.4.4 — pre-commit visible output guard

- **Reject leaked working notes before commit**: a new output guard observes
  the public `agent/assistant-stream` frames and reconstructs the active
  attempt's visible text. At `agent/request-finish`, before DSH can commit an
  `assistant/message`, it rejects drafts containing protocol/tag fragments or
  multiple independent signs of private planning, self-corrections, drafting
  instructions or raw internal monologue. Hidden `reasoning` content is never
  collected. The attempt is retried through DSH's native retry action, so the
  transient draft is retired as an `assistant/attempt` instead of becoming a
  saved visible reply.
- **Bounded automatic repair**: empty replies and obvious progress-only
  narration without tool calls use the same pre-commit path with a targeted
  notice asking the model to rewrite from scratch or pair the narration with
  its intended tool call. `maxOutputRetries` defaults to `2` per turn
  (`0..10`; `0` disables runtime validation). The corrective notice is
  appended only in `beforeResend`, and never quotes the discarded draft.
- **Fail closed for leaks, fail open for repair mechanics**: exhausting the
  budget on leaked notes rejects the attempt with an error so the draft is
  not committed. Exhausting it on a non-leaking narration-only/empty reply
  passes control to the existing `agent/turn-stopping` recovery guard.
- **Conservative classifier and verification**: strong protocol/thought tags
  are rejected directly; tag-free drafts need several independent signals,
  and fenced or inline code is excluded. Replaying the readable historical
  sessions (102 files) matched only the real incident among completed,
  non-empty, tool-free final replies. The suite grew from 47 to 65 tests with
  stream reconstruction, retry/notice, budget exhaustion, fail-open, reset,
  config, status and plugin-wiring coverage; `/narrator status` reports the
  new budget.

## 0.4.3 — narration-only reply recovery

- **Recover premature narration-only endings**: DSH ends a turn when the model
  sends a reply without tool calls. A new root-only guard observes the public
  `agent/turn-stopping` boundary, recognises an obviously unfinished progress
  announcement (or an empty visible reply), and uses `agent.steer(...)` to
  continue once more in the same turn. The model is told to put the short
  narration and intended tool call(s) in the same reply, or to deliver the
  real final answer if the work is already complete.
- **Bounded and fail-open**: `maxNarrationContinuations` defaults to `2` per
  turn (`0..10`; `0` disables runtime recovery). Completed answers, questions,
  code blocks, tool-calling steps, aborted turns, queued inbox work and
  subagents are left alone. The budget resets on a new turn through the
  existing pre-step bookkeeping; exhaustion warns once and lets the turn end.
- **Conservative classification**: only plain short prose (up to 300
  characters) is considered; Markdown lists/tables/headings and replies that
  hand the next step to the user are skipped. A replay over 486 historical
  final visible replies matched only four, all unfinished narration endings.
- **Prompt and visibility**: the policy now states explicitly that a reply
  without tool calls ends the turn and that standalone progress promises must
  not be sent without the action. `/narrator status` reports the recovery
  budget. Tests grew from 38 to 47 with deterministic classifier, bounded
  continuation, reset, failure and plugin-wiring coverage.

## 0.4.2 — MITNC-1.0 license

- **License change for derivative work**: luckyzhou666's original additions
  to this derivative are now released under the MIT + NO CLAUDE License
  (MITNC-1.0), full text in `LICENSE`. MITNC-1.0 is source-available, not
  OSI/FSF open source, and excludes Anthropic, PBC, its affiliates and related
  automated systems from the granted rights.
- **Upstream MIT preserved**: the original `Chasterccj/dsh-narrator` 0.1.0
  code remains under the MIT License; its original license text and copyright
  notice are preserved verbatim in `LICENSE-UPSTREAM-MIT`. The npm package now
  includes both license files and sets `license` to `SEE LICENSE IN LICENSE`.
- **Published releases unaffected**: versions published before 0.4.2,
  including 0.4.1, were distributed under the MIT License and remain available
  under those terms for their recipients.

## 0.4.1 — stopped-turn folding

- **Stopped, interrupted and failed turns now fold by default**: DSH keeps
  these turns open natively (`turnProcessAlwaysOpen`) and disables their
  Turn header. The Web client now marks those locked headers, folds their
  top-level process rows, and turns the header into an accessible toggle so
  the narration and tool steps can still be expanded or collapsed on demand.
- **Safe with native rendering and hot reload**: only closed turns that DSH
  rendered as disabled and expanded are handled; live and completed turns are
  left to DSH. The user's expand choice survives React re-renders, nested
  process-group members are not hidden separately, and the controller cleans
  up through its owner token when the plugin is reloaded or removed.
- **Tests and docs**: added VM-based DOM tests for default folding, clicking
  to expand/collapse, re-render persistence, and hot-reload ownership. The
  suite now has 38 passing tests; README and packaging metadata are updated
  for `dsh-voiceover@0.4.1`.

## 0.4.0 — dsh-voiceover

- **Independent public identity**: renamed the community derivative from
  `dsh-narrator` to **`dsh-voiceover`**, with a matching repository, npm
  package, bundle manifest, module id, style ownership marker and diagnostics.
  The npm name `dsh-narrator` belongs to the original project; this derivative
  remains based on `Chasterccj/dsh-narrator` 0.1.0 under the same MIT license
  and attribution. The legacy `/narrator` command and `$DSH_HOME/narrator`
  state location stay compatible.
- **Rename-safe UI lifecycle**: the style element now uses
  `dsh-voiceover-process-style` and `data-dsh-voiceover="process-narration"`,
  so an older generation carrying the previous ownership marker is cleaned up
  rather than mistaken for the current client's style.
- **Real screenshots on the README**: added three unretouched run captures —
  running tools with compact commentary, the settled answer-only view, and an
  expanded process showing narration rows between reasoning and tools.
- **Installation and release docs**: npm by-name install, Web plugin-page
  install, legacy source-link migration, `foldedReplies: final`, local archive
  fallback and release verification. Added `prepublishOnly` so publishing runs
  the complete suite.
- **Packaging**: publish configuration is explicit (`public`), published files
  include `docs/assets` and `NOTICE.md`; implementation, tests and docs are
  aligned on `dsh-voiceover@0.4.0`. No behavior change to the narration gate or
  compact presentation.

## 0.3.0 — Codex-style process narration

- **Community derivative release**: first public distribution of this derivative
  under `luckyzhou666/dsh-narrator`, based on `Chasterccj/dsh-narrator` 0.1.0.
  The original MIT license and copyright notice are retained; contribution
  history is recorded in `NOTICE.md`. The original upstream repository is kept
  as the `upstream` Git remote, and its historical tags/releases are unchanged.
- **New Web client entry** (`lib/client.js`, exported as `./client`):
  DSH already marks intermediate assistant replies as turn-process members.
  The client mounts one owned `<style>` through `ctx.effect` and turns only
  those rows into compact, muted process commentary with an inline `旁白`
  label and brand accent rule. Final answers never carry the process-member
  marker and remain untouched. Theme text/brand tokens and the user's
  font-size scale are reused.
- **Resilient selectors and native-folding-safe layout**: DSH hashes its
  CSS-module row classes and collapses finished process members with
  `content-visibility` on the outer flow row. Every rule is therefore scoped
  by stable `data-chat-flow-kind`, `data-turn-process-member="true"`,
  `data-chat-group-part="response"` and `data-slot` attributes, and styles
  only descendants of that row. The outer row is never given display,
  margin, border or padding overrides, so collapsed narrations stay hidden.
- **Clean final answer through native folding**: the documented profile
  companion is `ui-chat.foldedReplies: final`. Running turns show compact
  commentary; when the turn settles, intermediate replies fold with the
  execution process and only the final report remains. The plugin does not
  patch or replace DSH's built-in grouping code.
- **Prompt tightened for commentary, not essays**: progress text should be
  one short concrete sentence (at most two), use plain prose, avoid repeating
  tool output, and stay out of the final no-tool-call report, which carries
  conclusions, changes, and verification instead.
- Client style ownership is HMR-safe: a refresh reuses the single style
  element, a stale disposer cannot remove the newer generation's element,
  and disposal is idempotent. Broken style mounting warns and never breaks
  host loading.
- `/narrator status`, plugin metadata, locale descriptions, README, and
  packaging now describe the compact process presentation. No upstream DSH
  file is modified and narration/gate/interruption behavior is preserved.
- Rebuilt the zero-dependency test suite: 34 tests covering client bundle
  registration/lifecycle/CSS scope (including guards against hashed class
  selectors and outer-row layout), prompt contract, config, command,
  incremental narration detection, batching, bounded fallback, fail-open,
  irreversible gate, child reporting, and turn resets.

## 0.2.0 — mandatory visible narration

- **Fixed the silent-agent failure**: the old policy explicitly exempted
  read-only actions and only changed a system prompt; nothing checked whether
  the model actually wrote visible text. Narration is now required before
  **every** root-level tool step and is enforced by `tools/pre-execute`.
- Added `lib/narration.js`: reads committed session events through
  `Session.readEvents`, keeps a per-agent cursor and latest-assistant cache,
  accepts only substantive `text` blocks (hidden `reasoning` never counts),
  and rejects a tool call only when its own assistant message has no visible
  narration. An earlier step's narration never authorizes a later silent step.
- Denials use the structured marker `NARRATOR-NO-NARRATION` and give the model
  one-step recovery instructions: write a short commentary in the user's
  language, then retry the tool in the same reply.
- Parallel calls from one silent assistant message count as one attempt and
  are denied together. Retries are bounded per turn by
  `maxNarrationDenials` (default `2`); a stubborn model fails open after the
  budget so a turn can never deadlock. Narration resets the budget, and every
  new turn starts strict again. Event-log failures also fail open with a
  warning.
- `ask_user_question` stays callable without narration; configured
  `quietTools` are respected explicitly. Subagents and nested programmatic
  calls are not blocked by the root narration gate.
- `/narrator status` now shows whether enforcement is active and the retry
  budget; plugin metadata and package engine range updated for DSH 0.3.
- Kept the uncertainty gate, mid-run interruption, persistent `/narrator`
  overrides, and prompt fallback (`maxNarrationDenials: 0` or `narration: false`).
- Added zero-dependency Node tests covering prompt, config, command, text
  detection, incremental events, cold reloads, parallel batches, retry
  exhaustion, turn resets, exemptions, and fail-open behavior.

## 0.1.0

Initial release.

- Plain-language narration for important actions, driven by a cache-safe
  system-prompt context and controllable per switch.
- Irreversible-action gate: `tools/pre-execute` denies dangerous calls until
  the model has asked the user in the same turn; child agents hand the
  decision back to the parent agent instead.
- Mid-run interruption: a user message while a turn runs cancels that turn and
  the next turn opens with a notice about what was interrupted.
- `/narrator` command with `status | on | off | narration | gate | interrupt |
  children | reset`; choices persist under `$DSH_HOME/narrator/state.json`.
- Pure ESM JavaScript, zero runtime dependencies, host-only bundle.
