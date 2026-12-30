/**
 * Per-agent runtime state shared by the gate and interruption hooks.
 */

/**
 * Create the WeakMap-backed store. Agents are the keys, so entries disappear
 * with the agent and never leak across sessions.
 * @returns {{ get: (agent: object) => object }} accessor.
 */
export function createAgentState() {
  const states = new WeakMap()
  return {
    get(agent) {
      let state = states.get(agent)
      if (state === undefined) {
        // `turn` starts before `askedTurn` so an irreversible call arriving
        // before the first pre-step is still treated as not-yet-asked.
        // `redelivering` guards the plugin's own wake-up re-delivery from
        // being mistaken for another user interjection.
        state = {
          turn: -2,
          askedTurn: -1,
          preempted: false,
          redelivering: false,
          activity: '',
          // Narration gate. `eventCursor` is the next unread session seq;
          // `lastAssistant` caches the newest committed assistant/message.
          eventCursor: undefined,
          lastAssistant: undefined,
          denialStreak: 0,
          deniedStep: '',
          allowedStep: '',
          degradedWarned: false,
          // Narration-only reply recovery is bounded per turn. The last
          // assistant step is tracked so one message is never counted twice.
          continuationCount: 0,
          continuationLastStep: '',
          continuationWarned: false,
          // Pre-commit draft validation. `outputAttempt` is rebuilt from the
          // transient stream of the active request; counters reset per turn.
          outputAttempt: undefined,
          outputRetryCount: 0,
          outputRetryWarned: false,
          outputFallbackUsed: false,
        }
        states.set(agent, state)
      }
      return state
    },
  }
}
