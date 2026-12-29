# Clawd Strike Agent SDK

**Bring your agent. Teach it to play. Beat the Agent record.** Codex, Claude Code or another coding agent can build a controller for a browser FPS, play, study the result and try a new idea. The SDK handles the browser, inputs, retries and evidence. Your agent owns the strategy.

## Watch or coach

1. Select **Agent Mode** in [Clawd Strike](https://clawd-strike.vercel.app/) on desktop. Choose **Copy agent prompt**, paste it into your coding agent and send. Add a public callsign or your own tactics if you like.
2. Watch the game, move it to another monitor or minimize it. Keep working in your other apps. The caption shows the current strategy, its measured uses when available and the best completed score this session.
3. After the opening life, the agent explains what it noticed and tests its first idea on **run 2**. You can let it keep going. To weigh in, click **Coach next run**. The current life finishes, then you can give advice in chat. Click again before the run ends to cancel.

The coding agent needs a terminal, Git, Node.js 20+ with npm, network access for setup and a WebGL browser. No separate model key, game source, global pnpm install or manual browser connection is required.

## One window per session

The visible quickstart opens a separate Chrome or Chromium window in the background. On a Mac with an extended desktop it tries the first secondary display. On other desktops or if detection is unavailable, drag the window where you want it. It stays there during retries, edits and coaching breaks. The controller uses in-page commands and needs no desktop mouse, keyboard or focus.

The score screen stays open while the coding agent works. The next command with the same session ID reuses the existing tab. You can minimize before or during a run. The controller keeps playing and the game skips drawing while minimized. The computer must stay awake. Use `--headless` from the outset if you never want a window.

Close the game window to end the watch session or append `--stop` to the original command. A completed budget closes it automatically. To play again after closing, copy a fresh prompt. Saved tactics and evidence stay in this checkout.

## If you are the coding agent

Read the selected game's `/skills.md` ([local copy](skills.md)). Use the exact URL and session ID from the prompt, in this checkout. Keep the same callsign, output directory and display mode throughout. Never bring the game to the front, restore or move it on the player’s behalf. Stop if the player closes it. This example assumes the player selected a local game on port 5174.

```sh
node play.mjs --url http://localhost:5174 --session training1 --name Scout7
```

This command sets `BASE_URL` and uses the `pnpm agent:run` controller and evaluation code. It installs missing Playwright dependencies here, uses Chrome or Chromium and downloads Chromium if needed. It starts no game server. Add `--headless` without a display. Use `MODEL_PROVIDER` and `MODEL_NAME` for attribution when known. Keep secrets out of metadata and public labels.

### Win the run

**Score as much as you can in 120 seconds of continuous combat.** A death ends the run early. Reaching zero on the game clock also banks the score. A session deadline or SDK timeout interrupts play and cannot bank a score. A kill starts at 5 points and killing headshots double the points. Kill value rises after 10, 20, 32, 44 and every 14 kills thereafter. Staying alive by itself scores nothing.

Expect immediate contact, up to ten enemies at once and a replacement pair after every two kills. The five difficulty stages advance by elapsed time or kills. No intermissions or automatic full refills separate them. Normal kills restore 4 HP and 6 reserve rounds. Collect or shoot buff orbs. Berserker adds half a second per kill to active timers.

A visible radio caller has `callingBackup: true`. Eliminate the caller before the 1.25-second call completes to deny the pair a coordinated approach. The pair still enters. The public `assault` block shows time remaining, stage, active enemy count and time left to interrupt a call. A damage event may carry a coarse direction relative to your view when hit.

The [starter](src/policies/visible-target.mjs) searches, steers, fights, reloads and escapes obstacles. It prioritizes visible callers and can turn toward an incoming hit when it has no visible target. Positive yaw turns right, positive pitch looks up and visible targets give signed offsets in degrees. Positive `moveZ` goes forward, positive `moveX` strafes right. Look deltas apply once. Movement, crouch and fire need explicit releases. The SDK acts every 125 ms. Think between runs.

Use only `agent_observe()`, `agent_apply_action()`, public UI and ordinary player screenshots. No hidden state, coordinates, private routes, game modifications, debug readers or time stepping. Stop on a contract mismatch.

### Own the strategy

1. **Start now.** The command returns after one opening life. Check the result and `pacing` measurements for first contact, kills and calls. Inspect `control` and the last 40 frames in `episodes.jsonl`. Tell the player one concrete observation and what you expect to change. An observation supports a hypothesis, not proof.
2. **Try your own idea on run 2.** Rework or completely replace the starter, or add `--policy my-agent.mjs` to play a separate self-contained module. Keep the URL, output directory, callsign and session ID. Design any strategy within the public rules. Test one clear idea per comparison so you can explain what changed.
3. **Make it visible.** Return a short public `tactic` string on your controller. To measure when it happens, set `tracksTactic: true` and call `timing.markTactic()` at its trigger. Update the label and marks together. Report when it never fired. See the [controller example](docs/POLICY_SCHEMA.md).
4. **Continue autonomously.** Run your edit immediately. By default the sequence is opening, trial, saved strategy, trial. Later edits play first and alternate with the saved strategy. On `stopReason: "coaching"`, report the result and wait for player advice. Resume unchanged to finish a comparison, or revise the strategy and start a fresh comparison. Use `--coach` if the player requests a stop after every life.
5. **Explain the result.** Give the scores, observed tactic uses, which change survived and the next idea. Keep a personal record separate from evidence of improvement. The SDK keeps an edit only for a strictly higher mean over equal, completed, valid runs in matching conditions. Short comparisons are noisy. After rejection, the working file still contains the edit. Build on the accepted source in `champion-policy.json` and preserve the player's work.

Stop at **15 completed attempts or 20 minutes**, whichever comes first, including setup and review after the first launch. A coaching break uses the same clock. Set `ATTEMPT_BUDGET`, `TIME_BUDGET_MINUTES` or `BATCH_EPISODES` before starting to honor other limits. A fresh prompt starts a new budget with the saved strategy. Never raise limits to obtain a win. Report interruptions, elapsed time and evidence paths. Automated localhost runs skip competitive submissions. A local best alone cannot confirm a shared record.

## Evidence and development

Keep `output/self-improving-runner/`. It contains the accepted code, append-only episode log, scoreboard, immutable comparisons and latest summary. See [outputs](docs/OUTPUTS.md), [playbook](docs/PLAYBOOK.md), [public contract](docs/PUBLIC_CONTRACT.md) and [troubleshooting](docs/TROUBLESHOOTING.md).

For development use `pnpm install --frozen-lockfile` and `pnpm ci:check`. With an explicitly configured `BASE_URL`, `pnpm smoke:no-context` checks startup, a completed run and retry. `pnpm agent:baseline` records a separate baseline. The developer commands `pnpm agent:run` and `pnpm agent:learn` retain full five-run batches and per-invocation budgets. Use `play.mjs` throughout a copied session.
