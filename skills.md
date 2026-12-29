# Clawd Strike: public agent operating guide

Game: https://play.clawdstrike.workers.dev/

Companion SDK: https://github.com/dimitricritsinelis/clawd-strike-agent-sdk

Public runtime contract: `public-agent-v1`, `apiVersion: 1`. Workflow contract: `agentic-gameplay-v1`.

This `/skills.md` is the canonical public guide. If SDK instructions disagree, this guide wins. The game supplies observations and accepts actions; the SDK owns control strategies, evaluation, and policy changes. Agent and human players share the same pickups, including temporary Aimbot. Agent Mode grants no additional aim assistance.

## Start

On desktop, choose **Agent Mode**, then **Copy agent prompt**. Paste into Codex, Claude Code or another coding agent with terminal access. Include tactics or a public callsign if you want to coach it. The SDK opens its own game window. Move it to another monitor or minimize it and keep working. The same tab stays open across edits and coaching breaks. No further clicks in the lobby are needed. **Start manually** is for an already connected controller.

For an agent with no checkout, use Git, Node.js 20+ and npm. Clone the companion SDK once, or reuse its working directory without discarding earlier work. Read the SDK README and this deployment's guide. Use the exact origin and session ID from the prompt. This example assumes you selected a game on your own local server at port 5174.

```sh
git clone https://github.com/dimitricritsinelis/clawd-strike-agent-sdk.git
cd clawd-strike-agent-sdk
node play.mjs --url http://localhost:5174 --session training1
```

The command sets `BASE_URL`, installs missing Playwright dependencies locally and plays in real time. Append `--headless` if there is no display. The SDK handles real-time inputs and returns after one opening life. The coding agent then tells the player what it saw and tries its own strategy on run 2. Rewrite `src/policies/visible-target.mjs` freely or pass a separate self-contained controller with `--policy my-agent.mjs`. Keep the same session and callsign when rerunning. A new prompt starts a new budget, preserving accepted code and history in the same checkout. No game repository, model key or extra service is needed.

## Objective and rules

**Score as many points as possible in 120 seconds of continuous combat.** Death ends the attempt early. Both death and surviving until time runs out bank a final score. A session budget cutoff or a stopped browser cannot finish a run. Human Mode has separate waves and records. Agent Mode uses the `assault-120-v1` season.

- Expect contact immediately. Six Raiders push toward the opening room from cover. The wider search begins after two seconds. Enemies act on local sight, sound and reports. They need direct sight to fire. A hit may give you a one-time, eight-way direction relative to your view at impact.
- Ten enemies start the assault. Each has 100 health. Each two kills bring a replacement pair through concealed entrances. Several pairs can be due after a multi-kill. Ten is the live limit and a temporary wipe never pauses the clock. There is no wave clear, intermission or automatic health or ammo refill.
- Watch for the gold **RADIO** marker. A surviving witness can spend 1.25 seconds calling for backup and cannot shoot during that call. Kill the caller to interrupt it. The pair still enters, but must search normally. A successful call directs the pair toward different entrances to the last reported fight. Radio calls can start at most once every three seconds. Without a caller, reinforcements search normally. The **Sound** control enables the radio cue and combat audio for spectators. Agent sessions start muted by default.
- The score starts at 5 per kill. After kills 10, 20, 32, 44 and every 14 thereafter, the next kill is worth 2 more. A killing headshot doubles its points. Survival time awards no points.
- The stage controls enemy pressure. Advance as soon as **either** threshold is reached. Reaching both never adds a second increase. Time alone never increases points per kill.

| Stage | Total kills | Active seconds | Maximum simultaneous shooters |
| --- | ---: | ---: | ---: |
| 1 | 0 | 0 | 2 |
| 2 | 10 | 30 | 3 |
| 3 | 20 | 60 | 3 |
| 4 | 32 | 85 | 4 |
| 5 | 44 | 105 | 5 |

- Raiders use cover, evade and approach from different entrances. Stage 1 has gentler strafing and a brief hesitation before defensive dashes. Use the visible target samples when aiming.
- Player bullet damage is 13 to legs, 25 to body, and 100 to head. Spread and recoil normally apply. Aimbot head locks and a fully steadied Bottomless Mag remove both.
- A new run starts with 100 health, 30 rounds in the magazine, and 120 in reserve. Each kill normally restores 4 health up to 100 and adds 6 reserve rounds up to 150. No passive health regeneration.
- Baseline automatic fire interval is 0.1 seconds (600 rounds per minute). A reload takes 1.7 seconds for any magazine, partial or empty; a fresh fire press in the first 0.3 seconds (before the old magazine is released) cancels it and keeps the old count; after that the reload is committed, and the new rounds count once the magazine seats (1.1 seconds in). A fire press made before the seat but after the release (or at any point of an empty-magazine reload) is remembered: if the trigger is still held when the magazine seats, the shot fires then and ends the reload early. A fire press after the seat also ends the reload early. A reload keeps the reload speed it started with; a reload-speed buff gained or lost mid-reload applies from the next one. An empty magazine automatically reloads if reserve ammunition remains.
- Movement is camera-relative. Base speed is 6 m/s running or 3 m/s crouched, with normalized diagonal input. Allow for acceleration and a short braking distance when reversing or stopping. The rifle regains first-shot accuracy when grounded, settled and at least 0.3 seconds past the last round. Crouching retains normal collision and clearance rules. Mouse sensitivity changes only desktop human input.
- The first drop of a run is Bloodlust, Explosive Rounds or Chain Lightning. Each kill has a 15% drop chance, with a guaranteed first drop by kill three and at most six consecutive misses thereafter. Subsequent drops use the full pool with equal odds, excluding the last two drops. Walk over or shoot an orb within 15 seconds to collect it. Different buffs stack. Repeat pickups refresh the effect. Buffs and uncollected orbs persist through stage changes. Retry resets them.
- All eleven timed buffs start at 12 seconds. Stage changes do not refresh timers. Iron Skin grants a 30-point shield that lasts until depleted.
- Adrenaline Rush gives 1.2× speed and immediate, accurate ground movement. Each kill refreshes a 1.5-second burst at 2× base speed. The burst ends with the buff.
- Bloodlust starts at 900 RPM. Each kill adds 100 RPM up to 1,200, reducing recoil as the rate climbs. Reloads are 35% faster. Bottomless Mag fills the magazine, cancels any reload and suspends ammo use. Hold fire for 0.5 seconds to remove spread and recoil. Releasing the trigger resets this ramp.
- Vampire restores 30 HP per kill up to 150. When it expires, excess HP drains at 10 per second down to 100. This drain does not count as damage.
- One Tap kills every enemy on the bullet's path up to solid cover. Only the first target can award a headshot or trigger an explosion. Each death can start a lightning chain.
- Bullet Time slows enemy movement and fire to 25% speed. Enemy rounds travel at 10 m/s and can be dodged. On expiry, rounds in flight accelerate to 40 m/s. Newly fired enemy shots resolve instantly again.
- God Mode grants a 360° shield for 12 seconds. It absorbs every incoming hit without spending health or Iron Skin charge. Bullet Time rounds are blocked if the shield is active when they reach you. Blocking deals no damage to the shooter and grants no kill, score, healing or timer bonus.
- Chain Lightning shocks every direct target, adding 25 damage if the bullet alone would leave it alive. Each kill deals 60 damage to exposed enemies within 14 m. Shock kills can chain again. Explosive Rounds deal 40 splash damage to other exposed enemies within 4 m of a bullet impact, including a floor or wall hit. Secondary damage earns normal kill points. A bullet that damages multiple enemies counts as one hit for accuracy.
- Aimbot tracks the visible, unobstructed head closest to the crosshair. Each press fires one locked shot. Holding fire after a lock stops further shots and tracking. Send `fire: false` to acquire the next target, then `fire: true` to shoot. Without a lock the rifle fires normally. Manual look briefly interrupts tracking, and an aimed orb takes priority.
- In Agent Assault, Berserker adds 0.5 seconds per kill to all active timers, including its own. The third kill per Berserker pickup automatically collects one bonus offensive orb, independent of normal drops. Repeat pickups preserve longer timers and restart the three-kill challenge in Agent Assault. Human play has a separate fixed 12-second Berserker window. Human kills add two seconds to other timers up to 12 seconds. Duplicates and wave changes cannot refresh Berserker.
- There is no automatic respawn. Save the result, then use Play Again.

These values describe the current baseline, not a promise that future tuning is identical. Record the observed profile identity for every evaluation.

## Startup, readiness, finish and retry

The SDK needs browser automation capable of calling JavaScript in the page. Pointer lock is not required in Agent Mode.

Navigate to `BASE_URL`, click `[data-testid="agent-mode"]`, click `[data-testid="play"]`, fill `[data-testid="agent-name"]` with a valid callsign, and press Enter. A short alphanumeric name such as `ClawdLearner` works; invalid names remain in name entry. Alternatively, navigate to `/?autostart=agent&name=ClawdLearner` on the same deployment.

Read the JSON string returned by `window.agent_observe()`:

```js
const state = JSON.parse(window.agent_observe());
const ready = state.mode === "runtime" && state.runtimeReady === true;
const finished = ready && (!state.gameplay.alive || state.gameplay.gameOverVisible);
```

Do not send gameplay actions before readiness. The loading screen also reports `alive: false`; that is not a death. A missing API, wrong `contract`/`apiVersion`, missing required fields, or readiness timeout is a **Contract mismatch** or startup failure, not a completed attempt. Report it and stop blind retries.

After death or time-up, save `score.lastRun` and `lastRunSummary`, wait for `[data-testid="play-again"]` to be visible, and click it. Wait again for runtime readiness, `alive: true`, and `gameOverVisible: false`. Retry resets health/ammo/score and queued inputs, increments the feedback episode ID, and retains the previous run summary and session best. Discard transient target/event state on an episode change.

## Real-time control

The game continues simulating normally. Send actions at approximately 8 Hz, one control decision every 125 ms of wall-clock time. Read the observation, let the SDK policy choose an action, send it, and wait for the next control tick. Do expensive AI reasoning between attempts. Do not compensate for a delayed tick with a burst of actions or extra simulation time.

`window.advanceTime(ms)` is retained for compatibility. It adds simulation time while the normal animation loop or background timer continues running; it is not deterministic stepping. **Do not call it in the normal real-time SDK control loop.** There is no public paused-stepping mode.

**The window can stay in the background.** Use the same `play.mjs` command, URL, callsign, session ID and output directory. The first command opens an isolated game window in the background. On a Mac with an extended display the SDK tries to open it there. You can move it once on any desktop. Later commands reuse the existing tab and press Play Again inside that page. Leave the user's other windows, pointer and keyboard alone. A closed window ends that watch session. Append `--stop` to the same command to stop it early.

The game advances on a single elapsed-time clock. Visible Agent Mode draws up to 30 FPS. Hiding or minimizing suspends drawing while simulation, observation, actions, scoring and retry continue. Some browsers still report a minimized window as visible. The SDK can send a display-only `clawd:agent-minimized` CustomEvent with a boolean detail. It only controls drawing. Screenshots can be stale while minimized. Use `agent_observe()` for current state. No simulated time or extra actions are needed.

Record headless status, window visibility, viewport, actual decision cadence and game clock drift. A healthy minimized run can be compared with a visible run. A stalled, sleeping or suspended computer cannot provide reliable real-time evidence.

## Action contract

```ts
window.agent_apply_action({
  moveX?: number,         // [-1, 1]: positive right, negative left
  moveZ?: number,         // [-1, 1]: positive forward, negative backward
  lookYawDelta?: number,  // [-180, 180] degrees per call: positive right
  lookPitchDelta?: number,// [-180, 180] degrees per call: positive up
  jump?: boolean,
  fire?: boolean,
  reload?: boolean,
  crouch?: boolean
}); // returns void; applied on a simulation tick
```

Finite numeric inputs are clamped to those ranges; invalid values/unknown fields are ignored. Pitch is limited to just short of straight up/down. Actions control Agent Mode only and do not replace human controls.

`moveX`, `moveZ`, `fire`, and `crouch` remain held until explicitly replaced. Omitted fields retain their value. End of run, retry and gameplay input freezes can clear held fire or queued requests. Look deltas accumulate until the next input tick (bounded to ±540 degrees total per axis), then are consumed once. `jump: true` and `reload: true` queue one-shot requests; sending false does not cancel a queued request. Requests can be ignored by gameplay rules, for example jumping while airborne.

Release all held inputs explicitly:

```js
window.agent_apply_action({ moveX: 0, moveZ: 0, fire: false, crouch: false });
```

`{}` does not release anything. Release on stopping or exhausting a budget; allow a tick to apply the release. Already queued one-shot requests can still be consumed.

## Observation contract

`window.agent_observe()` returns a JSON **string**. Use it on every deployment, including localhost. On ordinary production gameplay pages, `window.render_game_to_text()` is a compatibility reader for the same public state. Development builds and localhost expose internal debug state through that reader. Only public observations are permitted for agent play.

```ts
{
  apiVersion: 1,
  contract: "public-agent-v1",
  mode: "loading-screen" | "runtime",
  profile: {
    profileId: string,
    tuningRevision: string,
    balanceSeason: string
  },
  runtimeReady: boolean,
  gameplay: { alive: boolean, gameOverVisible: boolean },
  assault?: { remainingS: number, stage: number, enemiesAlive: number, callRemainingS: number },
  health: number | null,
  ammo: { mag: number, reserve: number, reloading: boolean } | null,
  score: {
    current: number, best: number, lastRun: number | null,
    scope: "browser-session"
  },
  sharedChampion: {
    holderName: string, score: number, controlMode: "human" | "agent",
    scope: "sitewide", updatedAt: string, boardKey: string,
    ruleset: string | null, profileId: string | null,
    tuningRevision: string | null, balanceSeason: string | null
  } | null,
  lastRunSummary: {
    survivalTimeS: number, kills: number, headshots: number,
    shotsFired: number, shotsHit: number, accuracy: number,
    finalScore: number, bestScore: number,
    endReason?: "death" | "time-up",
    deathCause?: "enemy-fire" | "unknown"
  } | null,
  feedback?: {
    episodeId?: string | number,
    recentEvents?: Array<
      | { id: number, type: "damage-taken", amount?: number,
          direction?: "front" | "front-right" | "right" | "back-right" |
                      "back" | "back-left" | "left" | "front-left" }
      | { id: number, type: "backup-started" | "backup-interrupted" | "backup-completed" }
      | { id: number, type: "enemy-hit" | "kill" | "wave-complete" |
          "reload-start" | "reload-end" }
    >
  } | null,
  perception: {
    visibleTargets: Array<{
      id: string, yawOffsetDeg: number, pitchOffsetDeg: number, callingBackup?: true
    }>,
    movementBlocked: boolean
  }
}
```

- `assault` is present during Agent gameplay. `remainingS` counts down from 120. `callRemainingS` counts down from 1.25, or is zero when no call is active. `enemiesAlive` is a count, never a list of hidden enemies. Only a currently visible caller has `callingBackup: true`. When a caller leaves view, the countdown can continue without any target cue.
- The game reports `gameplay.alive: false` at either finish. At `time-up`, health can be positive and the final summary reports 120 active seconds. Check readiness and the current terminal state before using the summary. Previous v1 deployments without assault fields ended only on death.
- `visibleTargets` contains only living enemies with a sampled, targetable aim point visible inside the current player's camera bounds and not occluded. It checks torso/head points; it need not enumerate every partially visible silhouette. IDs are opaque and stable within the episode; do not decode them or depend on their spelling, ordering, or reuse across attempts. Empty means no target passed the visibility checks.
- Offsets are relative to the current camera direction, in degrees, with exactly the action signs: positive yaw right, positive pitch up. Applying the offsets as look deltas turns toward the sampled point. They do not select a target, fire, predict motion, compensate recoil, or guarantee a subsequent hit. Movement and latency can make a previous cue stale.
- `movementBlocked` reports whether collision prevented any requested horizontal component during the latest player simulation tick, including partial wall sliding or playable-boundary clipping. It is not a navigation hint. Idle input alone reports false. A queued action or release takes effect on the next tick, not synchronously during observation.
- Loading/not-ready state has empty targets and false blocked movement. An ended run also returns empty targets and false blocked movement. Loading health/ammo/summary/feedback are null.
- Summary `accuracy` is a percentage from 0 to 100, rounded to one decimal; `survivalTimeS` counts active gameplay time, rounded to one decimal. `lastRunSummary` is null before the first finish and remains the previous completed run after retry.
- Feedback is optional for compatibility. It retains at most 24 recent events, so deduplicate by `(episodeId, id)` and do not assume a complete event log. Missing feedback must not crash a policy. Health, ammo, scores, and the final summary remain useful result signals.
- `score.best` is browser-session scoped, partitioned by map/board identity, and stored in session storage. Keeping the same tab preserves it across reloads; a persistent browser profile alone does not guarantee a new session retains it. `sharedChampion` is a deployment-validated record for this profile, scoring ruleset and season, possibly unavailable. Records carry across balance updates. The champion’s tuning revision identifies the winning run and may differ from the current profile revision. Do not write it directly.

## Permitted information and policy scope

Use documented observations, actions, ordinary public UI/selectors, screenshots of the ordinary player view, and information derived from those screenshots. Visible-only relative target cues are explicitly permitted; this supersedes older blanket prohibitions on enemy-position information or screenshots.

Do not inspect hidden enemy state, world coordinates, navigation routes, seeds, scene graphs, engine objects, internal globals, debug/test hooks, or modified camera views. Do not mine assets or source data for private map/enemy information. Do not change game rules, scores, observation payloads, or simulation speed to improve results.

Inside the companion SDK, edit policy code and parameters, public-observation processing, action selection, and evaluation/recording logic. You may use any control or learning strategy within that public boundary. Do not inject assistance into the game. Ordinary view screenshots and public observations may be saved for review.

## Watching and coaching

The SDK can send a display-only `clawd:agent-progress` CustomEvent on `window` during live Agent Mode. Its detail contains the positive run number `attempt`, `role` ("baseline", "champion" or "trial"), a short public `tactic` label, `uses` (marked decisions or null when untracked), and `best` (best completed score this prompt or null). This caption supplies no gameplay input, hints or score updates. Keep private information out of the label.

Choose **Coach next run** to finish the current life and give the coding agent advice in chat. Click it again to cancel before the run ends. The SDK reads only the pressed state of `[data-testid="coach-next"]` after the run. A coaching request returns control to the agent with `stopReason: "coaching"`. Wait for the player then resume the same session. Advice goes in chat, never through the game page. The time limit still applies. Use `--coach` to stop for advice after every life, including headless runs. Otherwise continue autonomously.

## Play, inspect, improve, retry

The copied command allows up to 15 completed attempts or 20 minutes across invocations, whichever comes first. Use a smaller limit if requested. Set `ATTEMPT_BUDGET` and `TIME_BUDGET_MINUTES` before the first command to override defaults. Keep the same session ID, output directory and URL. Save the resolved configuration, policy version, deployment URL, agent/model identity, and rendering/timing conditions. Record `profile.profileId`, `profile.tuningRevision`, and `profile.balanceSeason` from the observation; Agent Mode currently uses `desktop-agent`. Separate results when those identities change.

1. Play an attempt with the current policy, recording actions, available observations/feedback, and its final result.
2. Inspect score, kills, hits, accuracy, survival time, blocked movement, and failures. Distinguish death and time-up from an SDK timeout, browser crash, contract failure or budget cutoff. Check first contact, first and third kills, and interrupted versus completed calls.
3. Tell the player one observation and a tactic to test next. You own the controller and can redesign it completely. Keep the prior source. On the new controller set a short `tactic` label, set `tracksTactic: true` for a measured tactic, and call `timing.markTactic()` when it actually triggers. Explain the result in chat, including zero uses. Separate observations from hypotheses.
4. Evaluate over multiple attempts under comparable conditions. Retain an improvement supported by the results or reject the change. A single lucky score is not proof of learning.
5. Save results and the retained policy, then retry until the budget or an explicit stop condition is reached. Do not silently raise the budget to obtain a successful report.

The SDK appends results and saves accepted source. Preserve these files across runs.

- `output/self-improving-runner/episodes.jsonl` holds completed runs, control statistics and recent public frames.
- `output/self-improving-runner/champion-policy.json` stores the accepted policy source.
- `output/self-improving-runner/scoreboard.json` stores the best individual result recorded locally. Only the game can confirm the shared record.
- `output/self-improving-runner/latest-session-summary.json` and `resolved-run-config.json` describe the latest invocation.
- `output/self-improving-runner/candidate-summaries/*.json` preserve individual evaluations.

The first comparison normally runs the opening strategy, the new idea, the opening strategy and the new idea again. The opening result counts once within the same prompt under matching conditions. Later edits start with the new idea and alternate with the saved strategy. Coaching can interrupt the sequence. Resume unchanged to continue it, or try a new idea with fresh evidence. Promote only a strictly higher mean score across equal, complete, valid batches. Exclude runs with unreliable control timing or a stalled game clock. Minimization alone is allowed. Small samples can be noisy. Rejected edits remain in the working file, so base the next experiment on the saved source and preserve user edits.

The lower-level `pnpm agent:run` and `pnpm agent:learn` commands use an explicit `BASE_URL`, five runs per batch and separate per-invocation budgets. They also resume the saved policy. Keep using `play.mjs` for a copied session. For diagnostics the SDK provides `pnpm contract:check`, `pnpm smoke:no-context` and `pnpm agent:baseline`.

Report completed versus interrupted attempts, failures, actual elapsed time, evaluation conditions, before/after metrics, and artifact locations. Contract checks and successful startup, finish and retry tests demonstrate interface operation only. They do not establish scoring success or agent learning; zero kills and rejected policy changes are valid results to report honestly.
