import path from "node:path";
import { readFile, open, unlink } from "node:fs/promises";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { launchBrowser, gotoAgentRuntime, releaseInputs, observeRecordAfterDeath, showAgentProgress, requestedCoaching } from "../src/runtime/browser.mjs";
import { publicExecutionIdentity, runPolicyEpisodes } from "../src/runtime/episode-runner.mjs";
import { resolveLearningRunConfig, persistResolvedConfig } from "../src/runtime/config.mjs";
import { aggregateEpisodes } from "../src/learn/optimizer.mjs";
import {
  createLearningSessionId, ensureLearningLayout, recordEpisode, writeChampion,
  writeCandidateSummary, writeLatestSessionSummary, writeScoreboard
} from "../src/learn/storage.mjs";
import { planRotation, decideRotation, executionSettings } from "../src/learn/rotation.mjs";
import { openPlayBudget, nextStep, saveRotation } from "../src/learn/play-session.mjs";
import { readJsonIfExists, fileExists } from "../src/utils/fs.mjs";

const POLICY_PATH = path.resolve("src/policies/visible-target.mjs");
const hash = (source) => createHash("sha256").update(source).digest("hex");
async function loadController(snapshot) {
  if (hash(snapshot.source) !== snapshot.id) throw new Error("Saved policy source does not match its SHA-256 identity.");
  const module = await import(`data:text/javascript;base64,${Buffer.from(snapshot.source).toString("base64")}`);
  const create = module.createController ?? module.createVisibleTargetController;
  if (typeof create !== "function") {
    throw new Error("Export createController() or createVisibleTargetController() from a self-contained module.");
  }
  const controller = create();
  if (typeof controller?.nextAction !== "function") throw new Error("Controller requires nextAction(observation, timing).");
  return controller;
}
// Keep accepted source across seasons, never an earlier competition's score.
// The append-only log remains authoritative when switching deployments.
function scoreScope(baseUrl, identity) {
  return JSON.stringify([baseUrl, identity?.mode ?? "waves",
    identity?.profile?.profileId ?? identity?.profileId, identity?.profile?.balanceSeason]);
}

async function recoverHistory(layout, playSession) {
  const bestByScope = new Map();
  const records = [];
  if (await fileExists(layout.episodesPath)) {
    const lines = createInterface({ input: createReadStream(layout.episodesPath), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line.trim()) continue;
      const episode = JSON.parse(line);
      if (aggregateEpisodes([episode]).completedEpisodes !== 1) continue;
      const scope = scoreScope(episode.baseUrl, episode.executionIdentity);
      if (episode.finalScore > (bestByScope.get(scope)?.finalScore ?? -1)) bestByScope.set(scope, episode);
      if (playSession && episode.playSession === playSession) records.push(episode);
    }
  }
  return { bestByScope, played: records.length, records };
}

// One invocation plays a batch, or evaluates one source edit against the saved code.
// Reasoning and editing belong to the surrounding agent, outside this runner.
export async function runLearningSession(config, dependencies = {}) {
  const log = dependencies.log ?? console.log;
  const launch = dependencies.launchBrowser ?? launchBrowser;
  const enter = dependencies.gotoAgentRuntime ?? gotoAgentRuntime;
  const runEpisodes = dependencies.runPolicyEpisodes ?? runPolicyEpisodes;
  const release = dependencies.releaseInputs ?? releaseInputs;
  const observeRecord = dependencies.observeRecordAfterDeath ?? observeRecordAfterDeath;
  const showProgress = dependencies.showAgentProgress ?? showAgentProgress;
  const askCoach = dependencies.requestedCoaching ?? requestedCoaching;
  const layout = await ensureLearningLayout(config.outputDir);
  const lockPath = path.join(config.outputDir, ".run.lock");
  const lock = await open(lockPath, "wx").catch((error) => {
    if (error.code === "EEXIST") throw new Error(`Output directory already in use: ${lockPath}. If its process died, remove only this lock before retrying.`);
    throw error;
  });
  let resources;
  const abort = new AbortController();
  const stop = () => abort.abort();
  if (dependencies.signal?.aborted) stop();
  else dependencies.signal?.addEventListener("abort", stop, { once: true });
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const session = {
    id: createLearningSessionId("learn"), candidateRetained: false, startedAt: new Date().toISOString(),
    config, completedAttempts: 0, evaluations: [], decision: { promote: false, reason: "No comparison completed." }
  };
  let deadlineMs = config.timeBudgetMinutes > 0 ? Date.now() + config.timeBudgetMinutes * 60_000 : Infinity;
  let attemptLimit = config.attemptBudget;
  let champion;
  let best;
  let bestRecovered = false;
  let runtimeEntered = false;
  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid, sessionId: session.id }));
    const history = await recoverHistory(layout, config.playSession);
    const selectBoard = identity => {
      const scope = scoreScope(config.baseUrl, identity);
      best = history.bestByScope.get(scope);
      if (session.playBudget) {
        session.playBudget.bestScore = history.records.reduce((max, episode) =>
          scoreScope(episode.baseUrl, episode.executionIdentity) === scope
            ? Math.max(max ?? 0, episode.finalScore) : max, null);
      }
    };
    if (config.playSession) {
      const budget = await openPlayBudget(config, session.startedAt);
      deadlineMs = budget.deadlineMs;
      attemptLimit = Math.max(0, budget.attemptBudget - history.played);
      session.playBudget = { ...budget, previouslyCompleted: history.played };
      selectBoard(history.records.at(-1)?.executionIdentity);
      if (!attemptLimit || Date.now() >= deadlineMs) {
        session.stopReason = !attemptLimit ? "attempt_budget" : "budget_exhausted";
        return session;
      }
    }
    await persistResolvedConfig(config.outputDir, config);
    const sourcePath = dependencies.policyPath ?? config.policyPath ?? POLICY_PATH;
    const source = await readFile(sourcePath, "utf8");
    const candidate = { id: hash(source), label: path.basename(sourcePath, ".mjs"), source,
      sourcePath: path.relative(process.cwd(), sourcePath) };
    champion = await readJsonIfExists(layout.championPath, null);
    if (champion && (typeof champion.source !== "string" || hash(champion.source) !== champion.id)) {
      throw new Error("Saved champion has no valid code snapshot. Preserve its history and select a fresh OUTPUT_DIR for this SDK contract.");
    }
    const firstRun = !champion;
    champion ??= candidate;
    // Start a fresh prompt with the saved controller, even if a rejected
    // experiment is still in the working file. An explicit policy opts in.
    const opening = config.playSession && !history.played && !config.policyPath;
    const edited = !opening && config.mode !== "baseline" && config.learningEnabled && champion.id !== candidate.id;
    session.initialChampionId = champion.id;
    session.candidateId = candidate.id;
    session.policyChanged = edited;
    // Reject a broken strategy before opening the game or changing accepted state.
    await loadController(champion);
    if (edited) await loadController(candidate);
    if (Date.now() >= deadlineMs || abort.signal.aborted) {
      session.stopReason = abort.signal.aborted ? "stopped" : "budget_exhausted";
      return session;
    }
    resources = await launch({ headless: config.headless, viewport: config.viewport, timeoutMs: Math.min(30_000, deadlineMs - Date.now()), deadlineMs, signal: abort.signal });
    const initial = await enter(resources.page, { baseUrl: config.baseUrl, agentName: config.agentName, deadlineMs, signal: abort.signal });
    runtimeEntered = true;
    if (resources.page.viewportSize?.() === null) {
      config.viewport = await resources.page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      await persistResolvedConfig(config.outputDir, config);
    }
    const identity = initial ? publicExecutionIdentity(initial) : undefined;
    selectBoard(identity);
    bestRecovered = true;
    if (session.playBudget?.pending && identity
      && JSON.stringify(history.records.at(-1)?.executionIdentity) !== JSON.stringify(identity)) {
      session.playBudget.pending = null;
    }
    if (firstRun) await writeChampion(layout, { ...champion, acceptedAt: null, evidence: null });
    const plan = planRotation(session, champion, candidate, history.records);
    for (const { evaluation, count } of plan) {
      const { policy, role } = evaluation;
      const remaining = attemptLimit - session.completedAttempts;
      if (remaining <= 0) { session.stopReason = "attempt_budget"; break; }
      const controller = await loadController(policy);
      const tactic = (typeof controller.tactic === "string" && controller.tactic.trim().slice(0, 80))
        || (role === "trial" ? "New strategy" : "Saved strategy");
      evaluation.tactic = tactic;
      const attempt = () => (session.playBudget?.previouslyCompleted ?? 0) + session.completedAttempts + 1;
      const result = await runEpisodes({
        page: resources.page, controller, policyEntry: policy, targetEpisodes: Math.min(count, remaining),
        stepMs: config.stepMs, maxStepsPerEpisode: config.maxStepsPerEpisode,
        deadlineMs, signal: abort.signal,
        onTactic: config.playSession ? ({ uses }) => showProgress(resources.page, {
          attempt: attempt(), role, tactic, uses, best: session.playBudget.bestScore
        }) : undefined,
        onProgress: config.playSession ? (progress) => {
          log(JSON.stringify({ status: "playing", attempt: attempt(), policy: role, tactic, ...progress }));
        } : undefined,
        onEpisodeRecorded: async (episode) => {
          const record = { ...episode, episodeIndex: evaluation.episodes.length + 1,
            sessionId: session.id, playSession: config.playSession,
            roundId: session.roundId, evaluationId: evaluation.id, attempt: attempt(), role, tactic,
            policyId: policy.id, agentName: config.agentName, modelProvider: config.modelProvider, modelName: config.modelName,
            baseUrl: config.baseUrl, execution: executionSettings(config) };
          await recordEpisode(layout, record);
          evaluation.episodes.push(record);
          session.completedAttempts += 1;
          if (aggregateEpisodes([record]).completedEpisodes === 1) {
            if (!best || record.finalScore > best.finalScore) best = record;
            if (session.playBudget) session.playBudget.bestScore = Math.max(session.playBudget.bestScore ?? 0, record.finalScore);
          }
          await writeScoreboard(layout, { bestEver: best, acceptedPolicyId: champion.id });
          log(JSON.stringify({ attempt: record.attempt, policy: role, tactic, policyId: policy.id, control: record.control,
            score: record.finalScore, kills: record.kills, headshots: record.headshots, hits: record.shotsHit, shots: record.shotsFired,
            survivalTimeS: record.survivalTimeS, endReason: record.endReason, deathCause: record.deathCause,
            assault: record.assault, pacing: record.pacing, valid: record.valid }));
          session.observedRecord = await observeRecord(resources.page, record, deadlineMs, abort.signal);
        }
      });
      evaluation.status = result.status === "completed" && evaluation.episodes.length < evaluation.expectedEpisodes
        ? "pending" : result.status;
      evaluation.executionIdentity = result.executionIdentity;
      evaluation.error = result.error;
      evaluation.partialEpisode = result.partialEpisode;
      if (result.status !== "completed") { session.stopReason = result.status; break; }
      if (config.playSession && (config.coach || await askCoach(resources.page))) {
        session.coachRequested = true;
        session.stopReason = "coaching";
        break;
      }
    }
    session.decision = decideRotation(session);
    // Persist immutable evidence before changing the accepted policy pointer.
    for (const evaluation of session.evaluations) {
      await writeCandidateSummary(layout, evaluation.id, { ...evaluation, decision: session.decision, generatedAt: new Date().toISOString() });
    }
    if (session.decision.promote) {
      const accepted = { ...candidate, acceptedAt: new Date().toISOString(), evidence: session.evaluations[1].id };
      await writeChampion(layout, accepted);
      champion = accepted;
      session.candidateRetained = true;
    }
    session.stopReason ??= session.completedAttempts >= attemptLimit ? "attempt_budget" : "completed";
    session.failed = ["startup_failure", "contract_mismatch", "runtime_error", "timeout"].includes(session.stopReason);
    session.failure = session.evaluations.find((item) => item.error)?.error ?? null;
    if (session.playBudget) await saveRotation(session);
    const completed = session.evaluations.flatMap((item) => item.episodes).slice(0, 5);
    session.baselineMet = !edited && completed.some((episode) => episode.valid !== false && episode.kills > 0);
    session.acquisitionMet = completed.some((episode) => episode.valid !== false && episode.shotsHit > 0);
  } catch (error) {
    session.stopReason = ["startup_failure", "contract_mismatch", "runtime_error", "timeout", "budget_exhausted", "stopped"].includes(error.code)
      ? error.code : runtimeEntered ? "runtime_error" : "startup_failure";
    session.failed = !["stopped", "budget_exhausted"].includes(session.stopReason);
    session.failure = error.message;
  } finally {
    if (resources) {
      try { if (!resources.page.isClosed?.()) await release(resources.page); } catch (error) {
        session.failed = true; session.failure ??= `Failed to release inputs: ${error.message}`;
      }
      try {
        if (!dependencies.keepWindow) {
          await resources.context?.close();
          await resources.browser?.close();
        }
      } catch (error) {
        session.failed = true; session.failure ??= error.message;
      }
    }
    session.finishedAt = new Date().toISOString();
    if (session.playBudget) {
      session.playBudget.completedAttempts = session.playBudget.previouslyCompleted + session.completedAttempts;
      session.playBudget.elapsedS = (Date.parse(session.finishedAt) - session.playBudget.startedAtMs) / 1000;
      session.playBudget.attemptsLeft = Math.max(0, attemptLimit - session.completedAttempts);
      session.playBudget.timeLeftS = Math.max(0, Math.floor((deadlineMs - Date.now()) / 1000));
      session.nextStep = nextStep(session);
    }
    session.finalChampionId = champion?.id ?? null;
    session.bestEverScore = best?.finalScore ?? null;
    session.outputDir = config.outputDir;
    try {
      if (bestRecovered) await writeScoreboard(layout, { bestEver: best ?? null, acceptedPolicyId: champion?.id ?? null });
      // A repeat of an exhausted prompt must not overwrite the last useful result.
      if (!session.playBudget || (attemptLimit > 0 && Date.parse(session.startedAt) < deadlineMs)) {
        await writeLatestSessionSummary(layout, session);
      }
    } finally {
      dependencies.signal?.removeEventListener("abort", stop);
      process.off("SIGINT", stop); process.off("SIGTERM", stop);
      await lock.close(); await unlink(lockPath);
    }
  }
  return session;
}

export async function main(config, dependencies) {
  const session = await runLearningSession(config ?? await resolveLearningRunConfig(), dependencies);
  const episodes = session.evaluations.flatMap(item => item.episodes);
  const partial = session.evaluations.find(item => item.partialEpisode)?.partialEpisode;
  const log = dependencies?.log ?? console.log;
  log(JSON.stringify({
    stopReason: session.stopReason,
    completedAttempts: session.playBudget?.completedAttempts ?? session.completedAttempts,
    attemptsThisInvocation: session.playBudget ? session.completedAttempts : undefined,
    elapsedS: session.playBudget?.elapsedS ?? (Date.parse(session.finishedAt) - Date.parse(session.startedAt)) / 1000,
    playBudget: session.playBudget,
    profile: episodes.at(-1)?.executionIdentity?.profile, observedRecord: session.observedRecord ?? null,
    interruptedScore: partial?.currentScore,
    interruptedAssault: partial?.assault, interruptedPacing: partial?.pacing,
    runs: [...episodes].sort((a, b) => a.attempt - b.attempt).map(e => ({
      attempt: e.attempt, score: e.finalScore, endReason: e.endReason, activeS: e.survivalTimeS,
      stage: e.assault?.stage, targetTicks: e.control?.targetTicks, ticks: e.control?.ticks, pacing: e.pacing
    })),
    tactics: session.evaluations.map(item => ({
      role: item.role, tactic: item.tactic ?? item.episodes[0]?.tactic,
      uses: item.episodes.map(e => e.control?.tacticUses ?? null), interruptedUses: item.partialEpisode?.control?.tacticUses
    })),
    championMean: session.evaluations[0]?.aggregate?.meanScore, candidateMean: session.evaluations[1]?.aggregate?.meanScore,
    championScores: session.evaluations[0]?.episodes.map((episode) => episode.finalScore) ?? [],
    candidateScores: session.evaluations[1]?.episodes.map((episode) => episode.finalScore) ?? [],
    retained: session.candidateRetained, decision: session.decision,
    baselineMet: session.baselineMet, bestEverScore: session.bestEverScore,
    policyPath: path.join(session.outputDir, "champion-policy.json"),
    resultsPath: path.join(session.outputDir, "episodes.jsonl"),
    summaryPath: path.join(session.outputDir, "latest-session-summary.json"), failure: session.failure,
    nextStep: session.nextStep
  }, null, 2));
  if (session.failed && !dependencies?.keepWindow) process.exitCode = 1;
  return session;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
