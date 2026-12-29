# Troubleshooting

## Setup and startup

Use Node.js 20+ with npm and the exact `node play.mjs` command from the game. The first run installs Playwright in this checkout. It tries installed Chrome and bundled Chromium, then downloads Chromium if the executable is missing. If the host lacks a display, append `--headless`. Linux machines may still need browser system libraries installed by their administrator.

Check that the selected origin is reachable from the machine running your agent. A remote coding sandbox cannot reach a game on your computer through `localhost`. For an old checkout missing `play.mjs`, keep edits and saved output safe before updating or use a separate up-to-date checkout. For manual setup use `pnpm install --frozen-lockfile` and `pnpm exec playwright install chromium`.

Run `pnpm ci:check` for local checks and `pnpm smoke:no-context` for public startup, a completed result and retry. A local contract check does not establish live game compatibility. `node --test test/browser.integration.mjs` runs the shared adapter in headed and headless browsers against an isolated synthetic contract fixture; headed mode requires a display. Passing it demonstrates SDK mechanics, not real game performance.

`HEADLESS=false pnpm smoke:no-context` shows the same adapter and controller used headlessly. If Chromium cannot launch, check the browser installation and host display requirements. Browser startup failure is distinct from a completed gameplay attempt.

## Compatibility error

The game must expose API version `1`, `public-agent-v1`, documented state/action globals, and the coordinated `perception.visibleTargets` plus boolean `perception.movementBlocked`. A visible target has a string ID and finite yaw/pitch offsets. Missing perception is a contract mismatch, not a request to use blind aiming or private globals.

Compare the configured game's `/skills.md` with the SDK's required contract. If the game API is unavailable, report integration verification as blocked and preserve local verification results.

## The window is waiting on a result

Use the same quickstart command in the same checkout. The visible SDK keeps a local helper running for the session, including while you edit. It owns only the game window and communicates through a local socket or named pipe. There is no HTTP server or exposed browser debugging port. Keep its temporary `sessions/window-<id>.json` private. It is not needed for the saved strategy. A tool that kills background processes between commands cannot preserve the visible window.

Use the original command with `--stop` to stop early. A manual close ends that session. If the window helper is gone, use a fresh session only when the player requests one. Avoid reopening a window the player closed. The per-session deadline still applies during review.

If running in the background, leave the computer awake. Minimizing a window, covering it or changing tabs is fine. A suspended OS or browser process can still stall. Check the recorded [timing measurements](OUTPUTS.md) if a comparison is rejected.

## Coaching and strategy edits

The quickstart returns control to the coding agent after the opening life. Inspect the run, try an edit and repeat the command. The changed controller should appear on run 2. If the submitted controller matches the saved strategy, there is no new trial. Check the source path and keep the original session ID and callsign.

A `coaching` stop means the player clicked **Coach next run** or used `--coach`. Get their advice in chat. You can resume with the same controller and settings to finish a comparison, or change the controller and test afresh. Leave off `--coach` to continue automatically. Coaching time counts against the deadline.

## Timeout or budget stop

The copied command allows long runs until the shared session deadline unless you explicitly set `MAX_STEPS_PER_EPISODE`. The lower-level pnpm commands default to a five-minute episode cap (`2400 × 125ms`). Inspect the recorded stop reason before changing limits. The game confirms a 120-second assault with `endReason: "time-up"`. An SDK timeout or budget cutoff is incomplete and cannot promote a candidate. Valid earlier results remain on disk.

For a copied session, keep the same `--session`, URL and output directory across edits. Time includes setup and review. Play stops at the original deadline even if a later invocation requests more time. A new prompt starts a fresh budget.

The game advances itself. Do not call `advanceTime()` to accelerate runs or work around a stalled hidden tab. The SDK releases held movement/buttons before stopping or retrying. A retry that never becomes ready is a startup/retry failure.

## No kills

Inspect `episodes.jsonl` and candidate summaries after five completed baseline attempts. Check visible-target acquisition, aim offsets/fire alignment, ammo/reload behavior, and blocked-movement recovery in the bounded near-death history. Form a hypothesis and change one policy behavior before spending a larger budget. Do not report survival-only behavior as successful combat learning.

## Saved learning and rejected edits

Reuse the same `OUTPUT_DIR`. `champion-policy.json` preserves accepted source; `episodes.jsonl` appends results; unique candidate summaries preserve historical comparisons. Browser storage and `USER_DATA_DIR` are not the durable policy or best-score record. Do not delete learning output to repair startup.

The `.run.lock` file prevents concurrent writers to an output directory. After a crash, verify that its recorded process has stopped before removing only that lock. Preserve episode and policy files.

A rejected edit does not replace the saved champion. Inspect the latest candidate summary for champion/candidate scores, validity, and decision evidence. Ties, unequal batches, incomplete evaluations, and invalid runs cannot promote. A session with too little budget for both batches preserves results but cannot establish improvement.

## Local contract check failures

Check exact filename case, especially `docs/TROUBLESHOOTING.md`, and remove only confirmed accidental shadow files. `AGENTS.md` and `CLAUDE.md` must stay consistent. Do not weaken the contract checker or validation to make a failing run appear successful.
