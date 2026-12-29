# Policy tuning

Optional reference. Try one idea in the starter or a fresh `--policy` module, then compare against the recoverable saved champion by repeating the same command and session ID.

Use public evidence to choose the behavior:

- Acquisition: visible-target counts and search actions.
- Aiming: relative offsets before and after look actions; whether fire occurred while aligned.
- Reloading: magazine/reserve state and reload actions near death.
- Movement: movement actions, `movementBlocked`, and recovery actions.
- Assault tempo: `pacing.firstTargetS`, `pacing.firstKillS`, `pacing.thirdKillS` and target-visible decisions.
- Radio calls: compare `callerTicks` with interruptions and completions. Prioritizing callers can expose your flank.
- Damage: look for fresh directional cues during target-free decisions. The starter turns toward a cue once and still requires a visible target before firing.

These signals support hypotheses, not proven causes. Change the controller as much as the experiment requires and evaluate it over equal completed batches, two episodes per policy for the copied command or five for the pnpm runner. Use the same configured URL and execution settings. The opener counts once toward the first comparison in the same session. A completed experiment cannot provide the control scores for the next one.

Mean final score decides promotion. Best-ever individual score, kills, hits, shots, accuracy, and survival are reported separately. Larger raw totals from a larger batch cannot justify promotion. Ties, incomplete batches, and invalid runs reject the candidate.

Do not expand the blind sweeper's parameter catalog, add a second optimizer, or increase the attempt budget as the only response to failed target acquisition.
