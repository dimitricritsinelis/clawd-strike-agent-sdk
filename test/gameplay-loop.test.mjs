import test from "node:test";
import assert from "node:assert/strict";
import { runPolicyEpisodes } from "../src/runtime/episode-runner.mjs";
import { validatePublicObservation, buildRuntimeUrl, ensureFreshRun, observeRecordAfterDeath } from "../src/runtime/browser.mjs";
import { createVisibleTargetController } from "../src/policies/visible-target.mjs";

const alive = (extra = {}) => ({ apiVersion: 1, contract: "public-agent-v1", mode: "runtime", runtimeReady: true,
  gameplay: { alive: true }, perception: { visibleTargets: [], movementBlocked: false },
  ammo: { mag: 30, reserve: 120, reloading: false }, score: { current: 0 }, ...extra });
const dead = () => alive({ gameplay: { alive: false }, lastRunSummary: { finalScore: 10, shotsHit: 2, shotsFired: 3, kills: 1, survivalTimeS: 1 } });

function harness(states, options = {}) {
  let index = 0, time = 0, releases = 0, retries = 0;
  const actionTimes = [];
  const adapter = {
    readState: async (_page, sample) => {
      sample.visibility = options.visibility?.[index] ?? "visible";
      return states[Math.min(index++, states.length - 1)];
    },
    applyAction: async () => { actionTimes.push(time); time += options.actionCostMs ?? 0; },
    releaseInputs: async () => { releases++; },
    clickPlayAgainIfVisible: async () => { retries++; return true; }
  };
  return { adapter, clock: { now: () => time, sleep: async (ms) => { time += ms; } },
    counters: () => ({ releases, retries, actionTimes, time }) };
}
const run = (h, options = {}) => runPolicyEpisodes({ ...h, controller: createVisibleTargetController(), policyEntry: { id: "test", label: "test" }, targetEpisodes: 1, ...options });

test("public contract requires visible perception and an explicit deployment", () => {
  assert.throws(() => validatePublicObservation(alive({ perception: undefined })), { code: "contract_mismatch" });
  assert.throws(() => validatePublicObservation(alive({ perception: { visibleTargets: [{ id: "x", yawOffsetDeg: NaN, pitchOffsetDeg: 0 }], movementBlocked: false } })), { code: "contract_mismatch" });
  assert.throws(() => buildRuntimeUrl(), /BASE_URL/);
  const configured = new URL(buildRuntimeUrl("https://game.example/play/?profile=test"));
  assert.equal(configured.searchParams.get("profile"), "test");
  assert.equal(configured.pathname, "/play/");
});

test("baseline searches, aims with signed offsets, fires aligned, reloads, and recovers", () => {
  const controller = createVisibleTargetController();
  assert.ok(controller.nextAction(alive()).lookYawDelta > 0);
  const target = { id: "a", yawOffsetDeg: -12, pitchOffsetDeg: 4 };
  const action = controller.nextAction(alive({ perception: { visibleTargets: [target], movementBlocked: false } }));
  assert.equal(action.lookYawDelta, -12);
  assert.equal(action.lookPitchDelta, 4);
  assert.equal(action.fire, false);
  assert.equal(controller.nextAction(alive({ perception: { visibleTargets: [{ ...target, yawOffsetDeg: 0, pitchOffsetDeg: 0 }], movementBlocked: false } })).fire, true);
  assert.equal(controller.nextAction(alive({ ammo: { mag: 0, reserve: 10, reloading: false } })).reload, true);
  assert.ok(controller.nextAction(alive({ perception: { visibleTargets: [], movementBlocked: true } })).moveZ < 0);
  controller.resetEpisode();
  assert.ok(controller.nextAction(alive()).moveX > 0);
});

test("deaths are recorded, retries reset memory, and inputs release", async () => {
  const h = harness([alive(), dead(), alive(), dead()]);
  const records = [];
  const result = await run(h, { targetEpisodes: 2, onEpisodeRecorded: (record) => records.push(record) });
  assert.equal(result.status, "completed");
  assert.equal(records.length, 2);
  assert.equal(records[0].completed, true);
  assert.equal(records[0].observationActionTail.at(-1).alive, false);
  assert.equal(h.counters().retries, 1);
  assert.ok(h.counters().releases >= 4);
});

test("real-time cadence subtracts action cost and never needs advanceTime", async () => {
  const h = harness([alive(), alive(), alive(), dead()], { actionCostMs: 40 });
  assert.equal((await run(h)).status, "completed");
  assert.deepEqual(h.counters().actionTimes, [0, 125, 250]);
});

test("whole-episode control diagnostics survive tail trimming and reset on retry", async () => {
  const target = { id: "a", yawOffsetDeg: 0, pitchOffsetDeg: 1 };
  const contact = alive({ perception: { visibleTargets: [target], movementBlocked: true } });
  const sharedChampion = { holderName: "Leader", score: 100, controlMode: "agent", scope: "sitewide" };
  const h = harness([contact, ...Array.from({ length: 49 }, () => alive()), { ...dead(), sharedChampion }, alive(), dead()],
    { visibility: ["hidden"] });
  const { episodes: [first, second] } = await run(h, { targetEpisodes: 2 });
  assert.deepEqual(first.control, {
    ticks: 50, blockedTicks: 1, targetTicks: 1, fireTicks: 1, tacticUses: 1,
    visibleTicks: 49, hiddenTicks: 1, minimizedTicks: 0, hz: 8, maxGapMs: 125, stalls: 0
  });
  assert.deepEqual(first.sharedChampion, sharedChampion);
  assert.equal(first.accuracy, 66.7);
  assert.deepEqual(second.control, {
    ticks: 1, blockedTicks: 0, targetTicks: 0, fireTicks: 0, tacticUses: 0,
    visibleTicks: 1, hiddenTicks: 0, minimizedTicks: 0, hz: null, maxGapMs: null, stalls: 0
  });
  assert.equal(second.sharedChampion, null);
});

test("stalls and actual cadence use measured decision intervals", async () => {
  const h = harness([alive(), alive(), alive(), dead()], { actionCostMs: 275 });
  const result = await run(h);
  const { control } = result.episodes[0];
  assert.equal(control.stalls, 2);
  assert.equal(control.maxGapMs, 400);
  assert.equal(control.hz, 2.5);
});

test("time budget preserves completed episodes without counting a partial attempt", async () => {
  const h = harness([alive(), dead(), alive(), alive()]);
  const result = await run(h, { targetEpisodes: 2, deadlineMs: 375 });
  assert.equal(result.status, "budget_exhausted");
  assert.equal(result.episodes.length, 1);
  assert.equal(result.partialEpisode.completed, false);
  assert.equal(result.partialEpisode.control.ticks, 1);
  assert.ok(h.counters().releases >= 3);
});

test("episode timeout, startup failure, missing perception, and stop are distinct", async () => {
  assert.equal((await run(harness([alive()]), { episodeTimeoutMs: 250 })).status, "timeout");
  assert.equal((await run(harness([{ mode: "menu" }]), { startupTimeoutMs: 250 })).status, "startup_failure");
  assert.equal((await run(harness([alive({ perception: undefined })]))).status, "contract_mismatch");
  assert.equal((await run(harness([alive()]), { signal: AbortSignal.abort() })).status, "stopped");
});

test("death evidence stays bounded and changing game identity invalidates the batch", async () => {
  const result = await run(harness([...Array.from({ length: 60 }, () => alive()), dead()]));
  assert.equal(result.episodes[0].observationActionTail.length, 40);
  const changed = await run(harness([alive({ profileId: "a" }), alive({ profileId: "b" })]));
  assert.equal(changed.status, "contract_mismatch");
  assert.equal(changed.episodes.length, 0);
});

test("missing death metrics invalidate the run instead of inventing a zero score", async () => {
  const result = await run(harness([alive(), alive({ gameplay: { alive: false } })]));
  assert.equal(result.status, "contract_mismatch");
  assert.equal(result.episodes.length, 0);
  assert.match(result.error, /summary metrics/);
});


test("fresh retry validates perception and obeys deadline and stop", async () => {
  let observation = dead(), releases = 0, clicks = 0;
  const page = {
    evaluate: async (_callback, payload) => {
      if (payload) { releases++; return; }
      return { raw: JSON.stringify(observation), visibility: "visible" };
    },
    locator: () => ({
      isVisible: async () => true,
      evaluate: async fn => fn({ click() { clicks++; observation = alive(); } })
    })
  };
  assert.equal((await ensureFreshRun(page, { waitMs: 1, timeoutMs: 100 })).gameplay.alive, true);
  assert.equal(clicks, 1);
  assert.ok(releases >= 2);
  await assert.rejects(ensureFreshRun(page, { deadlineMs: Date.now() - 1 }), { code: "budget_exhausted" });
  await assert.rejects(ensureFreshRun(page, { signal: AbortSignal.abort() }), { code: "stopped" });
  observation = alive({ perception: undefined });
  await assert.rejects(ensureFreshRun(page), { code: "contract_mismatch" });
});

test("persistent collision changes the escape direction without losing a visible target", () => {
  const controller = createVisibleTargetController();
  const blocked = alive({ perception: { movementBlocked: true, visibleTargets: [{ id: "a", yawOffsetDeg: 1, pitchOffsetDeg: 0 }] } });
  const actions = Array.from({ length: 5 }, () => controller.nextAction(blocked, { deltaMs: 125 }));
  assert.ok(actions[0].moveZ < 0);
  assert.ok(actions[4].moveZ > 0);
  assert.ok(actions[0].moveX * actions[4].moveX < 0);
  assert.ok(actions.every(action => action.fire && action.lookYawDelta === 1));
  controller.resetEpisode();
  assert.ok(controller.nextAction(blocked).moveZ < 0);
});

test("the starter counts distinct escapes, reports the latest count and resets on retry", async () => {
  const blocked = alive({ perception: { visibleTargets: [], movementBlocked: true } });
  const h = harness([...Array(5).fill(blocked), ...Array(4).fill(alive()), dead(), alive(), dead()]);
  const updates = [], progress = [];
  const controller = createVisibleTargetController();
  assert.equal(controller.tactic, "Change direction when blocked");
  const result = await run(h, {
    controller, targetEpisodes: 2,
    onTactic: event => updates.push([h.clock.now(), event.uses]),
    onProgress: event => progress.push(event.tacticUses)
  });
  assert.deepEqual(updates, [[0, 1], [1000, 2], [1250, 0]]);
  assert.deepEqual(progress, [1, 0]);
  assert.deepEqual(result.episodes.map(episode => episode.control.tacticUses), [2, 0]);
  assert.deepEqual(result.episodes[0].observationActionTail.map(frame => frame.tacticUsed),
    [true, false, false, false, true, false, false, false, false, null]);
});

test("custom controllers count at most once per decision, with optional tracking and bounded updates", async () => {
  const h = harness([...Array(18).fill(alive()), dead(), alive(), dead()]);
  const updates = [];
  const controller = {
    nextAction(_observation, { elapsedMs, markTactic }) {
      if (elapsedMs > 0) { markTactic(); markTactic(); }
      return {};
    }
  };
  const result = await run(h, {
    controller, targetEpisodes: 2,
    onTactic: ({ uses }) => updates.push([h.clock.now(), uses])
  });
  assert.deepEqual(updates, [[0, null], [125, 1], [1125, 9], [2125, 17], [2375, null]]);
  assert.deepEqual(result.episodes.map(episode => episode.control.tacticUses), [17, null]);
  assert.equal(result.episodes[1].observationActionTail[0].tacticUsed, null);
});

test("failed or slow spectator updates cannot interrupt control or erase partial tactic counts", async () => {
  const h = harness([alive()]);
  let calls = 0;
  const result = await run(h, {
    controller: {
      tracksTactic: true,
      nextAction(_observation, timing) {
        if (timing.elapsedMs > 0) timing.markTactic();
        return {};
      }
    },
    deadlineMs: 1250,
    onTactic() {
      calls++;
      if (calls === 1) throw new Error("Spectator unavailable");
      if (calls === 2) return Promise.reject(new Error("Page closed"));
      return new Promise(() => {});
    }
  });
  assert.equal(calls, 3);
  assert.equal(result.status, "budget_exhausted");
  assert.equal(result.partialEpisode.control.tacticUses, 9);
  assert.equal(result.partialEpisode.control.hz, 8);
  assert.equal(result.episodes.length, 0);
});

test("live score updates are periodic and a cutoff never yields a final score", async () => {
  const updates = [];
  const h = harness([alive({ score: { current: 40 }, health: 50, sharedChampion: { score: 100 } })]);
  const result = await run(h, { deadlineMs: 16000, onProgress: event => updates.push(event) });
  assert.deepEqual(updates.map(event => event.elapsedS), [0, 15]);
  assert.equal(updates[1].score, 40);
  assert.equal(updates[1].recordToBeat, 100);
  assert.equal(result.episodes.length, 0);
  assert.equal(result.partialEpisode.currentScore, 40);
});

test("a potential record gets time to appear via the public observation only", async () => {
  const published = { holderName: "Scout7", score: 80 };
  let reads = 0;
  const page = { evaluate: async () => {
    reads++;
    return { raw: JSON.stringify({ ...dead(), sharedChampion: published }), visibility: "visible" };
  } };
  const episode = { finalScore: 80, sharedChampion: { score: 40 } };
  assert.deepEqual(await observeRecordAfterDeath(page, episode, Date.now() + 2000), published);
  assert.equal(await observeRecordAfterDeath(page, episode, Date.now() - 1), episode.sharedChampion);
  assert.equal(await observeRecordAfterDeath(page, episode, Infinity, AbortSignal.abort()), episode.sharedChampion);
  assert.equal(await observeRecordAfterDeath(page, { ...episode, finalScore: 40 }, Infinity), episode.sharedChampion);
  assert.equal(reads, 1);
});

test("a visible caller takes priority and hit direction turns the search once per new cue", () => {
  const bot = createVisibleTargetController();
  const target = { id: "a", yawOffsetDeg: 0, pitchOffsetDeg: 1 };
  const caller = { id: "b", yawOffsetDeg: 17, pitchOffsetDeg: 2, callingBackup: true };
  const cue = { id: 3, type: "damage-taken", direction: "back-left" };
  const hit = alive({ feedback: { recentEvents: [cue] } });
  const sight = (...targets) => alive({ perception: { visibleTargets: targets, movementBlocked: false } });
  assert.equal(bot.nextAction(sight(target)).fire, true);
  assert.equal(bot.nextAction(sight(target, caller)).lookYawDelta, 17);
  assert.equal(bot.nextAction(sight(target)).lookYawDelta, 0);
  const search = bot.nextAction(hit);
  assert.equal(search.lookYawDelta, -135);
  assert.equal(search.fire, false);
  assert.equal(bot.nextAction(hit).lookYawDelta, 75 * 0.125);
  bot.resetEpisode();
  assert.equal(bot.nextAction(hit).lookYawDelta, -135);
  bot.resetEpisode();
  assert.equal(bot.nextAction({ ...sight(target), feedback: hit.feedback }).lookYawDelta, 0);
  assert.equal(bot.nextAction(hit).lookYawDelta, 75 * 0.125);
});

const assault = (remainingS, extra = {}) => alive({
  assault: { remainingS, stage: 1, enemiesAlive: 10, callRemainingS: 0 },
  ...extra
});
const timeUp = () => assault(0, {
  health: 62,
  gameplay: { alive: false, gameOverVisible: true },
  score: { current: 75, lastRun: 75, best: 75 },
  lastRunSummary: { finalScore: 75, shotsHit: 18, shotsFired: 48, kills: 12, survivalTimeS: 120, endReason: "time-up" }
});

test("confirmed clock finish is a full result, never a death or an SDK timeout", async () => {
  const h = harness([assault(120), timeUp(), assault(120), timeUp()]);
  const result = await run(h, { targetEpisodes: 2 });
  assert.equal(result.status, "completed");
  assert.equal(h.counters().retries, 1);
  assert.equal(result.episodes.length, 2);
  for (const episode of result.episodes) {
    assert.equal(episode.endReason, "time-up");
    assert.equal(episode.deathCause, null);
    assert.equal(episode.survivalTimeS, 120);
    assert.equal(episode.finalScore, 75);
    assert.equal(episode.assault.remainingS, 0);
    assert.equal(episode.executionIdentity.mode, "assault");
    assert.equal(episode.observationActionTail.at(-1).health, 62);
  }
  const cutoff = await run(harness([assault(120), assault(119.88)]), { deadlineMs: 250 });
  assert.equal(cutoff.status, "budget_exhausted");
  assert.equal(cutoff.episodes.length, 0);
  assert.equal(cutoff.partialEpisode.assault.remainingS, 119.88);
  const timeout = await run(harness([assault(0.01)]), { episodeTimeoutMs: 250 });
  assert.equal(timeout.status, "timeout");
  assert.equal(timeout.episodes.length, 0);
  const oldGame = await run(harness([alive(), dead()]));
  assert.equal(oldGame.episodes[0].endReason, "death");
  assert.equal(oldGame.episodes[0].assault, null);
});

test("malformed assault timing and unconfirmed time-ups never count as completed", async () => {
  for (const state of [
    assault(-1), assault(121),
    { ...timeUp(), lastRunSummary: { ...timeUp().lastRunSummary, endReason: undefined } },
    { ...timeUp(), lastRunSummary: { ...timeUp().lastRunSummary, endReason: "death", survivalTimeS: 121 } },
    { ...timeUp(), score: { lastRun: 74 } },
    { ...timeUp(), assault: assault(1).assault },
    { ...timeUp(), lastRunSummary: { ...timeUp().lastRunSummary, survivalTimeS: 100 } },
    { ...timeUp(), lastRunSummary: { ...timeUp().lastRunSummary, endReason: "stopped" } },
    assault(120, { perception: { movementBlocked: false,
      visibleTargets: [{ id: "test", yawOffsetDeg: 1, pitchOffsetDeg: 1, callingBackup: "false" }] } })
  ]) {
    const result = await run(harness([assault(120), state]));
    assert.equal(result.status, "contract_mismatch");
    assert.equal(result.episodes.length, 0);
  }
});

test("pacing uses active time and deduplicates call feedback including the terminal observation", async () => {
  const caller = { id: "a", yawOffsetDeg: 15, pitchOffsetDeg: 1, callingBackup: true };
  const events = [{ id: 1, type: "kill" }, { id: 2, type: "kill" }, { id: 3, type: "backup-started" },
    { id: 4, type: "damage-taken", direction: "front-left" }, { id: 5, type: "kill" },
    { id: 6, type: "backup-interrupted" }, { id: 7, type: "backup-started" }, { id: 8, type: "backup-completed" }];
  const sample = (s, n) => assault(120 - s, { feedback: { recentEvents: events.slice(0, n) },
    perception: { visibleTargets: [caller], movementBlocked: false } });
  const progress = [];
  const result = await run(harness([assault(120), sample(2.35, 1), sample(6.75, 4), sample(7, 7),
    { ...timeUp(), feedback: { recentEvents: events } }, assault(120), timeUp()]),
    { targetEpisodes: 2, onProgress: event => progress.push(event) });
  const [first, next] = result.episodes;
  assert.equal(progress[0].assault.remainingS, 120);
  assert.deepEqual(first.pacing, { firstTargetS: 2.35, firstKillS: 2.35, thirdKillS: 7,
    callerTicks: 3, callsStarted: 2, callsInterrupted: 1, callsCompleted: 1 });
  assert.equal(first.observationActionTail[1].perception.visibleTargets[0].callingBackup, true);
  assert.equal(first.observationActionTail[2].recentEvents[3].direction, "front-left");
  assert.equal(next.pacing.firstTargetS, null);
  assert.equal(next.pacing.callsStarted, 0);
});

test("the public assault clock measures real progress across minimize, restore and retry", async () => {
  const first = Array.from({ length: 8 }, (_, i) => assault(1 - i / 8));
  const second = Array.from({ length: 4 }, (_, i) => assault(.5 - i / 8));
  const h = harness([...first, timeUp(), ...second, timeUp()], {
    visibility: ["visible", "hidden", "hidden", "hidden", "hidden", "hidden", "visible", "visible"]
  });
  const result = await run(h, { targetEpisodes: 2 });
  assert.equal(result.status, "completed");
  const [a, b] = result.episodes;
  assert.equal(a.control.hiddenTicks, 5);
  assert.equal(a.control.hz, 8);
  assert.deepEqual(a.control.clock, { wallMs: 1000, gameMs: 1000, maxDriftMs: 0, staleTicks: 0 });
  assert.deepEqual(b.control.clock, { wallMs: 500, gameMs: 500, maxDriftMs: 0, staleTicks: 0 });
});

test("an 8 Hz controller still detects a game advancing in 500ms bursts", async () => {
  const states = Array.from({ length: 8 }, (_, i) => assault(1 - Math.floor(i / 4) / 2));
  const h = harness([...states, timeUp()], { visibility: Array(9).fill("hidden") });
  const result = await run(h);
  const { control } = result.episodes[0];
  assert.equal(control.hz, 8);
  assert.deepEqual(control.clock, { wallMs: 1000, gameMs: 1000, maxDriftMs: 375, staleTicks: 6 });
});

test("a stopped game clock is measurable before a budget cutoff", async () => {
  const h = harness([assault(120)], { visibility: Array(8).fill("hidden") });
  const result = await run(h, { deadlineMs: 1000 });
  assert.equal(result.status, "budget_exhausted");
  assert.equal(result.episodes.length, 0);
  assert.deepEqual(result.partialEpisode.control.clock, { wallMs: 875, gameMs: 0, maxDriftMs: 875, staleTicks: 7 });
});
