import path from "node:path";
import { launchBrowser, gotoAgentRuntime, ensureFreshRun, releaseInputs, attachConsoleRecorder } from "../src/runtime/browser.mjs";
import { runPolicyEpisodes } from "../src/runtime/episode-runner.mjs";
import { resolveSmokeConfig, persistResolvedConfig } from "../src/runtime/config.mjs";
import { createVisibleTargetController } from "../src/policies/visible-target.mjs";
import { ensureLearningLayout, recordEpisode } from "../src/learn/storage.mjs";
import { writeJson } from "../src/utils/fs.mjs";

const config = await resolveSmokeConfig();
// Match the game's CPU-only browser tests while keeping all three screenshots.
const ciSmoke = config.headless && process.env.CI === "true";
if (ciSmoke) config.viewport = { width: 640, height: 400 };
const layout = await ensureLearningLayout(config.outputDir);
await persistResolvedConfig(config.outputDir, config);
const deadlineMs = config.timeBudgetMinutes > 0 ? Date.now() + config.timeBudgetMinutes * 60_000 : Infinity;
const abort = new AbortController();
const stop = () => abort.abort();
process.on("SIGINT", stop); process.on("SIGTERM", stop);
let resources, recorder;
const required = Math.max(config.requiredSmokeRuns, config.requiredSmokeDeaths);
const summary = { config, startedAt: new Date().toISOString(), runsCompleted: 0,
  deathsObserved: 0, timeUpsObserved: 0, respawnsObserved: 0 };
try {
  resources = await launchBrowser({
    headless: config.headless, viewport: config.viewport,
    channel: ciSmoke ? "chromium" : undefined,
    timeoutMs: Math.min(30_000, deadlineMs - Date.now()), deadlineMs, signal: abort.signal
  });
  recorder = attachConsoleRecorder(resources.page);
  await gotoAgentRuntime(resources.page, { ...config, deadlineMs, signal: abort.signal });
  await resources.page.screenshot({ path: path.join(config.outputDir, "runtime-start.png") });
  const result = await runPolicyEpisodes({
    page: resources.page, controller: createVisibleTargetController(),
    policyEntry: { id: "visible-target-smoke", label: "smoke" },
    targetEpisodes: Math.min(required, config.attemptBudget), stepMs: config.stepMs,
    maxStepsPerEpisode: config.smokeMaxSteps, deadlineMs, signal: abort.signal,
    onEpisodeRecorded: async (episode) => {
      await recordEpisode(layout, episode);
      summary.runsCompleted++;
      if (episode.endReason === "time-up") summary.timeUpsObserved++;
      else summary.deathsObserved++;
      summary.respawnsObserved = summary.runsCompleted - 1;
      console.log(JSON.stringify({ endReason: episode.endReason, score: episode.finalScore,
        kills: episode.kills, assault: episode.assault, pacing: episode.pacing, control: episode.control }));
    }
  });
  summary.status = result.status;
  summary.error = result.error;
  summary.partialEpisode = result.partialEpisode;
  if (result.status === "completed") {
    await resources.page.screenshot({ path: path.join(config.outputDir, result.episodes.at(-1).endReason + ".png") });
    await ensureFreshRun(resources.page, { waitMs: config.stepMs, deadlineMs, signal: abort.signal });
    summary.respawnsObserved += 1;
    await resources.page.screenshot({ path: path.join(config.outputDir, "respawn.png") });
  }
  summary.passed = result.status === "completed" && summary.runsCompleted >= required
    && summary.deathsObserved >= config.requiredSmokeDeaths && summary.respawnsObserved >= required;
} catch (error) {
  summary.status = error.code ?? "startup_failure";
  summary.error = error.message;
  summary.passed = false;
} finally {
  if (resources) {
    try { if (!resources.page.isClosed?.()) await releaseInputs(resources.page); }
    catch (error) { summary.passed = false; summary.error ??= error.message; }
    await resources.context.close(); await resources.browser.close();
  }
  process.off("SIGINT", stop); process.off("SIGTERM", stop);
  summary.finishedAt = new Date().toISOString();
  await writeJson(path.join(config.outputDir, "summary.json"), summary);
  await writeJson(path.join(config.outputDir, "console.json"), recorder?.snapshot() ?? []);
}
console.log(JSON.stringify(summary, null, 2));
if (!summary.passed) process.exitCode = 1;
