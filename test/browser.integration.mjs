// Adapter contract fixture, not game performance evidence. Owns an ephemeral server.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { launchBrowser, gotoAgentRuntime, readState, ensureFreshRun, waitForRuntimeReady, waitForRespawn } from "../src/runtime/browser.mjs";
import { runPolicyEpisodes } from "../src/runtime/episode-runner.mjs";
import { createVisibleTargetController } from "../src/policies/visible-target.mjs";

const html = `<!doctype html><button data-testid="play-again" hidden>Retry</button><script>
let alive, began, held, yaw, shots;
const retry = document.querySelector('button');
function reset() { alive=true; began=performance.now(); held={}; yaw=8; shots=0; retry.hidden=true; }
reset(); retry.onclick=reset;
window.agent_observe=()=>JSON.stringify({apiVersion:1,contract:'public-agent-v1',mode:'runtime',runtimeReady:true,
  profileId:'sdk-adapter-fixture',tuningId:'fixture-v1',health:alive?100:0,
  gameplay:{alive,gameOverVisible:!alive},ammo:{mag:30-shots,reserve:120,reloading:false},
  perception:{visibleTargets:alive?[{id:'visible-fixture',yawOffsetDeg:yaw,pitchOffsetDeg:0}]:[],movementBlocked:false},
  score:{current:shots>0?10:0,lastRun:shots>0?10:0},
  sharedChampion:!alive&&performance.now()-began>950?{score:10,holderName:"Fixture"}:null,
  lastRunSummary:alive?null:{finalScore:shots>0?10:0,kills:shots>0?1:0,shotsHit:shots>0?1:0,shotsFired:shots,survivalTimeS:0.7,deathCause:'fixture-timer'}});
window.agent_apply_action=(action)=>{held=action; yaw-=action.lookYawDelta||0;};
Object.defineProperty(window, 'render_game_to_text', { get() { throw new Error('Debug reader accessed'); } });
window.advanceTime=()=>{throw new Error('Normal loop must never advanceTime');};
setInterval(()=>{ if(alive&&held.fire) shots=Math.min(30,shots+1); if(alive&&performance.now()-began>700){alive=false;retry.hidden=false;} },20);
</script>`;

for (const headless of [true, false]) {
  test(`public adapter startup, two deaths and retry (${headless ? "headless" : "headed"})`, async (t) => {
    const server = createServer((_request, response) => { response.writeHead(200, { "Content-Type": "text/html" }); response.end(html); });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const baseUrl = `http://127.0.0.1:${server.address().port}/`;
    const { browser, context, page } = await launchBrowser({ headless });
    t.after(async () => { await context.close(); await browser.close(); });
    await gotoAgentRuntime(page, { baseUrl, agentName: "Fixture" });
    const result = await runPolicyEpisodes({ page, controller: createVisibleTargetController(),
      policyEntry: { id: "adapter-fixture", label: "fixture" }, targetEpisodes: 2, stepMs: 125,
      maxStepsPerEpisode: 80, deadlineMs: Date.now() + 10_000 });
    assert.equal(result.status, "completed", result.error);
    assert.equal(result.episodes.length, 2);
    assert.ok(result.episodes.every((episode) => episode.kills === 1));
    for (const { control } of result.episodes) {
      assert.ok(control.hz > 0);
      assert.equal(control.visibleTicks + control.hiddenTicks, control.ticks);
      assert.equal(control.targetTicks, control.ticks);
      assert.ok(control.fireTicks > 0);
    }
    await ensureFreshRun(page, { deadlineMs: Date.now() + 2000 });
    assert.equal((await readState(page)).gameplay.alive, true);
    // Remove a required public capability; compatibility must fail explicitly.
    await page.evaluate(() => {
      const read = window.agent_observe;
      window.agent_observe = () => { const state = JSON.parse(read()); delete state.perception; return JSON.stringify(state); };
    });
    const incompatible = await runPolicyEpisodes({ page, controller: createVisibleTargetController(),
      policyEntry: { id: "fixture" }, targetEpisodes: 1, deadlineMs: Date.now() + 2000 });
    assert.equal(incompatible.status, "contract_mismatch");
    assert.match(incompatible.error, /perception/);

    // Missing public API must not cause fallback to the debug reader.
    await page.evaluate(() => { delete window.agent_observe; });
    for (const read of [readState, waitForRuntimeReady, waitForRespawn]) {
      await assert.rejects(read(page, { timeoutMs: 50 }), { code: "contract_mismatch", message: /agent_observe/ });
    }
  });
}

test("the starter command hands off after one life, tries the edit next, sees a delayed record and honors the cap", async t => {
  const output = await mkdtemp(path.join(os.tmpdir(), "clawd-play-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(html);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const args = [fileURLToPath(new URL("../play.mjs", import.meta.url)), "--url", `http://127.0.0.1:${server.address().port}`,
    "--session", "test", "--name", "Fixture", "--headless"];
  const env = { ...process.env, OUTPUT_DIR: output, ATTEMPT_BUDGET: "2", TIME_BUDGET_MINUTES: "20" };
  delete env.BATCH_EPISODES;
  delete env.MAX_STEPS_PER_EPISODE;
  const run = (...extra) => promisify(execFile)(process.execPath, [...args, ...extra], { env, cwd: output, timeout: 30000 });
  const first = await run();
  assert.match(first.stdout, /"status":"playing"/);
  const session = JSON.parse(await readFile(path.join(output, "latest-session-summary.json"), "utf8"));
  assert.equal(session.config.headless, true);
  assert.equal(session.config.batchEpisodes, 2);
  assert.equal(session.config.maxStepsPerEpisode * session.config.stepMs, 20 * 60_000);
  assert.equal(session.observedRecord.holderName, "Fixture");
  assert.equal(session.playBudget.attemptsLeft, 1);
  assert.equal(session.completedAttempts, 1);
  const custom = path.join(output, "my-agent.mjs");
  await writeFile(custom, `export function createController() {
    return {
      tactic: "Fire on contact",
      nextAction(observation, timing) {
        timing.markTactic();
        return { fire: true };
      }
    };
  }`);
  const second = await run("--policy", custom);
  assert.match(second.stdout, /"policy":"trial"/);
  assert.doesNotMatch(second.stdout, /"policy":"champion"/);
  const comparison = JSON.parse(await readFile(path.join(output, "latest-session-summary.json"), "utf8"));
  assert.equal(comparison.playBudget.attemptsLeft, 0);
  assert.equal(comparison.playBudget.completedAttempts, 2);
  assert.equal(comparison.evaluations[1].tactic, "Fire on contact");
  assert.ok(comparison.evaluations[1].episodes[0].control.tacticUses > 0);
  assert.equal(comparison.candidateRetained, false);
  const repeat = await run();
  assert.match(repeat.stdout, /"completedAttempts": 2/);
  assert.match(repeat.stdout, /"attemptsThisInvocation": 0/);
  assert.doesNotMatch(repeat.stdout, /"status":"playing"/);
});

test("smoke accepts a confirmed assault clock finish with health remaining and retries", async t => {
  const output = await mkdtemp(path.join(os.tmpdir(), "clawd-assault-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  const assaultFixture = html.replace("</script>", `
    const observe = window.agent_observe;
    window.agent_observe = () => {
      const state = JSON.parse(observe());
      state.assault = { remainingS: alive ? 100 : 0, stage: alive ? 1 : 5, enemiesAlive: 9, callRemainingS: 0 };
      state.health = 65;
      if (!alive) Object.assign(state.lastRunSummary, { endReason: "time-up", survivalTimeS: 120 });
      return JSON.stringify(state);
    };
  </script>`);
  const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(assaultFixture);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const script = fileURLToPath(new URL("../examples/no-context-smoke.mjs", import.meta.url));
  const env = { ...process.env, SMOKE_OUTPUT_DIR: output, HEADLESS: "true", REQUIRED_RUNS: "1",
    BASE_URL: `http://127.0.0.1:${server.address().port}/` };
  delete env.REQUIRED_DEATHS;
  await promisify(execFile)(process.execPath, [script], { env, timeout: 30000 });
  const summary = JSON.parse(await readFile(path.join(output, "summary.json"), "utf8"));
  assert.equal(summary.passed, true);
  assert.equal(summary.runsCompleted, 1);
  assert.equal(summary.timeUpsObserved, 1);
  assert.equal(summary.deathsObserved, 0);
  assert.equal(summary.respawnsObserved, 1);
  assert.equal(JSON.parse(await readFile(path.join(output, "episodes.jsonl"), "utf8")).endReason, "time-up");
});

test("visible CLI session reuses the original document across separate coaching and policy commands", async t => {
  const output = await mkdtemp(path.join(os.tmpdir(), "clawd-watch-"));
  t.after(() => rm(output, {recursive:true,force:true}));
  let launches = 0;
  const retries = [];
  const server = createServer((request, response) => {
    if (request.url.startsWith("/?autostart")) launches++;
    if (request.url.startsWith("/retry")) retries.push(request.url);
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(html.replace("reset(); retry.onclick=reset;", `
      let n = 0;
      retry.onclick = () => {
        fetch('/retry/' + (++n) + '/' + document.hasFocus());
        reset();
      };
      reset();
    `));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const args = [fileURLToPath(new URL("../play.mjs", import.meta.url)), "--url", `http://127.0.0.1:${server.address().port}`,
    "--session", "watch", "--name", "Fixture"];
  const env = { ...process.env, OUTPUT_DIR: output, ATTEMPT_BUDGET: "4", BATCH_EPISODES: "2", TIME_BUDGET_MINUTES: "2", HEADLESS: "false" };
  const run = (...extra) => promisify(execFile)(process.execPath, [...args, ...extra], { env, cwd: output, timeout: 30000 });
  t.after(() => run("--stop").catch(() => {}));
  const first = await run("--coach");
  assert.match(first.stdout, /"stopReason": "coaching"/);
  const policy = path.join(output, "next.mjs");
  await writeFile(policy, "export function createController() {return { nextAction() {return {fire:true};} };}");
  const second = await run("--policy", policy);
  assert.match(second.stdout, /"completedAttempts": 4/);
  assert.equal(launches, 1);
  assert.deepEqual(retries.map(url => url.split("/")[2]), ["1","2","3"]);
  const again = await run();
  assert.match(again.stdout, /"attemptsThisInvocation": 0/);
  assert.equal(launches, 1);
});

test("a moved, minimized game retries without moving, restoring or taking focus", async t => {
  const { monitorWindow } = await import("../src/runtime/browser.mjs");
  const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(html);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { browser, context, page } = await launchBrowser({ headless: false, viewport: { width: 880, height: 520 } });
  t.after(() => browser.close());
  const cdp = await context.newCDPSession(page);
  const { windowId } = await cdp.send("Browser.getWindowForTarget");
  const setBounds = bounds => cdp.send("Browser.setWindowBounds", { windowId, bounds });
  const bounds = async () => (await cdp.send("Browser.getWindowBounds", { windowId })).bounds;
  await setBounds({ left: 133, top: 131, width: 850, height: 550 });
  const moved = await bounds();
  await page.addInitScript(() => {
    window.addEventListener("clawd:agent-minimized", event => {
      document.title = event.detail ? "Sleeping display" : "Showing display";
    });
  });
  await gotoAgentRuntime(page, { baseUrl: `http://127.0.0.1:${server.address().port}`, agentName: "Moved" });
  await monitorWindow(page);
  await setBounds({ windowState: "minimized" });
  // Some virtual desktops do not provide a window manager.
  if ((await bounds()).windowState !== "minimized") return t.skip("Window manager does not support minimization");
  await page.waitForFunction(() => document.title === "Sleeping display", undefined, {polling: 50, timeout: 5000});
  await page.waitForFunction(() => !JSON.parse(window.agent_observe()).gameplay.alive, undefined, {polling: 50, timeout: 5000});
  await ensureFreshRun(page, { deadlineMs: Date.now() + 5000 });
  assert.equal((await bounds()).windowState, "minimized");
  assert.equal(await page.evaluate(() => document.hasFocus()), false);
  const sample = {};
  await readState(page, sample);
  assert.equal(sample.minimized, true);
  await setBounds({ windowState: "normal" });
  await page.waitForFunction(() => document.title === "Showing display", undefined, {polling:50, timeout:5000});
  assert.deepEqual(await bounds(), moved);
});

test("stopping a watch session during play leaves no active lock or surprise relaunch", async t => {
  const output = await mkdtemp(path.join(os.tmpdir(), "clawd-stop-"));
  t.after(() => rm(output, {recursive:true,force:true}));
  const server = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(html.replace("began>700","began>60000"));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const args = [fileURLToPath(new URL("../play.mjs", import.meta.url)), "--url", `http://127.0.0.1:${server.address().port}`,
    "--session", "stop", "--name", "Fixture"];
  const env = { ...process.env, OUTPUT_DIR: output, HEADLESS:"false", TIME_BUDGET_MINUTES:"2" };
  const run = (...extra) => promisify(execFile)(process.execPath, [...args, ...extra], { env, cwd: output, timeout:30000 });
  t.after(() => run("--stop").catch(() => {}));
  const playing = run();
  const ready = new Promise((resolve, reject) => {
    playing.child.stdout.on("data", chunk => { if (chunk.toString().includes('"status":"playing"')) resolve(); });
    playing.then(() => reject(new Error("Window exited before play.")), reject);
  });
  await ready;
  await assert.rejects(run(), /busy or closing/);
  const stopped = await run("--stop");
  assert.match(stopped.stdout, /Game window stopped/);
  assert.match((await playing).stdout, /"stopReason": "stopped"/);
  await assert.rejects(readFile(path.join(output, ".run.lock")), {code:"ENOENT"});
  await assert.rejects(run(), /window was closed/);
});

test("an idle session retires its window at the original deadline without a second command", async t => {
  const output = await mkdtemp(path.join(os.tmpdir(), "clawd-idle-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  const server = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(html);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const args = [fileURLToPath(new URL("../play.mjs", import.meta.url)), "--url", `http://127.0.0.1:${server.address().port}`,
    "--session", "idle"];
  const env = { ...process.env, OUTPUT_DIR: output, HEADLESS: "false", TIME_BUDGET_MINUTES: "0.15" };
  const invoke = (...extra) => promisify(execFile)(process.execPath, [...args, ...extra], { env, cwd: output, timeout: 20000 });
  t.after(() => invoke("--stop").catch(() => {}));
  const first = await invoke("--coach");
  assert.match(first.stdout, /"stopReason": "coaching"/);
  const file = path.join(output, "sessions", "window-idle.json");
  const {playBudget} = JSON.parse(await readFile(path.join(output, "latest-session-summary.json"), "utf8"));
  assert.ok(await readFile(file, "utf8"));
  await new Promise(resolve => setTimeout(resolve, Math.max(0, playBudget.deadlineMs - Date.now() + 1200)));
  await assert.rejects(readFile(file), {code:"ENOENT"});
});
