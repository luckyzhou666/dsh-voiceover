# Changelog

## 1.0.0 — first stable release

- **Version promotion.** Promotes the 0.4.5-confirm.2 line to the first stable
  `1.0.0` release: based on `dsh-voiceover 0.4.5` (commit `93f6163`), with
  explicit model confirmation before tool-less text is committed as final
  body, bare follow-up confirmation of the previous complete candidate, and a
  fixed safe fallback notice (normal `completed` turn, no red error) after the
  unconfirmed-retry budget is exhausted.
- **Unchanged guarantees.** Real tool steps keep 0.4.5's mandatory visible
  narration gate, irreversible-action gate, interruption handling, bounded
  continuation recovery, and compact Web process-row presentation. Unconfirmed
  or leaked text is never committed as the final answer.
- **Verification.** 85 zero-dependency `node:test` tests pass; five isolated
  real DSH `0.4.0-rc.1` headless scenarios with a local OpenAI-compatible mock
  pass, including budget exhaustion ending with exit 0, `completed`, only the
  fixed safe notice committed, and no provider request for the fallback turn.
- **Desktop wiring.** The running desktop profile was reloaded from
  `dsh-narrator`; its `tool-registry-native.allow` includes
  `confirm_final_body`, and live requests expose the confirmation tool.

## 0.4.5-confirm.2 — bare-confirm recovery and non-error safe fallback

- **Fix the red-turn failure on exhausted unconfirmed text.** A real desktop
  session (the 3D lunar rover task) produced two unconfirmed finals, a third
  reply that called `confirm_final_body` with no visible text (which the
  projection stripped, leaving an empty reply), then another unconfirmed final.
  The guard exhausted its retries and threw, ending the turn with
  `dsh-voiceover: final reply rejected after 2 attempts; unconfirmed text was
  not committed as body text` and a red error state.
- **Bare confirmation of the previous complete candidate.** While a final
  candidate is held for missing confirmation, the guard remembers its text in
  memory keyed by the request signal. If the next reply contains only
  `confirm_final_body` (no visible text) with no real tool calls, the
  projection consumes that explicit confirmation, substitutes the remembered
  candidate body as a synthetic text block, drops replay metadata that can no
  longer align, and commits the candidate as the final answer. New substantive
  text or a real tool step discards the stale candidate.
- **Safe fallback instead of throwing when the budget is truly exhausted.**
  After `maxOutputRetries` (including zero), leaked drafts and unconfirmed
  finals remain withheld as hidden attempts, but the guard now arms a safe
  fallback and returns a native retry. The next `llm/stream` on that signal
  emits the fixed `SAFE_FALLBACK_NOTICE` without calling the provider and marks
  it as confirmed, so DSH completes the turn normally with `completed`. The
  notice never contains withheld model text, states that actions/tool results
  are unaffected, and asks the user to reply “继续”/retry or toggle the plugin.
- **Prompt, notices and status updated.** Retry notices now mention the bare
  confirmation option. The policy explains that exhaustion ends with a fixed
  notice instead of an error. `/narrator status` reports “超出预算时暂扣并用
  固定安全说明正常收尾（不报错）”. Version metadata is `0.4.5-confirm.2`.
- **Verification.** Zero-dependency `node:test` suite expanded to 85 passing
  tests (five new tests for bare previous-candidate confirmation, projection
  consumption, armed fallback notice without provider call, and plugin-level
  recovery/fallback flows). Five isolated real DSH `0.4.0-rc.1` headless
  scenarios passed: confirmed final; unconfirmed-then-confirmed; a bare
  confirmation following a held candidate; exhausted safe fallback (exit 0,
  `completed`, three provider requests, only the fixed notice committed, no
  error events, original narration absent from visible output); and a normal
  tool step with narration.

## 0.4.5-confirm.1 — explicit model confirmation before committing final body

- **Return to the 0.4.5 baseline (`93f6163`) and remove the keyword guess
  for final body submission.** Tool-step narration gating, the irreversible
  action gate, interruption handling, the compact Web client presentation and
  bounded narration-only continuation remain from 0.4.5.
- **Explicit final-body confirmation tool.** The plugin registers the internal
  `confirm_final_body` tool. A tool-less reply is committed as the final answer
  only when the model writes the complete visible final text and calls
  `confirm_final_body` in the SAME reply without any real tool call. The model,
  not a language heuristic, decides whether its text is final body or
  narration.
- **Projection removes the confirmation call.** The new `llm/stream`
  projection buffers a main-model response, recognizes a sole
  `confirm_final_body` call, removes its tool-call chunks and commits the
  visible text as one ordinary final assistant message. The confirmed reply
  presents no process row and executes no confirmation tool. A confirmation
  call paired with real tools is stripped and ignored; the real tools still
  execute normally. DeepSeek v1 `replayState` is realigned when possible and
  otherwise dropped conservatively.
- **Unconfirmed text is held before commit.** `agent/request-finish` now
  requires the confirmation state recorded for the current request signal for
  every tool-less reply. Missing or invalid confirmation produces a bounded
  native retry with a fixed `voiceover output repair` notice asking for either
  the complete final answer plus `confirm_final_body`, or narration paired with
  real tools. After the `maxOutputRetries` budget (including zero), unconfirmed
  text and leaked drafts are rejected instead of being committed as body text.
  Empty replies still fall through to the existing bounded turn-stopping
  continuation after their retry budget.
- **Prompt and status synchronized.** The system-prompt policy keeps the
  mandatory narration-before-real-tools contract and adds the explicit
  final-body confirmation rule. `/narrator status` reports confirmation and
  zero-budget rejection behavior. Version metadata is `0.4.5-confirm.1`.
- **Verification.** Zero-dependency `node:test` suite expanded to 80 passing
  tests (15 new confirmation/guard/empty-fallthrough cases). Six isolated real DSH `0.4.0-rc.1` headless scenarios with a local
  OpenAI-compatible mock passed: confirmed final commits once with one request;
  unconfirmed narration is retired and retried into a confirmed final; real
  tool steps still execute once with narration; a confirmation mixed with a
  real tool is ignored; unconfirmed narration exhausts the budget with exit 1
  and no committed assistant message; and a silent tool call is still denied
  by the 0.4.5 narration gate before succeeding with narration.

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
