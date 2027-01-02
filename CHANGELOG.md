# Changelog

## 1.0.0 — first stable release

- **Final-body confirmation protocol.** Tool-less final text is committed only
  after the model explicitly calls `confirm_final_body`, either together with
  the visible final text in the same reply or alone in the next reply to
  confirm the immediately previous complete candidate held for missing
  confirmation. The confirmation call is removed by the stream projection and
  is never executed or shown as narration.
- **Mandatory tool-step narration.** Real root-agent tool calls must be
  preceded by a short visible narration in the same reply. Missing narration is
  denied before tool execution with `NARRATOR-NO-NARRATION` and a bounded
  retry; the gate fails open after its denial budget to avoid deadlock.
- **No unconfirmed text submitted.** Unconfirmed text and leaked working notes
  stay as hidden attempts and never become the final answer. The guard keeps a
  bounded `maxOutputRetries` repair budget with fixed repair notices.
- **Safe fallback instead of red errors.** When the retry budget is exhausted,
  the plugin arms a fixed `SAFE_FALLBACK_NOTICE` for the same request signal.
  The next stream is synthesized without calling the provider and marked
  confirmed, so DSH completes the turn normally (`completed`) with a concise
  user-facing notice. The withheld text is not included.
- **Irreversible-action gate, interruption handling, bounded continuation
  recovery, and compact Web process-row presentation** are preserved. The
  streaming projection keeps reasoning, tool calls and usage intact and
  conservatively realigns or drops replay metadata after removing confirmation
  chunks.
- **Cross-machine documentation.** README includes generic installation and
  acceptance guidance, and `INSTALL.md` gives a step-by-step guide for another
  computer, including bundle activation, recommended configuration, the
  `AGENTS.md` behavior contract to add on the target computer, the
  `tool-registry-native.allow` requirement for `confirm_final_body`, model
  prompts for installation, verification, and rollback.
- **Verification.** 85 zero-dependency `node:test` tests pass; five isolated
  real DSH `0.4.0-rc.1` headless scenarios with a local OpenAI-compatible mock
  pass (confirmed final, repair then confirmed final, bare confirmation of a
  held candidate, exhausted safe fallback with exit 0 and `completed`, and a
  real narrated tool step).
