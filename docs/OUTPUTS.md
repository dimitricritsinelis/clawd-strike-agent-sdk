# Saved outputs

Normal runs preserve the output directory. Keep it between sessions; browser-session `score.best` is not the durable record.

## Durable artifacts

- `output/self-improving-runner/champion-policy.json`: accepted identity and recoverable policy source. This is the policy resumed in later sessions.
- `output/self-improving-runner/episodes.jsonl`: appended episode results with score, kills, hits, shots, accuracy, survival, public death cause when available, and policy identity. Both valid deaths and clock finishes support evaluation.
- `output/self-improving-runner/latest-session-summary.json`: current session outcome, stop reason, completed count, comparison decision, evidence, and saved locations.
- `output/self-improving-runner/candidate-summaries/*.json`: unique evaluation records, including champion/candidate source snapshots, batch scores, settings, and retained/rejected decision. Existing evidence is never overwritten.
- `output/self-improving-runner/scoreboard.json`: best-ever individual score, separate from mean-score promotion.
- `output/self-improving-runner/resolved-run-config.json` stores the latest configuration before play.
- `sessions/play-<id>.json` in the same folder records a copied prompt's origin, start, deadline and attempt cap. Completed records carrying that `playSession` ID determine the remaining attempts. The summary's `playBudget.bestScore` is specific to that prompt. The local `bestEverScore` covers matching runs in this output directory by URL, game format, profile and balance season. New assault scores stay separate from legacy wave scores. Accepted source remains available. The console shows the prompt total and `attemptsThisInvocation` separately. In the saved summary, `playBudget.completedAttempts` covers the prompt and the top-level `completedAttempts` covers this invocation. An empty batch has a null mean score.

Candidate summaries preserve the context needed to interpret historical results, including configured base URL, public profile/tuning identity when available, policy identity, and execution settings. Missing public identity remains unknown. Results from another deployment or revision do not establish current performance.

A baseline summary is initial gameplay evidence, not a promotion. A comparison requires equal-sized completed valid batches, two each for the copied command or five each for the pnpm runner. Champion and candidate means and the strict score-based decision must be reported. Incomplete evaluations and ties cannot replace the accepted policy.

## One comparison across multiple launches

The opening life has role `baseline`. The edited controller plays next as `trial`. Replays of the accepted controller have role `champion`. A quick comparison can span the opening command, an edit and a coaching break. Each completed life has a unique `attempt` within the prompt and one entry in the log. The shared `roundId` links related lives. Evaluation summaries include any applicable prior lives and a `carriedEpisodes` count. Use the episode log to count attempts.

Only a current opening life or unfinished coached comparison can carry forward. The session file holds the pending comparison ID and policy hashes, never a historical high score as evidence. Changing an in-progress tactic or rendering setup starts a fresh comparison. Unreliable control timing and mismatched game identities disqualify a promotion.

## Reading a run

The starter prints progress about every 15 seconds. Only a public game finish contributes a final score. `endReason` is `death` or `time-up`. A time-up has 120 seconds of survival and a null `deathCause`. The game can update its public record after either result. The SDK checks `agent_observe()` briefly before closing or retrying a possible record. The summary's `observedRecord` is the last public champion seen, which may be unavailable or unchanged. Automated localhost runs do not submit competitive scores.

On assault deployments, `assault` is the final public status and `pacing` summarizes the whole attempt. `firstTargetS`, `firstKillS` and `thirdKillS` use the game's active clock at first observation. These values are approximate at the 125 ms sampling rate. Null means unobserved. `callerTicks` counts observations with a visible caller. `callsStarted`, `callsInterrupted` and `callsCompleted` count distinct public feedback events. Feedback can roll off its bounded window, so zero observed events alone cannot prove there were none. A call can resolve outside the camera view. Use `control.targetTicks / control.ticks` for the fraction of decisions with a visible target.

The episode's `tactic` is a public label supplied by the controller. `control.tacticUses` counts marked decisions, including earlier ones outside the final 40 frames. Null means unmeasured. Zero means the measured trigger never occurred. `tacticUsed` in a frame indicates whether that decision was marked. Use these counts to describe behavior. They cannot establish that an edit worked.

The episode's `control` object counts all decisions, including those outside the final frames. Compare `targetTicks`, `fireTicks` and `blockedTicks` to `ticks`. A decision can count toward more than one total. `hz` measures decisions per second, `maxGapMs` the largest gap, and `stalls` counts gaps at least two ticks long. The browser reports `visibleTicks` and `hiddenTicks`. The watch session also records `minimizedTicks` independently because Chromium may report a minimized page as visible. These counts are diagnostics.

On timed assaults, `control.clock` compares `gameMs` to `wallMs` since first control. `maxDriftMs` tracks the largest absolute difference. `staleTicks` counts decisions with no clock progress. Visible and background runs need at least 80% of the configured decision rate (6.4 Hz out of 8), no gap over two seconds or two periods, whichever is longer, and no more than 20% stale intervals. Drift must stay within 10% of sampled wall time or 500 ms, whichever is larger. A bad timing sample still counts toward the play budget and remains in the log, but cannot be used to compare an edit. Old hidden runs without a measured clock stay ineligible.

## End-of-run evidence

Episode records include `observationActionTail`, the last 40 public observation/action frames, with at most 16 visible targets and 12 feedback events per frame. Inspect target offsets, alignment/fire actions, ammo/reload state, movement, caller flags, hit directions and blocked recovery near the finish. The history is bounded; it is not a full replay.

Public death cause, when present, is an observation. A suspected acquisition, aiming, reload, or movement failure is an inference. Keep those distinct when writing optional `MEMORY.md` and `SELF_LEARNING.md` notes; do not generate stock “lessons” as proof.

## Other commands

`pnpm smoke:no-context` writes a timestamped `output/no-context-smoke/` folder containing its summary, console evidence and available screenshots of startup, the finish (`death.png` or `time-up.png`) and retry. `runsCompleted` includes `deathsObserved` and `timeUpsObserved`. Set `REQUIRED_RUNS` to increase the sample. `REQUIRED_DEATHS` explicitly checks player deaths when needed. `pnpm agent:baseline` writes under `output/baseline/`. Normal gameplay/evaluation history lives under `output/self-improving-runner/` unless `OUTPUT_DIR` is explicitly configured.

Timeout, budget, interruption, startup failure, and contract mismatch must preserve earlier completed results. A partial episode cannot increase the completed-attempt count or support promotion. Do not delete output to repair a failing command; inspect the recorded reason first.
