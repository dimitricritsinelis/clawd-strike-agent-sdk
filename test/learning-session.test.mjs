import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { publicExecutionIdentity } from "../src/runtime/episode-runner.mjs";
import { runLearningSession } from "../examples/self-improving-runner.mjs";

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "sdk-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const policyPath = path.join(root, "policy.mjs");
  await writeFile(policyPath, 'export const createVisibleTargetController = () => ({ nextAction() { return {}; } });\n');
  const config = { mode: "learn", outputDir: path.join(root, "output"), baseUrl: "http://fixture.invalid/", headless: true,
    agentName: "Test", stepMs: 125, maxStepsPerEpisode: 2400, timeBudgetMinutes: 1,
    attemptBudget: 10, batchEpisodes: 5, learningEnabled: true };
  const dependencies = { policyPath, launchBrowser: async () => ({ page: {}, context: { close: async () => {} }, browser: { close: async () => {} } }),
    gotoAgentRuntime: async () => {}, releaseInputs: async () => {}, observeRecordAfterDeath: async () => null,
    requestedCoaching: async () => false };
  const read = async (file) => JSON.parse(await readFile(path.join(config.outputDir, file), "utf8"));
  const episodes = async () => (await readFile(path.join(config.outputDir, "episodes.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  const run = async (scores, options = {}) => {
    let batch = 0;
    return runLearningSession(config, { ...dependencies, runPolicyEpisodes: async ({ targetEpisodes, onEpisodeRecorded }) => {
      const index = batch++;
      if (options.cutoffBeforeCandidateDeath && index === 0) {
        return { episodes: [], status: "budget_exhausted", partialEpisode: { currentScore: 239, completed: false } };
      }
      const count = options.partial ? 1 : targetEpisodes;
      const result = Array.from({ length: count }, (_, episodeIndex) => ({ completed: true, status: "completed", valid: true,
        episodeIndex: episodeIndex + 1, finalScore: scores[index] ?? scores[0], kills: 1, shotsHit: 1, shotsFired: 2,
        survivalTimeS: 10,
        control: options.control ?? { hiddenTicks: options.hidden && index ? 1 : 0 },
        executionIdentity: options.identity ?? { profile: options.changedIdentity && index ? "other" : "test" } }));
      for (const episode of result) await onEpisodeRecorded(episode);
      return { episodes: result, status: options.partial ? "budget_exhausted" : "completed" };
    } });
  };
  return { config, dependencies, policyPath, read, episodes, run };
}

test("repeated invocations append history, preserve evidence and resume the accepted code", async (t) => {
  const f = await fixture(t);
  const first = await f.run([10]);
  assert.equal(first.completedAttempts, 5);
  const original = await f.read("champion-policy.json");
  const oldSummaryName = (await readdir(path.join(f.config.outputDir, "candidate-summaries")))[0];
  const oldSummaryPath = path.join(f.config.outputDir, "candidate-summaries", oldSummaryName);
  const oldSummary = await readFile(oldSummaryPath, "utf8");
  const second = await f.run([10]);
  assert.equal(second.decision.promote, false);
  assert.equal((await f.episodes()).length, 10);
  assert.deepEqual(await f.read("champion-policy.json"), original);
  assert.equal(await readFile(oldSummaryPath, "utf8"), oldSummary);
  assert.equal((await readdir(path.join(f.config.outputDir, "candidate-summaries"))).length, 2);
});

test("source edits compare freshly rerun champion; higher score promotes a recoverable snapshot", async (t) => {
  const f = await fixture(t);
  await f.run([100]);
  const original = await f.read("champion-policy.json");
  await writeFile(f.policyPath, `${original.source}\n// One behavior edit for the fixture.\n`);
  const session = await f.run([10, 20]);
  assert.equal(session.decision.promote, true);
  const saved = await f.read("champion-policy.json");
  assert.notEqual(saved.id, original.id);
  assert.equal(saved.source, await readFile(f.policyPath, "utf8"));
  assert.equal(session.evaluations[0].aggregate.meanScore, 10);
  assert.equal((await f.read("scoreboard.json")).bestEver.finalScore, 100);
});

test("ties and changed public conditions retain champion", async (t) => {
  const f = await fixture(t);
  await f.run([5]);
  const original = await f.read("champion-policy.json");
  await writeFile(f.policyPath, `${original.source}\n// Edited candidate\n`);
  assert.equal((await f.run([5, 5])).decision.promote, false);
  assert.equal((await f.run([5, 50], { changedIdentity: true })).decision.promote, false);
  assert.equal((await f.run([5, 50], { hidden: true })).decision.promote, false);
  assert.deepEqual(await f.read("champion-policy.json"), original);
});

test("attempt budget cannot promote a partial comparison, completed records survive time budget", async (t) => {
  const f = await fixture(t);
  await f.run([5]);
  const original = await f.read("champion-policy.json");
  await writeFile(f.policyPath, `${original.source}\n// Edited candidate\n`);
  f.config.attemptBudget = 7;
  const unequal = await f.run([5, 50]);
  assert.equal(unequal.completedAttempts, 7);
  assert.equal(unequal.decision.promote, false);
  const partial = await f.run([60], { partial: true });
  assert.equal(partial.stopReason, "budget_exhausted");
  assert.equal(partial.completedAttempts, 1);
  assert.equal(partial.decision.promote, false);
  assert.equal(partial.failed, false);
  assert.equal((await f.episodes()).length, 13);
  assert.deepEqual(await f.read("champion-policy.json"), original);
});

test("failure before recovery preserves best score and accepted state", async (t) => {
  const f = await fixture(t);
  await f.run([42]);
  const scoreboard = await f.read("scoreboard.json");
  const champion = await f.read("champion-policy.json");
  const result = await runLearningSession(f.config, { ...f.dependencies, policyPath: path.join(f.config.outputDir, "missing.mjs") });
  assert.equal(result.failed, true);
  assert.equal(result.stopReason, "startup_failure");
  assert.deepEqual(await f.read("scoreboard.json"), scoreboard);
  assert.deepEqual(await f.read("champion-policy.json"), champion);
});

test("startup budget termination is a normal stop", async (t) => {
  const f = await fixture(t);
  const result = await runLearningSession(f.config, { ...f.dependencies,
    gotoAgentRuntime: async () => { throw Object.assign(new Error("Time budget exhausted"), { code: "budget_exhausted" }); } });
  assert.equal(result.stopReason, "budget_exhausted");
  assert.equal(result.failed, false);
  assert.equal(result.completedAttempts, 0);
});

test("a copied prompt shares one budget across a baseline, an edit and later restarts", async (t) => {
  const f = await fixture(t);
  Object.assign(f.config, { playSession: "42-13-78", batchEpisodes: 2, attemptBudget: 4 });
  const first = await f.run([15]);
  assert.equal(first.playBudget.attemptsLeft, 3);
  assert.equal(first.completedAttempts, 1);
  assert.match(first.nextStep, /replace the entire controller/);
  assert.match(first.nextStep, /--session 42-13-78/);
  const champion = await f.read("champion-policy.json");
  await writeFile(f.policyPath, champion.source + "\n// Candidate\n");
  f.config.attemptBudget = 100;
  f.config.timeBudgetMinutes = 100;
  const comparison = await f.run([20, 10, 50]);
  assert.deepEqual((await f.episodes()).map(e => e.role), ["baseline", "trial", "champion", "trial"]);
  assert.deepEqual(comparison.evaluations.map(e => e.episodes.map(ep => ep.finalScore)), [[15, 10], [20, 50]]);
  assert.deepEqual(comparison.evaluations.map(e => e.episodes.map(ep => ep.episodeIndex)), [[1, 2], [1, 2]]);
  assert.equal(comparison.playBudget.deadlineMs, first.playBudget.deadlineMs);
  assert.equal(comparison.playBudget.attemptsLeft, 0);
  assert.equal(comparison.playBudget.previouslyCompleted, 1);
  assert.equal(comparison.playBudget.bestScore, 50);
  assert.equal(comparison.candidateRetained, true);
  assert.equal(comparison.stopReason, "attempt_budget");
  assert.ok((await f.episodes()).every(e => e.playSession === f.config.playSession));
  const exhausted = await f.run([999]);
  assert.equal(exhausted.completedAttempts, 0);
  assert.equal(exhausted.stopReason, "attempt_budget");
  assert.equal((await f.read("latest-session-summary.json")).id, comparison.id);
  assert.equal((await f.episodes()).length, 4);
  f.config.playSession = "new";
  const resumed = await f.run([8]);
  assert.equal(resumed.initialChampionId, comparison.finalChampionId);
  assert.equal(resumed.playBudget.bestScore, 8);
  assert.equal(resumed.bestEverScore, 50);
});

test("review time consumes the budget and resuming on another game fails before launch", async (t) => {
  const f = await fixture(t);
  f.config.playSession = "demo";
  await f.run([5]);
  const filename = "sessions/play-demo.json";
  const previous = await f.read(filename);
  const now = Date.now();
  await writeFile(path.join(f.config.outputDir, filename), JSON.stringify({
    ...previous, startedAtMs: now - 61_000, deadlineMs: now - 1000
  }));
  const neverLaunch = async () => { throw new Error("unexpected launch"); };
  const expired = await runLearningSession(f.config, { ...f.dependencies, launchBrowser: neverLaunch });
  assert.equal(expired.stopReason, "budget_exhausted");
  assert.equal(expired.playBudget.timeLeftS, 0);
  f.config.baseUrl = "https://another.invalid";
  const mismatch = await runLearningSession(f.config, { ...f.dependencies, launchBrowser: neverLaunch });
  assert.equal(mismatch.failed, true);
  assert.match(mismatch.failure, /different game URL/);
  assert.equal((await f.episodes()).length, 1);
});

test("a live run at cutoff has no completed mean and the prompt total includes earlier batches", async t => {
  const f = await fixture(t);
  Object.assign(f.config, { playSession: "cutoff", batchEpisodes: 1, attemptBudget: 3 });
  const first = await f.run([416]);
  const original = await f.read("champion-policy.json");
  await writeFile(f.policyPath, original.source + "\n// Candidate\n");
  const result = await f.run([], { cutoffBeforeCandidateDeath: true });
  assert.equal(result.playBudget.completedAttempts, 1);
  assert.equal(result.completedAttempts, 0);
  assert.equal(result.playBudget.bestScore, 416);
  assert.ok(result.playBudget.elapsedS >= first.playBudget.elapsedS);
  assert.equal(result.evaluations[1].aggregate.meanScore, null);
  assert.equal(result.evaluations[1].partialEpisode.currentScore, 239);
  assert.match(result.decision.reason, /budget_exhausted.*candidate 0\/1/);
  assert.equal(result.candidateRetained, false);
  assert.deepEqual(await f.read("champion-policy.json"), original);
});

test("coaching stops at death and resumes the same comparison without another stock run", async t => {
  const f = await fixture(t);
  Object.assign(f.config, { playSession: "coached", batchEpisodes: 2, attemptBudget: 6 });
  await f.run([9]);
  const original = await f.read("champion-policy.json");
  const source = 'export function createController() { return { tactic: "Break contact", nextAction() { return {moveZ: -1}; } }; }';
  await writeFile(f.policyPath, source);
  f.dependencies.requestedCoaching = async () => true;
  const pause = await f.run([20]);
  assert.equal(pause.stopReason, "coaching");
  assert.equal(pause.completedAttempts, 1);
  assert.match(pause.nextStep, /wait for their advice/);
  assert.deepEqual(await f.read("champion-policy.json"), original);
  assert.equal((await f.episodes()).at(-1).tactic, "Break contact");
  f.dependencies.requestedCoaching = async () => false;
  const result = await f.run([8, 19]);
  assert.equal(result.completedAttempts, 2);
  assert.equal(result.candidateRetained, true);
  assert.deepEqual(result.evaluations.map(e => e.carriedEpisodes), [1, 1]);
  assert.deepEqual((await f.episodes()).map(e => e.attempt), [1, 2, 3, 4]);
  assert.deepEqual((await f.episodes()).map(e => e.role), ["baseline", "trial", "champion", "trial"]);
  assert.equal((await f.read("champion-policy.json")).source, source);
});

test("new ideas after a coaching break get a fresh comparison, with the new code playing first", async t => {
  const f = await fixture(t);
  Object.assign(f.config, { playSession: "new-idea", batchEpisodes: 2, coach: true });
  await f.run([900]);
  const champion = await f.read("champion-policy.json");
  await writeFile(f.policyPath, champion.source + "\n// Tactic 1");
  await f.run([800]);
  await writeFile(f.policyPath, champion.source + "\n// Tactic 2");
  f.config.coach = false;
  const result = await f.run([9, 19, 8, 15]);
  assert.equal(result.completedAttempts, 4);
  assert.equal(result.candidateRetained, false);
  assert.deepEqual(result.evaluations.map(e => e.episodes.map(ep => ep.finalScore)), [[19, 15], [9, 8]]);
  assert.deepEqual((await f.episodes()).map(e => e.role), ["baseline", "trial", "trial", "champion", "trial", "champion"]);
  assert.equal(result.bestEverScore, 900);
});

test("a different rendering setup cannot borrow a previous baseline", async t => {
  const f = await fixture(t);
  Object.assign(f.config, { playSession: "change", batchEpisodes: 2, attemptBudget: 4 });
  await f.run([1]);
  const champion = await f.read("champion-policy.json");
  await writeFile(f.policyPath, champion.source + "\n// Tactic");
  f.config.headless = false;
  const result = await f.run([100, 10, 90]);
  assert.equal(result.candidateRetained, false);
  assert.deepEqual(result.evaluations.map(e => e.carriedEpisodes), [0, 0]);
  assert.equal(result.playBudget.bestScore, 100);
  assert.equal((await f.read("champion-policy.json")).id, champion.id);
});

test("a fresh prompt uses the accepted controller even when a rejected edit is still on disk", async t => {
  const f = await fixture(t);
  Object.assign(f.config, { playSession: "one", batchEpisodes: 1 });
  await f.run([70]);
  const original = await f.read("champion-policy.json");
  const rejected = original.source + "\n// unaccepted edit";
  await writeFile(f.policyPath, rejected);
  const test = await f.run([1]);
  assert.equal(test.decision.promote, false);
  assert.equal(test.completedAttempts, 1);
  f.config.playSession = "two";
  const newPrompt = await f.run([35]);
  assert.equal(newPrompt.completedAttempts, 1);
  assert.equal(newPrompt.evaluations[0].policy.id, original.id);
  assert.equal((await f.episodes()).at(-1).role, "baseline");
  assert.equal(await readFile(f.policyPath, "utf8"), rejected);
});

test("assault and wave scores cannot compete or carry over even within the same prompt", async t => {
  const f = await fixture(t);
  const prior = { profile: { profileId: "desktop-agent", balanceSeason: "old", tuningRevision: "r17" } };
  const current = { profile: { ...prior.profile, balanceSeason: "assault-120-v1", tuningRevision: "r18" },
    assault: { remainingS: 120, stage: 1, enemiesAlive: 10, callRemainingS: 0 } };
  Object.assign(f.config, { playSession: "migrate", attemptBudget: 5, batchEpisodes: 2 });
  f.dependencies.gotoAgentRuntime = async () => prior;
  const opening = await f.run([728], { identity: publicExecutionIdentity(prior) });
  const saved = await f.read("champion-policy.json");
  assert.equal(opening.playBudget.bestScore, 728);
  await writeFile(f.policyPath, saved.source + "\n// Test a tactic");
  f.dependencies.gotoAgentRuntime = async () => current;
  const second = await f.run([21, 50, 10, 20], { identity: publicExecutionIdentity(current) });
  assert.equal(second.initialChampionId, saved.id);
  assert.equal(second.candidateRetained, false);
  assert.equal(second.completedAttempts, 4);
  assert.deepEqual(second.evaluations.map(e => e.carriedEpisodes), [0, 0]);
  assert.equal(second.playBudget.completedAttempts, 5);
  assert.equal(second.playBudget.bestScore, 50);
  assert.equal(second.bestEverScore, 50);
  assert.equal((await f.read("scoreboard.json")).bestEver.finalScore, 50);
  assert.deepEqual(await f.read("champion-policy.json"), saved);
  assert.equal((await f.episodes())[0].finalScore, 728);
  f.config.playSession = "fresh";
  const sameBoard = await f.run([9], { identity: publicExecutionIdentity(current) });
  assert.equal(sameBoard.bestEverScore, 50);
  f.config.baseUrl = "https://other.invalid/";
  f.config.playSession = "other";
  const newBoard = await f.run([7], { identity: publicExecutionIdentity(current) });
  assert.equal(newBoard.bestEverScore, 7);
});

const healthyClock = { wallMs: 10000, gameMs: 9920, maxDriftMs: 120, staleTicks: 0 };
const minimized = { ticks: 79, hiddenTicks: 79, visibleTicks: 0, hz: 7.9, maxGapMs: 275, stalls: 1, clock: healthyClock };

test("healthy minimized runs count toward the same evaluation and can promote", async t => {
  const f = await fixture(t);
  Object.assign(f.config, { playSession: "minimized", batchEpisodes: 2, attemptBudget: 4 });
  await f.run([5], { control: minimized });
  const original = await f.read("champion-policy.json");
  await writeFile(f.policyPath, original.source + "\n// Candidate");
  const comparison = await f.run([12, 5, 10], { control: { ...minimized, hiddenTicks: 12, visibleTicks: 67 } });
  assert.equal(comparison.evaluations[0].carriedEpisodes, 1);
  assert.equal(comparison.completedAttempts, 3);
  assert.equal(comparison.candidateRetained, true);
  assert.equal(comparison.playBudget.attemptsLeft, 0);
  assert.equal((await f.episodes())[0].control.hiddenTicks, 79);
});

test("bad cadence, clock drift and frozen ticks block promotion even when visible", async t => {
  const f = await fixture(t);
  f.config.batchEpisodes = 1;
  await f.run([5]);
  const original = await f.read("champion-policy.json");
  await writeFile(f.policyPath, original.source + "\n// Candidate");
  for (const control of [
    { ...minimized, ticks: undefined },
    { ...minimized, hz: 6.39 },
    { ...minimized, maxGapMs: 2001 },
    { ...minimized, clock: { ...healthyClock, staleTicks: 16 } },
    { ...minimized, hiddenTicks: 0, visibleTicks: 79, clock: { ...healthyClock, maxDriftMs: 1001 } },
    { ...minimized, clock: { ...healthyClock, gameMs: 0 } }
  ]) {
    const result = await f.run([5, 50], { control });
    assert.equal(result.decision.promote, false);
    assert.match(result.decision.reason, /stalled/);
    assert.equal(result.completedAttempts, 2);
  }
  assert.deepEqual(await f.read("champion-policy.json"), original);
  assert.equal((await f.read("scoreboard.json")).bestEver.finalScore, 50);
});

test("a throttled opening does not contaminate the next healthy comparison", async t => {
  const f = await fixture(t);
  Object.assign(f.config, { playSession: "throttled", batchEpisodes: 2, attemptBudget: 5 });
  await f.run([99], { control: { ...minimized, hz: 2 } });
  const original = await f.read("champion-policy.json");
  await writeFile(f.policyPath, original.source + "\n// Candidate");
  const comparison = await f.run([12, 5, 10, 4], { control: minimized });
  assert.deepEqual(comparison.evaluations.map(e => e.carriedEpisodes), [0, 0]);
  assert.equal(comparison.completedAttempts, 4);
  assert.equal(comparison.candidateRetained, true);
  assert.equal(comparison.playBudget.bestScore, 99);
});
