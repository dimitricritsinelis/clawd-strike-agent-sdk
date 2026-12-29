import path from "node:path";
import {
  ASSAULT_DURATION_S,
  PUBLIC_AGENT_ALLOWED_NAME_REGEX,
  PUBLIC_AGENT_API_VERSION,
  PUBLIC_AGENT_CONTRACT,
  PUBLIC_AGENT_CANONICAL_HOST,
  PUBLIC_AGENT_NAME_MAX_LENGTH,
  PUBLIC_AGENT_STABLE_SELECTORS,
  PUBLIC_AGENT_SUPPORTED_GLOBALS
} from "./contract.mjs";
import { ensureDir } from "../utils/fs.mjs";
import { secondaryDisplay } from "./display.mjs";

export const DEFAULT_AGENT_NAME = "StarterAgent";
export const DEFAULT_VIEWPORT = { width: 1440, height: 900 };

export function sanitizeAgentName(value, fallback = DEFAULT_AGENT_NAME) {
  const raw = typeof value === "string" ? value.trim() : "";
  const cleaned = raw
    .replace(/[^A-Za-z0-9 ._\-']/g, "")
    .slice(0, PUBLIC_AGENT_NAME_MAX_LENGTH)
    .trim();

  if (cleaned.length > 0 && PUBLIC_AGENT_ALLOWED_NAME_REGEX.test(cleaned)) {
    return cleaned;
  }

  return fallback;
}

export function buildRuntimeUrl(baseUrl, options = {}) {
  if (!baseUrl) throw new Error("BASE_URL must explicitly identify the game deployment.");
  const {
    agentName = DEFAULT_AGENT_NAME,
    autostart = "agent",
    extraSearchParams = {}
  } = options;

  const url = new URL(baseUrl);
  url.searchParams.set("autostart", autostart);
  url.searchParams.set("name", sanitizeAgentName(agentName));

  for (const [key, rawValue] of Object.entries(extraSearchParams)) {
    if (rawValue === undefined || rawValue === null || rawValue === false) continue;
    url.searchParams.set(key, String(rawValue));
  }

  return url.toString();
}

export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// A new blank page normally activates Chrome. Create the very first target
// in the background instead, in this SDK process's own isolated context.
// Do not resize, activate or otherwise reposition it again on retries.
async function createGameWindow(browser, context, viewport, timeout) {
  const cdp = await browser.newBrowserCDPSession();
  try {
    const { browserContextIds } = await cdp.send("Target.getBrowserContexts");
    if (browserContextIds.length !== 1) throw new Error("Expected one isolated game context.");
    const work = await secondaryDisplay();
    const width = Math.min(viewport.width, work?.width ?? viewport.width);
    const height = Math.min(viewport.height + 88, work?.height ?? viewport.height + 88);
    const position = work ? {
      left: work.left + Math.floor((work.width - width) / 2),
      top: work.top + Math.floor((work.height - height) / 2)
    } : {};
    const [page] = await Promise.all([
      context.waitForEvent("page", { timeout: timeout() }),
      cdp.send("Target.createTarget", {
        url: "about:blank", browserContextId: browserContextIds[0],
        newWindow: true, background: true, width, height, ...position
      })
    ]);
    // Let the document report actual visibility and focus. Playwright's
    // default focus emulation otherwise masks some minimized states.
    const tab = await context.newCDPSession(page);
    await tab.send("Emulation.setFocusEmulationEnabled", { enabled: false });
    await tab.detach();
    return page;
  } finally {
    await cdp.detach();
  }
}

export async function launchBrowser(options = {}) {
  const { chromium } = await import("playwright");
  const { headless = true, viewport = DEFAULT_VIEWPORT, timeoutMs = 30_000 } = options;
  const deadlineMs = Math.min(options.deadlineMs ?? Infinity, Date.now() + timeoutMs);
  const timeout = () => remainingStartupMs(deadlineMs, options.signal);

  const browser = await chromium
    .launch({ channel: options.channel ?? "chrome", headless, timeout: timeout() })
    .catch(() => chromium.launch({ headless, timeout: timeout() }));

  try {
    remainingStartupMs(deadlineMs, options.signal);
    const context = await browser.newContext({ viewport: headless ? viewport : null });
    const page = headless ? await context.newPage() : await createGameWindow(browser, context, viewport, timeout);
    remainingStartupMs(deadlineMs, options.signal);
    return { browser, context, page };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

export async function launchPersistentBrowser(options = {}) {
  const { chromium } = await import("playwright");
  const {
    headless = true,
    viewport = DEFAULT_VIEWPORT,
    timeoutMs = 30_000,
    userDataDir = path.resolve(process.cwd(), ".agent-profile")
  } = options;

  const deadlineMs = Math.min(options.deadlineMs ?? Infinity, Date.now() + timeoutMs);
  const timeout = () => remainingStartupMs(deadlineMs, options.signal);
  await ensureDir(userDataDir);

  const context = await chromium
    .launchPersistentContext(userDataDir, { channel: "chrome", headless, viewport, timeout: timeout() })
    .catch(() => chromium.launchPersistentContext(userDataDir, { headless, viewport, timeout: timeout() }));

  const page = context.pages()[0] ?? (await context.newPage());
  return { context, page, userDataDir };
}

export function attachConsoleRecorder(page) {
  const events = [];

  const push = (event) => {
    events.push({
      ...event,
      recordedAt: new Date().toISOString()
    });
  };

  page.on("console", (message) => {
    push({
      kind: "console",
      type: message.type(),
      text: message.text(),
      location: message.location()
    });
  });

  page.on("pageerror", (error) => {
    push({
      kind: "pageerror",
      type: "error",
      text: error.message,
      stack: error.stack ?? null
    });
  });

  page.on("requestfailed", (request) => {
    const errorText = request.failure()?.errorText ?? "request failed";
    const aborted = /ERR_ABORTED|NS_BINDING_ABORTED|aborted|cancelled/i.test(errorText);

    push({
      kind: "requestfailed",
      type: aborted ? "warning" : "error",
      text: errorText,
      url: request.url(),
      method: request.method()
    });
  });

  return {
    clear() {
      events.length = 0;
    },
    snapshot() {
      return events.map((event) => ({ ...event }));
    },
    counts() {
      const errorCount = events.filter((event) => event.type === "error" || event.kind === "pageerror").length;
      const warningCount = events.filter((event) => event.type === "warning" || event.type === "warn").length;
      return { errorCount, warningCount, total: events.length };
    }
  };
}

// Keep browser diagnostics separate from the public payload sent to a policy.
export async function readState(page, sample = {}) {
  const { raw, visibility } = await page.evaluate(() => ({
    raw: typeof window.agent_observe === "function" ? window.agent_observe() : null,
    visibility: document.visibilityState
  }));
  sample.visibility = visibility;
  sample.minimized = minimizedPages.has(page);
  if (typeof raw !== "string") throw compatibilityError("Required window.agent_observe() must return a JSON string.");
  let state;
  try { state = JSON.parse(raw); }
  catch { throw compatibilityError("window.agent_observe() returned malformed JSON."); }
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    throw compatibilityError("window.agent_observe() must describe an observation object.");
  }
  return state;
}

// The game publishes a record asynchronously after death. Give a potential
// record a chance to appear before closing the tab. Only read the public board.
export async function observeRecordAfterDeath(page, episode, deadlineMs, signal) {
  const until = Math.min(deadlineMs, Date.now() + 3000);
  let record = episode.sharedChampion ?? null;
  while (episode.finalScore > (record?.score ?? 0) && !signal?.aborted && Date.now() < until) {
    await delay(Math.min(125, until - Date.now()));
    if (signal?.aborted || Date.now() >= until) break;
    const state = await readState(page).catch(() => null);
    if (!state || !isDead(state)) break;
    record = state.sharedChampion ?? record;
  }
  return record;
}

export async function getAgentApiStatus(page) {
  return await page.evaluate(
    (supportedGlobals) => ({
      agentObserve: typeof window.agent_observe === "function",
      renderGameToText: typeof window.render_game_to_text === "function",
      agentApplyAction: typeof window.agent_apply_action === "function",
      advanceTime: typeof window.advanceTime === "function",
      supportedGlobals
    }),
    PUBLIC_AGENT_SUPPORTED_GLOBALS
  );
}

export function isRuntimeReady(state) {
  return state?.mode === "runtime" && state?.runtimeReady === true;
}

export function isDead(state) {
  return state?.gameplay?.alive === false || state?.gameplay?.gameOverVisible === true;
}

async function waitForPublicRuntime(page, timeoutMs, requireAlive) {
  try {
    await page.waitForFunction((alive) => {
      if (typeof window.agent_observe !== "function") return false;
      const raw = window.agent_observe();
      if (typeof raw !== "string") throw new Error("Malformed public observation.");
      const state = JSON.parse(raw);
      return state.mode === "runtime" && state.runtimeReady === true
        && (!alive || (state.gameplay?.alive === true && state.gameplay?.gameOverVisible !== true));
    }, requireAlive, { timeout: timeoutMs, polling: 100 });
  } catch (error) {
    // Distinguish a missing or malformed reader from a valid game still loading.
    await readState(page);
    throw error;
  }
  return readState(page);
}

export function waitForRuntimeReady(page, { timeoutMs = 90_000 } = {}) {
  return waitForPublicRuntime(page, timeoutMs, false);
}

export function waitForRespawn(page, { timeoutMs = 20_000 } = {}) {
  return waitForPublicRuntime(page, timeoutMs, true);
}

function remainingStartupMs(deadlineMs, signal) {
  if (signal?.aborted) throw Object.assign(new Error("Startup stopped."), { code: "stopped" });
  if (Date.now() >= deadlineMs) throw Object.assign(new Error("Startup time budget exhausted."), { code: "budget_exhausted" });
  return Math.max(1, deadlineMs - Date.now());
}

export async function gotoAgentRuntimeViaUi(page, options = {}) {
  const { baseUrl, agentName = DEFAULT_AGENT_NAME, signal } = options;
  if (!baseUrl) throw new Error("BASE_URL must explicitly identify the game deployment.");
  const deadlineMs = Math.min(options.deadlineMs ?? Infinity, Date.now() + (options.timeoutMs ?? 90_000));
  const timeout = () => remainingStartupMs(deadlineMs, signal);
  await page.goto(new URL(baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: timeout() });
  await page.locator(PUBLIC_AGENT_STABLE_SELECTORS.agentMode).click({ timeout: timeout() });
  await page.locator(PUBLIC_AGENT_STABLE_SELECTORS.play).click({ timeout: timeout() });
  const agentNameInput = page.locator(PUBLIC_AGENT_STABLE_SELECTORS.agentName);
  await agentNameInput.fill(sanitizeAgentName(agentName), { timeout: timeout() });
  await agentNameInput.press("Enter", { timeout: timeout() });
  return await waitForRuntimeReady(page, { timeoutMs: timeout() });
}

export async function gotoAgentRuntimeViaUrl(page, options = {}) {
  const { baseUrl, agentName = DEFAULT_AGENT_NAME, extraSearchParams = {}, signal } = options;
  const deadlineMs = Math.min(options.deadlineMs ?? Infinity, Date.now() + (options.timeoutMs ?? 90_000));
  const timeout = () => remainingStartupMs(deadlineMs, signal);
  await page.goto(buildRuntimeUrl(baseUrl, { agentName, extraSearchParams }), {
    waitUntil: "domcontentloaded", timeout: timeout()
  });
  return await waitForRuntimeReady(page, { timeoutMs: timeout() });
}

export async function gotoAgentRuntime(page, options = {}) {
  if (!options.baseUrl) throw new Error("BASE_URL must explicitly identify the game deployment.");
  const deadlineMs = Math.min(options.deadlineMs ?? Infinity, Date.now() + (options.timeoutMs ?? 90_000));
  const abort = () => { void releaseInputs(page).catch(() => {}).finally(() => page.close().catch(() => {})); };
  options.signal?.addEventListener("abort", abort, { once: true });
  try {
    remainingStartupMs(deadlineMs, options.signal);
    let state;
    try {
      state = await gotoAgentRuntimeViaUrl(page, { ...options, deadlineMs, timeoutMs: Math.max(1, deadlineMs - Date.now()) });
    } catch (error) {
      if (error.code === "contract_mismatch" || Date.now() >= deadlineMs || options.signal?.aborted) throw error;
      await releaseInputs(page).catch(() => {});
      state = await gotoAgentRuntimeViaUi(page, { ...options, deadlineMs, timeoutMs: Math.max(1, deadlineMs - Date.now()) });
    }
    validatePublicObservation(state);
    if (!await page.evaluate(() => typeof window.agent_apply_action === "function")) {
      throw compatibilityError("Required window.agent_apply_action is unavailable.");
    }
    return state;
  } catch (error) {
    await releaseInputs(page).catch(() => {});
    if (error.code === "contract_mismatch") throw error;
    error.code = options.signal?.aborted ? "stopped"
      : Date.now() >= (options.deadlineMs ?? Infinity) ? "budget_exhausted" : "startup_failure";
    throw error;
  } finally {
    options.signal?.removeEventListener("abort", abort);
  }
}

export function compatibilityError(message) {
  return Object.assign(new Error(`Public game compatibility error: ${message}`), { code: "contract_mismatch" });
}

export function validatePublicObservation(state) {
  if (state?.apiVersion !== PUBLIC_AGENT_API_VERSION || state?.contract !== PUBLIC_AGENT_CONTRACT) {
    throw compatibilityError(`Expected apiVersion=${PUBLIC_AGENT_API_VERSION} and contract=${PUBLIC_AGENT_CONTRACT}.`);
  }
  if (typeof state.gameplay?.alive !== "boolean") {
    throw compatibilityError("Required gameplay.alive must be a boolean.");
  }
  const perception = state.perception;
  if (!perception || !Array.isArray(perception.visibleTargets) || typeof perception.movementBlocked !== "boolean") {
    throw compatibilityError("Required perception.visibleTargets[] and perception.movementBlocked are missing or invalid. Deploy the coordinated visible-target game contract.");
  }
  if (perception.visibleTargets.some((target) => !target || typeof target.id !== "string"
    || !Number.isFinite(target.yawOffsetDeg) || !Number.isFinite(target.pitchOffsetDeg))) {
    throw compatibilityError("Every visible target requires a string id and finite yawOffsetDeg/pitchOffsetDeg.");
  }
  // Older v1 games have no assault block. Reject malformed clocks before play.
  const assault = state.assault;
  if (assault != null && (!Number.isFinite(assault.remainingS) || assault.remainingS < 0 || assault.remainingS > ASSAULT_DURATION_S
    || !Number.isInteger(assault.stage) || assault.stage < 1 || assault.stage > 5
    || !Number.isInteger(assault.enemiesAlive) || assault.enemiesAlive < 0 || assault.enemiesAlive > 10
    || !Number.isFinite(assault.callRemainingS) || assault.callRemainingS < 0)) {
    throw compatibilityError("Invalid assault clock, stage, population or backup countdown.");
  }
  if (perception.visibleTargets.some(target => target.callingBackup !== undefined && typeof target.callingBackup !== "boolean")) {
    throw compatibilityError("Visible callingBackup flags must be boolean.");
  }
  return state;
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return undefined;
  return Math.max(min, Math.min(max, value));
}

function sanitizeAction(action = {}) {
  return {
    moveX: clamp(action.moveX, -1, 1) ?? 0,
    moveZ: clamp(action.moveZ, -1, 1) ?? 0,
    lookYawDelta: Number.isFinite(action.lookYawDelta) ? Number(action.lookYawDelta) : undefined,
    lookPitchDelta: Number.isFinite(action.lookPitchDelta) ? Number(action.lookPitchDelta) : undefined,
    jump: Boolean(action.jump),
    fire: Boolean(action.fire),
    reload: Boolean(action.reload),
    crouch: Boolean(action.crouch)
  };
}

export async function applyAction(page, action) {
  const nextAction = sanitizeAction(action);

  try {
    await page.evaluate((payload) => {
      if (typeof window.agent_apply_action !== "function") throw new Error("Required window.agent_apply_action is unavailable.");
      window.agent_apply_action(payload);
    }, nextAction);
  } catch (error) {
    if (error.message.includes("window.agent_apply_action is unavailable")) throw compatibilityError(error.message);
    throw error;
  }
}

export async function releaseInputs(page) {
  await applyAction(page, { moveX: 0, moveZ: 0, lookYawDelta: 0, lookPitchDelta: 0, fire: false, reload: false, jump: false, crouch: false });
}

// Explicit deterministic stepping helper; never used by the normal real-time loop.
export async function advance(page, ms = 500) {
  const usedAdvanceTime = await page.evaluate(async (stepMs) => {
    if (typeof window.advanceTime !== "function") return false;
    await window.advanceTime(stepMs);
    return true;
  }, ms);

  if (!usedAdvanceTime) {
    await page.waitForTimeout(ms);
  }

  return usedAdvanceTime;
}

export async function clickPlayAgainIfVisible(page, { timeoutMs = 20_000 } = {}) {
  const button = page.locator(PUBLIC_AGENT_STABLE_SELECTORS.playAgain);
  const visible = await button.isVisible().catch(() => false);
  if (!visible) return false;

  // The regular Playwright mouse path waits for two animation frames and
  // can activate a background window. Use the game's own public control.
  await button.evaluate(element => element.click(), undefined, { timeout: Math.max(1, timeoutMs) });
  return true;
}

export async function ensureFreshRun(page, options = {}) {
  const { waitMs = 125, timeoutTicks = 80, signal } = options;
  const deadlineMs = Math.min(options.deadlineMs ?? Infinity,
    Date.now() + (options.timeoutMs ?? timeoutTicks * waitMs));
  try {
    await releaseInputs(page);
    for (;;) {
      if (signal?.aborted) throw Object.assign(new Error("Retry stopped."), { code: "stopped" });
      if (Date.now() >= deadlineMs) {
        throw Object.assign(new Error("Unable to recover to a fresh living run within the time budget."), {
          code: Date.now() >= (options.deadlineMs ?? Infinity) ? "budget_exhausted" : "startup_failure"
        });
      }
      const state = await readState(page);
      if (isRuntimeReady(state)) {
        validatePublicObservation(state);
        if (!isDead(state) && state.score?.current === 0) return state;
        if (isDead(state)) await clickPlayAgainIfVisible(page, { timeoutMs: deadlineMs - Date.now() });
      }
      await delay(Math.max(0, Math.min(waitMs, deadlineMs - Date.now())));
    }
  } catch (error) {
    if (signal?.aborted) error.code = "stopped";
    else if (Date.now() >= (options.deadlineMs ?? Infinity)) error.code = "budget_exhausted";
    throw error;
  } finally {
    await releaseInputs(page).catch(() => {});
  }
}

export {
  PUBLIC_AGENT_CANONICAL_HOST,
  PUBLIC_AGENT_NAME_MAX_LENGTH,
  PUBLIC_AGENT_STABLE_SELECTORS,
  PUBLIC_AGENT_SUPPORTED_GLOBALS
} from "./contract.mjs";

// Display only. The game never receives source code, local paths or chat text.
export async function showAgentProgress(page, detail) {
  await page.evaluate(payload => {
    window.dispatchEvent(new CustomEvent("clawd:agent-progress", { detail: payload }));
  }, detail);
}

export async function requestedCoaching(page) {
  return page.evaluate(() =>
    document.querySelector('[data-testid="coach-next"]')?.getAttribute("aria-pressed") === "true"
  );
}

const minimizedPages = new WeakSet();
// Minimized Chrome sometimes reports 'visible'. Report native minimization
// only for rendering. Neither the policy nor the game clock reads this flag.
export async function monitorWindow(page) {
  const cdp = await page.context().newCDPSession(page);
  const { windowId } = await cdp.send("Browser.getWindowForTarget");
  let previous, pending = false;
  async function poll() {
    if (pending || page.isClosed()) return;
    pending = true;
    try {
      const result = await cdp.send("Browser.getWindowBounds", { windowId }).catch(() => null);
      const minimized = result?.bounds.windowState === "minimized";
      if (minimized !== previous) {
        await page.evaluate(value => {
          window.dispatchEvent(new CustomEvent("clawd:agent-minimized", { detail: value }));
        }, minimized);
        if (minimized) minimizedPages.add(page);
        else minimizedPages.delete(page);
        previous = minimized;
      }
    } catch { previous = undefined; }
    finally { pending = false; }
  }
  await poll();
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) previous = undefined; });
  const timer = setInterval(poll, 500);
  page.once("close", () => clearInterval(timer));
  return windowId;
}
