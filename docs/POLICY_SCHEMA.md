# Build your own controller

The starting point is [visible-target.mjs](../src/policies/visible-target.mjs). Reuse what helps, replace the whole controller or write a separate module and append `--policy my-agent.mjs` to the same command. A relative path starts in the SDK root. Keep it self-contained. The runner saves its exact source, identifies it by hash and replays it from a snapshot. Relative imports and external state cannot be reproduced by that snapshot.

Export `createController()` or the starter's `createVisibleTargetController()`. Return an object with synchronous `nextAction(observation, timing)` and an optional `resetEpisode()` to drop temporary state between lives. You can use any algorithm based on the [public game contract](../skills.md). A fresh comparison can try a completely different approach to aiming, target choice, movement or learning. The SDK takes care of timing, records and retry.

The starter favors a marked visible caller and turns toward a new hit direction if it has no target. Your controller is free to prioritize other threats. Use `observation.assault?.remainingS` for the game clock. Wall time in `timing.elapsedMs` serves the control loop and cannot certify a finish. A retry can still expose the previous final summary.

## Show what changed

Set `tactic` on the returned controller to a short public name, up to 80 characters. Keep it free of private data. Count an actual activation with `timing.markTactic()`. Multiple calls during the same decision count once. For a multi-tick behavior, mark the transition if you want to count activations instead of duration. The following fragment counts the start of a retreat, even when the reload lasts several ticks.

```js
// In the factory, alongside your own targeting and movement logic.
let retreating = false;
return {
  tactic: "Back away during reloads",
  tracksTactic: true,
  resetEpisode() { retreating = false; },
  nextAction(observation, timing) {
    const action = chooseAction(observation, timing); // your controller
    const retreat = Boolean(observation.ammo?.reloading);
    if (retreat && !retreating) timing.markTactic();
    retreating = retreat;
    return retreat ? { ...action, moveZ: -1 } : action;
  }
};
```

With `tracksTactic: true`, zero means the trigger never occurred. Without opt-in or any marks, the count is unknown and the spectator sees no count. `timing.deltaMs` and `timing.elapsedMs` are real elapsed milliseconds. The optional `getTelemetry()` method can return additional JSON-safe counters for the episode record. The player sees the tactic and count. Explain the evidence and expected effect in chat, then report how the trial turned out.

## Keep the comparison meaningful

Start with a life using the saved strategy. The first edit plays immediately. With the default two lives per strategy the SDK ordinarily counts the opener and alternates through three more lives. Later experiments start with the trial. Changing controller code during a coaching break starts a fresh comparison. Keep one hypothesis clear even when rewriting several parts of a controller.

A higher mean final score over equal valid batches is the retention rule. Your best single score can come from a rejected trial. Try bold tactics without losing the accepted source or historical evidence.
