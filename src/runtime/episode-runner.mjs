import { ASSAULT_DURATION_S } from "./contract.mjs";
import { applyAction, releaseInputs, clickPlayAgainIfVisible, isDead, isRuntimeReady, readState, validatePublicObservation, compatibilityError, delay } from "./browser.mjs";
import { sanitizeEpisodeTiming, sanitizeEpisodeTimings } from "../learn/run-validation.mjs";

export function createEpisodeRecord(policyEntry, episodeIndex, observation, controllerTelemetry = null) {
  const summary = observation?.lastRunSummary ?? {};
  const score = summary.finalScore ?? observation?.score?.lastRun;
  // Only legacy wave games can omit the finish reason. A partial assault
  // must never inherit the previous result while the browser is restarting.
  const endReason = observation.assault ? summary.endReason : summary.endReason ?? "death";
  if (endReason !== "time-up" && endReason !== "death") {
    throw compatibilityError("Invalid public run endReason.");
  }
  if (observation.assault && (observation.gameplay?.gameOverVisible !== true || observation.gameplay?.alive !== false
    || observation.score?.lastRun !== summary.finalScore || summary.survivalTimeS > ASSAULT_DURATION_S)) {
    throw compatibilityError("Missing or inconsistent assault result.");
  }
  if (endReason === "time-up" && (summary.survivalTimeS !== ASSAULT_DURATION_S
    || observation.assault?.remainingS !== 0)) {
    throw compatibilityError("The game must confirm a complete assault before time-up counts.");
  }
  if (!Number.isFinite(score) || score < 0
    || ["survivalTimeS", "kills", "shotsFired", "shotsHit"].some((key) => !Number.isFinite(summary[key]) || summary[key] < 0)
    || summary.shotsHit > summary.shotsFired) {
    throw compatibilityError("Completed run has missing or invalid score/combat summary metrics.");
  }
  const bestScore = Number(summary.bestScore ?? observation?.score?.best ?? 0);
  const finalScore = Number(summary.finalScore ?? observation?.score?.lastRun ?? 0);
  const survivalTimeS = Number(summary.survivalTimeS ?? 0);
  const telemetry = controllerTelemetry && typeof controllerTelemetry === "object"
    ? {
        ...controllerTelemetry,
        timeToFirstDamageS: sanitizeEpisodeTiming(controllerTelemetry.timeToFirstDamageS, survivalTimeS),
        timeToFirstHitS: sanitizeEpisodeTiming(controllerTelemetry.timeToFirstHitS, survivalTimeS),
        timeToFirstKillS: sanitizeEpisodeTiming(controllerTelemetry.timeToFirstKillS, survivalTimeS)
      }
    : null;

  return sanitizeEpisodeTimings({
    valid: true,
    completed: true,
    status: "completed",
    policyIdentity: policyEntry.policyIdentity ?? policyEntry.codeHash ?? policyEntry.id,
    candidateId: policyEntry.id,
    candidateLabel: policyEntry.label,
    parentId: policyEntry.parentId ?? null,
    learningPhase: policyEntry.learningPhase ?? null,
    policyFamily: policyEntry.policy?.family ?? null,
    recordedAt: new Date().toISOString(),
    episodeIndex,
    finalScore,
    bestScore,
    survivalTimeS,
    kills: Number(summary.kills ?? 0),
    headshots: Number(summary.headshots ?? 0),
    shotsFired: Number(summary.shotsFired ?? 0),
    shotsHit: Number(summary.shotsHit ?? 0),
    accuracy: Number.isFinite(summary.accuracy) ? summary.accuracy
      : summary.shotsFired > 0 ? Math.round(1000 * summary.shotsHit / summary.shotsFired) / 10 : 0,
    sharedChampion: observation.sharedChampion ?? null,
    hitPositive: Number(summary.shotsHit ?? 0) > 0,
    killPositive: Number(summary.kills ?? 0) > 0,
    timeToFirstDamageS: sanitizeEpisodeTiming(telemetry?.timeToFirstDamageS, survivalTimeS),
    timeToFirstHitS: sanitizeEpisodeTiming(telemetry?.timeToFirstHitS, survivalTimeS),
    timeToFirstKillS: sanitizeEpisodeTiming(telemetry?.timeToFirstKillS, survivalTimeS),
    endReason,
    deathCause: endReason === "death" ? summary.deathCause ?? "unknown" : null,
    assault: publicAssault(observation),
    lastRun: observation?.score?.lastRun ?? null,
    localBestImproved: finalScore > 0 && finalScore >= bestScore,
    controllerTelemetry: telemetry
  });
}

export function publicExecutionIdentity(observation) {
  return {
    apiVersion: observation.apiVersion,
    contract: observation.contract,
    ...(observation.assault ? { mode: "assault" } : {}),
    profile: observation.profile ?? observation.gameplay?.profile ?? null,
    tuning: observation.tuning ?? observation.gameplay?.tuning ?? null,
    profileId: observation.profileId ?? null,
    tuningId: observation.tuningId ?? null,
    gameRevision: observation.gameRevision ?? observation.buildId ?? null
  };
}

function publicAssault({ assault }) {
  if (!assault) return null;
  const { remainingS, stage, enemiesAlive, callRemainingS } = assault;
  return { remainingS, stage, enemiesAlive, callRemainingS };
}

// The public event history is a sliding window. Count each ID once, including
// the last observation at the finish. Timings use the game's active clock.
function trackPacing() {
  let lastEventId = -1, kills = 0, firstRemainingMs;
  const clock = { wallMs: 0, gameMs: 0, maxDriftMs: 0, staleTicks: 0 };
  const stats = {
    firstTargetS: null, firstKillS: null, thirdKillS: null,
    callerTicks: 0, callsStarted: 0, callsInterrupted: 0, callsCompleted: 0
  };
  return {
    stats, clock,
    observe(observation, elapsedMs) {
      // Anchor both clocks at first control, excluding browser startup. A
      // throttled timer can catch up in bursts even when total time agrees.
      const remainingMs = Math.round(observation.assault.remainingS * 1000);
      if (firstRemainingMs === undefined) firstRemainingMs = remainingMs;
      else if (!isDead(observation) && firstRemainingMs - remainingMs <= clock.gameMs) clock.staleTicks++;
      clock.wallMs = elapsedMs;
      clock.gameMs = firstRemainingMs - remainingMs;
      clock.maxDriftMs = Math.max(clock.maxDriftMs, Math.abs(clock.wallMs - clock.gameMs));
      const activeS = Number((ASSAULT_DURATION_S - observation.assault.remainingS).toFixed(2));
      if (observation.perception.visibleTargets.length) stats.firstTargetS ??= activeS;
      if (observation.perception.visibleTargets.some(target => target.callingBackup)) stats.callerTicks++;
      const events = observation.feedback?.recentEvents;
      if (!Array.isArray(events)) return;
      for (const event of events) {
        if (!Number.isInteger(event?.id) || event.id <= lastEventId) continue;
        lastEventId = event.id;
        switch (event.type) {
          case "kill":
            kills++;
            if (kills === 1) stats.firstKillS = activeS;
            if (kills === 3) stats.thirdKillS = activeS;
            break;
          case "backup-started": stats.callsStarted++; break;
          case "backup-interrupted": stats.callsInterrupted++; break;
          case "backup-completed": stats.callsCompleted++; break;
        }
      }
    }
  };
}

// Keep only bounded, documented public evidence, never the entire browser state.
function publicFrame(observation, action, elapsedMs, tacticUsed = null) {
  return {
    elapsedMs,
    tacticUsed,
    assault: publicAssault(observation),
    health: observation.health,
    ammo: observation.ammo,
    score: observation.score?.current,
    alive: observation.gameplay?.alive,
    perception: {
      movementBlocked: observation.perception.movementBlocked,
      visibleTargets: observation.perception.visibleTargets.slice(0, 16).map(({ id, yawOffsetDeg, pitchOffsetDeg, callingBackup }) =>
        ({ id, yawOffsetDeg, pitchOffsetDeg, ...(callingBackup ? { callingBackup: true } : {}) }))
    },
    recentEvents: (Array.isArray(observation.feedback?.recentEvents) ? observation.feedback.recentEvents : [])
      .slice(-12).filter((event) => event && typeof event === "object")
      .map(({ id, type, amount, direction }) => ({ id, type, amount, direction })),
    action
  };
}

// Spectator updates never block gameplay, including if a browser is closing.
async function showTactic(callback, uses) {
  try { await callback({ uses }); }
  catch { /* Display only. The episode log retains the exact count. */ }
}

// Count every decision, including those that fall out of the bounded death history.
// A gap of at least two periods means a scheduled control tick was missed.
function recordControlTick(control, observation, action, visibility, gapMs, elapsedMs, stepMs) {
  control.ticks++;
  if (observation.perception.movementBlocked) control.blockedTicks++;
  if (observation.perception.visibleTargets.length) control.targetTicks++;
  if (action.fire) control.fireTicks++;
  if (visibility === "visible") control.visibleTicks++;
  if (visibility === "hidden") control.hiddenTicks++;
  if (gapMs === null) return;
  if (gapMs >= 2 * stepMs) control.stalls++;
  control.maxGapMs = Math.max(control.maxGapMs ?? 0, gapMs);
  if (elapsedMs > 0) control.hz = Number(((control.ticks - 1) * 1000 / elapsedMs).toFixed(2));
}

export async function runPolicyEpisodes(options) {
  const {
    page, controller, policyEntry, targetEpisodes, stepMs = 125,
    maxStepsPerEpisode = 2400,
    episodeTimeoutMs = maxStepsPerEpisode * stepMs,
    startupTimeoutMs = 20_000,
    deadlineMs = Infinity,
    signal,
    onEpisodeRecorded, onProgress, onTactic,
    adapter = { readState, applyAction, releaseInputs, clickPlayAgainIfVisible },
    clock = { now: Date.now, sleep: delay }
  } = options;
  if (!controller || typeof controller.nextAction !== "function") throw new Error("runPolicyEpisodes requires nextAction().");
  if (!Number.isInteger(targetEpisodes) || targetEpisodes < 1 || !Number.isFinite(stepMs) || stepMs <= 0
    || !Number.isFinite(episodeTimeoutMs) || episodeTimeoutMs <= 0) throw new Error("Invalid episode count or timing budget.");
  const episodes = [];
  let status = "completed", error = null, started = false, executionIdentity = null;
  let episodeStartedAt = null, transitionStartedAt = clock.now(), nextTickAt = clock.now(), lastActionAt = null;
  let tail = [], lastObservation = null, control = null, nextReportMs = 0;
  let lastTacticUses, nextTacticReportMs, pacing;
  const stopped = () => signal?.aborted ? "stopped" : clock.now() >= deadlineMs ? "budget_exhausted" : null;
  const pause = async () => {
    const waitMs = Math.max(0, Math.min(stepMs, nextTickAt - clock.now(), deadlineMs - clock.now()));
    if (waitMs > 0) await clock.sleep(waitMs);
  };
  try {
    if (stopped()) status = stopped();
    else await adapter.releaseInputs(page);
    while (episodes.length < targetEpisodes && status === "completed") {
      if (stopped()) { status = stopped(); break; }
      const sample = {};
      const observation = await adapter.readState(page, sample);
      lastObservation = observation;
      if (!isRuntimeReady(observation)) {
        await adapter.releaseInputs(page);
        if (started) { status = "runtime_error"; error = "Game left runtime during an active episode."; break; }
        if (clock.now() - transitionStartedAt >= startupTimeoutMs) { status = "startup_failure"; error = "Timed out waiting for a living runtime."; break; }
      } else {
        validatePublicObservation(observation);
        const identity = publicExecutionIdentity(observation);
        executionIdentity ??= identity;
        if (JSON.stringify(identity) !== JSON.stringify(executionIdentity)) {
          status = "contract_mismatch"; error = "Public game profile/tuning identity changed during the batch."; break;
        }
        if (isDead(observation)) {
          const finishedAt = clock.now();
          await adapter.releaseInputs(page);
          if (started) {
            pacing?.observe(observation, finishedAt - episodeStartedAt);
            tail.push(publicFrame(observation, null, finishedAt - episodeStartedAt));
            tail = tail.slice(-40);
            const record = {
              ...createEpisodeRecord(policyEntry, episodes.length + 1, observation, controller.getTelemetry?.()),
              executionIdentity, control, pacing: pacing?.stats ?? null,
              observationActionTail: tail
            };
            episodes.push(record);
            if (onEpisodeRecorded) await onEpisodeRecorded(record);
            started = false;
            episodeStartedAt = null;
            tail = [];
            transitionStartedAt = clock.now();
            if (episodes.length >= targetEpisodes) break;
          }
          if (stopped()) { status = stopped(); break; }
          if (clock.now() - transitionStartedAt >= startupTimeoutMs) { status = "startup_failure"; error = "Timed out waiting for retry/respawn."; break; }
          await adapter.clickPlayAgainIfVisible(page, { timeoutMs: Math.min(startupTimeoutMs - (clock.now() - transitionStartedAt), deadlineMs - clock.now()) });
        } else {
          const now = clock.now();
          if (!started) {
            controller.resetEpisode?.();
            episodeStartedAt = now;
            pacing = observation.assault ? trackPacing() : null;
            nextReportMs = 0;
            lastTacticUses = undefined;
            nextTacticReportMs = 0;
            lastActionAt = null;
            control = {
              ...(pacing ? { clock: pacing.clock } : {}),
              ticks: 0, blockedTicks: 0, targetTicks: 0, fireTicks: 0,
              tacticUses: controller.tracksTactic === true ? 0 : null,
              visibleTicks: 0, hiddenTicks: 0, minimizedTicks: 0, hz: null, maxGapMs: null, stalls: 0
            };
            started = true;
          }
          if (now - episodeStartedAt >= episodeTimeoutMs) {
            status = "timeout"; error = `Episode exceeded ${episodeTimeoutMs}ms without a completed game result.`; break;
          }
          const elapsedMs = now - episodeStartedAt;
          pacing?.observe(observation, elapsedMs);
          const gapMs = lastActionAt === null ? null : now - lastActionAt;
          // Several branches may signal the same decision. Count it only once.
          let tacticUsed = false;
          const action = controller.nextAction(observation, {
            deltaMs: gapMs ?? stepMs, elapsedMs, markTactic() { tacticUsed = true; }
          });
          if (tacticUsed) control.tacticUses = (control.tacticUses ?? 0) + 1;
          if (sample.minimized) control.minimizedTicks++;
          recordControlTick(control, observation, action, sample.visibility, gapMs, elapsedMs, stepMs);
          lastActionAt = now;
          tail.push(publicFrame(observation, action, elapsedMs, control.tacticUses === null ? null : tacticUsed));
          tail = tail.slice(-40);
          await adapter.applyAction(page, action);
          if (onTactic && lastTacticUses !== control.tacticUses && elapsedMs >= nextTacticReportMs) {
            lastTacticUses = control.tacticUses;
            // Show the first activation immediately, then coalesce frequent updates.
            if (lastTacticUses > 0) nextTacticReportMs = elapsedMs + 1000;
            void showTactic(onTactic, lastTacticUses);
          }
          if (onProgress && elapsedMs >= nextReportMs) {
            onProgress({ elapsedS: Math.floor(elapsedMs / 1000), score: observation.score?.current,
              health: observation.health, recordToBeat: observation.sharedChampion?.score ?? null,
              tacticUses: control.tacticUses, assault: publicAssault(observation),
              pacing: pacing ? { ...pacing.stats } : null });
            nextReportMs = elapsedMs + 15_000;
          }
        }
      }
      // Schedule against elapsed wall time; slow calls never cause a burst of catch-up actions.
      nextTickAt += stepMs;
      if (nextTickAt < clock.now()) nextTickAt = clock.now() + stepMs;
      await pause();
    }
  } catch (caught) {
    status = stopped() ?? caught.code ?? (started ? "runtime_error" : "startup_failure");
    error = caught.message;
  } finally {
    try { await adapter.releaseInputs(page); }
    catch (caught) { if (status === "completed") { status = "runtime_error"; error = `Failed to release held inputs: ${caught.message}`; } }
  }
  return {
    episodes, aggregate: null, status, error, executionIdentity,
    partialEpisode: started ? { completed: false, status, control, pacing: pacing?.stats ?? null,
      assault: lastObservation ? publicAssault(lastObservation) : null, currentScore: lastObservation?.score?.current ?? null, elapsedMs: clock.now() - episodeStartedAt, observationActionTail: tail } : null
  };
}
