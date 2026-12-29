import { aggregateEpisodes, compareBatchMetrics } from "./optimizer.mjs";

export function executionSettings(config) {
  const { headless, viewport, stepMs, maxStepsPerEpisode } = config;
  return { headless, viewport, stepMs, maxStepsPerEpisode };
}

// Visibility alone says nothing about cadence. Legacy wave games expose
// no countdown, so their hidden intervals remain unverifiable.
function timingIssue(episode, stepMs) {
  const control = episode.control;
  const clock = control?.clock;
  if (!clock && (episode.assault || episode.executionIdentity?.mode === "assault" || control?.hiddenTicks > 0 || control?.minimizedTicks > 0)) {
    return "No measured game clock for this run.";
  }
  if (!clock && control?.hz == null) return null;
  const requestedHz = 1000 / stepMs;
  if (!Number.isSafeInteger(control.ticks) || control.ticks < 2
    || !Number.isFinite(control.hz) || control.hz < 0.8 * requestedHz
    || !Number.isFinite(control.maxGapMs) || control.maxGapMs <= 0 || control.maxGapMs > Math.max(2000, stepMs * 2)) {
    return "The controller stalled or ran below 80% of the requested cadence.";
  }
  if (!clock) return null;
  if (!Number.isFinite(clock.wallMs) || clock.wallMs <= 0 || !Number.isFinite(clock.gameMs) || clock.gameMs <= 0
    || !Number.isFinite(clock.maxDriftMs) || clock.maxDriftMs < Math.abs(clock.wallMs - clock.gameMs)
    || clock.maxDriftMs > Math.max(500, clock.wallMs * 0.1)
    || !Number.isInteger(clock.staleTicks) || clock.staleTicks < 0 || clock.staleTicks > (control.ticks - 1) * 0.2) {
    return "The assault countdown stalled or drifted from real time.";
  }
  return null;
}

// Only an unfinished comparison or a single opening life from this prompt can
// carry over. Never use the local record or the champion's old winning scores.
function carryOver(session, policies, history, expected) {
  const { config, playBudget } = session;
  const pending = playBudget?.pending;
  if (!pending || policies.length < 2 || pending.after !== history.length
    || pending.size !== expected || pending.champion !== policies[0].id
    || (pending.trial && pending.trial !== policies[1].id)) return [];

  const records = history.filter(item => item.roundId === pending.id);
  const settings = JSON.stringify(executionSettings(config));
  if (!records.length || records.length >= 2 * expected || records.some(item =>
    item.baseUrl !== config.baseUrl || item.agentName !== config.agentName
    || JSON.stringify(item.execution) !== settings || timingIssue(item, config.stepMs)
    || item.policyId !== policies[item.role === "trial" ? 1 : 0].id)) return [];
  return records;
}

export function planRotation(session, champion, candidate, history) {
  const { config, policyChanged } = session;
  const quick = Boolean(config.playSession);
  const policies = policyChanged ? [champion, candidate] : [champion];
  const expected = config.mode === "baseline" ? config.targetEpisodes : config.batchEpisodes;
  const prior = carryOver(session, policies, history, expected);
  const expectedEpisodes = quick && !policyChanged ? 1 : expected;
  session.roundId = prior[0]?.roundId ?? session.id;
  session.evaluations = policies.map((policy, index) => {
    const episodes = prior.filter(record => record.policyId === policy.id);
    return {
      id: `${session.id}-${index}`, policy, config, expectedEpisodes, episodes,
      carriedEpisodes: episodes.length, status: episodes.length === expectedEpisodes ? "completed" : "pending",
      role: index ? "trial" : policyChanged ? "champion" : "baseline"
    };
  });

  // The standalone developer commands keep their original full batches.
  if (!quick) return session.evaluations.map(evaluation => ({ evaluation, count: expected }));
  if (!policyChanged) return [{ evaluation: session.evaluations[0], count: 1 }];

  // Opening A counts once. Then B, A, B. Later experiments without an
  // opening run start with the new tactic and alternate B, A, B, A.
  const plan = [];
  const startsWithBaseline = prior[0]?.role === "baseline";
  for (let i = prior.length; i < 2 * expected && plan.length < config.attemptBudget; i++) {
    const trial = startsWithBaseline ? i % 2 === 1 : i % 2 === 0;
    plan.push({ evaluation: session.evaluations[trial ? 1 : 0], count: 1 });
  }
  return plan;
}

export function decideRotation(session) {
  for (const evaluation of session.evaluations) evaluation.aggregate = aggregateEpisodes(evaluation.episodes);
  const [control, trial] = session.evaluations;
  const { expectedEpisodes } = control;
  if (!trial) return { promote: false, reason: "Saved strategy only. No edit evaluated." };
  if (control.status !== "completed" || trial.status !== "completed") {
    const counts = session.evaluations.map(batch => batch.aggregate.completedEpisodes);
    return { promote: false, reason:
      `Comparison stopped (${session.stopReason ?? "attempt_budget"}). Champion completed ${counts[0]}/${expectedEpisodes}, candidate ${counts[1]}/${expectedEpisodes}.` };
  }
  const episodes = [...control.episodes, ...trial.episodes];
  const identity = JSON.stringify(episodes[0]?.executionIdentity);
  if (!identity || episodes.some(episode => JSON.stringify(episode.executionIdentity) !== identity)) {
    return { promote: false, reason: "Missing or changed public game profile." };
  }
  for (const episode of episodes) {
    const reason = timingIssue(episode, session.config.stepMs);
    if (reason) return { promote: false, reason };
  }
  return compareBatchMetrics(trial.aggregate, control.aggregate, { expectedEpisodes });
}
