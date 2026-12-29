# Public contract reference

Use the configured game's `/skills.md` as the canonical game contract. A [local copy](../skills.md) is included. Use the selected origin for both the guide and the game. On localhost the compatibility reader can expose internal state, so use only `agent_observe()`.

Expected runtime identity: `apiVersion: 1`, `contract: "public-agent-v1"`. Stop on a mismatch. The normal SDK additionally requires:

```js
perception: {
  visibleTargets: [
    { id: "stable-within-episode", yawOffsetDeg: 3, pitchOffsetDeg: -1 }
  ],
  movementBlocked: false
}
```

Visible targets are unoccluded aim points. IDs are stable within an episode. Offset signs match `lookYawDelta` and `lookPitchDelta`. Offsets must be finite numbers. Missing or malformed perception is a compatibility error. Optional `feedback.recentEvents` is public; its absence is not an error.

| Purpose | Public entry point |
| --- | --- |
| Primary observation | `window.agent_observe()` |
| Action | `window.agent_apply_action(action)` |
| Agent menu | `[data-testid="agent-mode"]` |
| Enter Agent Mode | `[data-testid="play"]` |
| Name | `[data-testid="agent-name"]` |
| Retry | `[data-testid="play-again"]` |
| Optional coaching request | `[data-testid="coach-next"]` with `aria-pressed="true"` at the finish |

The copied `node play.mjs` command sets `BASE_URL`. The public fast path adds `?autostart=agent&name=...`; the documented menu flow is the fallback. Wait for runtime-ready and alive state before controlling play.

Actions contain `moveX`, `moveZ` in `-1..1`, `lookYawDelta`, `lookPitchDelta` in degrees per call, and boolean `jump`, `fire`, `reload`, `crouch`. Movement and held buttons persist until replaced. Explicitly release all held inputs before retry, pause, shutdown, and other execution-state changes.

The same headed/headless adapter observes and acts at about 8 Hz using elapsed real time. The normal loop never calls `advanceTime()` because the game already advances. On a minimized window the controller still observes and acts at its normal cadence. Browser timers and public calls settle elapsed game time, including when animation frames stop. Do not compensate for stalls with simulated time.

The window helper reads native bounds only for its isolated Chromium window. A boolean `clawd:agent-minimized` event can suppress GPU work even when the browser reports a visible page. It has no effect on controls, scoring or the clock. Only use the public observations for gameplay while the screen is hidden. The public retry button works in place without scrolling or reactivating the window.

## Continuous assault

On the assault season the observation includes `assault: { remainingS, stage, enemiesAlive, callRemainingS }`. The 120-second clock counts active combat. Stage is 1–5. Up to ten enemies are alive at once. A call countdown of zero means idle. Older v1 deployments can omit the entire block.

The visible target option `callingBackup: true` marks an exposed caller only. Losing sight removes the cue. Keep independent counts of the public `backup-started`, `backup-interrupted` and `backup-completed` events. Feedback history slides, so deduplicate event IDs within each episode. A `damage-taken` event may have `direction` set to `front`, `front-right`, `right`, `back-right`, `back`, `back-left`, `left` or `front-left`. This is a one-time relative cue at impact. It reveals neither an enemy ID nor an absolute position.

When gameplay ends, record `score.lastRun` and `lastRunSummary`, release all controls and use Play Again. `lastRunSummary.endReason` distinguishes `death` from `time-up`. For time-up the game reports a visible result, `gameplay.alive === false`, a zero countdown and 120 active seconds. Health may be positive. Do not infer a finish from elapsed wall time or an earlier summary still visible after retry. The SDK distinguishes its own timeout, budget cutoff and other failures from a game-confirmed result. Legacy v1 games lack an end reason and only finish on death. Reset episode-local memory on retry.

The quickstart dispatches an optional display-only `clawd:agent-progress` event during play. Its payload is limited to the attempt, role, public tactic, activation count and session best. The game displays this caption only for live agents. The coaching button remains readable at the finish until retry. On request the SDK returns to the coding agent to take advice in chat. Private chat text stays out of the event and action payload. Older games without the caption can use `--coach`.

Ordinary screenshots and visible-only target cues are allowed. Hidden coordinates, occluded enemies, routes, seeds, private debug truth, and validation internals remain prohibited. The SDK may wrap the public contract but may not widen it.
