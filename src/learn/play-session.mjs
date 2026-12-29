import path from "node:path";
import { readJsonIfExists, writeJson } from "../utils/fs.mjs";

const sessionFile = config => path.join(config.outputDir, "sessions", `play-${config.playSession}.json`);

// One pasted prompt can span several invocations, including time spent editing.
// Called under the runner's output lock. The append-only episode log owns the count.
export async function openPlayBudget(config, startedAt) {
  const id = config.playSession;
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id) || !(config.timeBudgetMinutes > 0)) {
    throw new Error("Play requires a valid session ID and a positive time budget.");
  }
  const file = sessionFile(config);
  const saved = await readJsonIfExists(file, null);
  if (saved && (saved.id !== id || saved.baseUrl !== config.baseUrl
    || !Number.isSafeInteger(saved.attemptBudget) || !Number.isFinite(saved.deadlineMs)
    || !Number.isFinite(saved.startedAtMs))) {
    throw new Error("Invalid session or different game URL. Resume with the original URL and session.");
  }
  const startedAtMs = saved?.startedAtMs ?? Date.parse(startedAt);
  const budget = {
    id, baseUrl: config.baseUrl, startedAtMs,
    attemptBudget: Math.min(config.attemptBudget, saved?.attemptBudget ?? Infinity),
    deadlineMs: Math.min(startedAtMs + config.timeBudgetMinutes * 60_000, saved?.deadlineMs ?? Infinity),
    pending: saved?.pending ?? null
  };
  await writeJson(file, budget);
  return budget;
}

export async function saveRotation(session) {
  const { config, playBudget, completedAttempts, evaluations } = session;
  const [control, trial] = evaluations;
  const waiting = !trial || (session.coachRequested && evaluations.some(e => e.status !== "completed"));
  const pending = waiting && completedAttempts && !session.failed ? {
    id: session.roundId, champion: control.policy.id, trial: trial?.policy.id,
    size: config.batchEpisodes, after: playBudget.previouslyCompleted + completedAttempts
  } : null;
  const { id, baseUrl, startedAtMs, attemptBudget, deadlineMs } = playBudget;
  await writeJson(sessionFile(config), { id, baseUrl, startedAtMs, attemptBudget, deadlineMs, pending });
  playBudget.pending = pending;
}

export function nextStep(session) {
  const budget = session.playBudget;
  if (!budget) return;
  if (session.failed || session.stopReason === "stopped") return "Stop. Report the interruption or failure and preserve the evidence.";
  if (budget.attemptsLeft <= 0 || budget.timeLeftS <= 0 || session.stopReason === "budget_exhausted") {
    return "Stop and report results. The play budget is spent.";
  }
  const resume = `Use the same --session ${budget.id}. The clock is still running.`;
  if (session.coachRequested) {
    return `The player requested coaching. Report the run and wait for their advice in chat. Resume unchanged to continue a comparison, or revise the tactic to start a new test. ${resume}`;
  }
  const source = session.policyChanged && !session.candidateRetained
    ? "Keep the saved champion. Start the next idea from champion-policy.json and preserve user edits."
    : "Build on the saved champion.";
  return `${source} Tell the player what happened, describe a tactic and its expected effect, then try it next. You can replace the entire controller. Continue without waiting for input. ${resume}`;
}
