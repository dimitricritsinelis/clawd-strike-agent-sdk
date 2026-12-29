// Node-only entry point for a fresh checkout. No global pnpm, Playwright or API keys.
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import { launchBrowser } from "./src/runtime/browser.mjs";

const help = `node play.mjs --url <game-origin> [--session <id>] [--name <callsign>] [--headless] [--stop] [--coach] [--policy <file.mjs>]
Pass --coach to stop after each life for advice. Use --policy to try a separate controller.
Use the same session ID after an edit to share the 15-attempt / 20-minute limit.
Override ATTEMPT_BUDGET, TIME_BUDGET_MINUTES or BATCH_EPISODES before starting.
Use --stop with the same URL and session to close a game window.
Use a new session for a new request. Existing scores and accepted code persist.`;

export function parsePlayOptions(args) {
  const { values } = parseArgs({ args, options: {
    url: { type: "string" }, session: { type: "string" }, name: { type: "string" },
    stop: { type: "boolean" }, coach: { type: "boolean" }, policy: { type: "string" },
    headless: { type: "boolean" }, help: { type: "boolean", short: "h" }
  } });
  if (values.help) return values;
  const url = URL.canParse(values.url) ? new URL(values.url) : null;
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password
      || url.href !== url.origin + "/") {
    throw new Error("Pass --url with the game origin only (HTTP or HTTPS, no credentials, path or query).");
  }
  if (values.stop && !values.session) throw new Error("--stop needs the original --session.");
  const session = values.session ?? randomUUID();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(session)) throw new Error("Invalid --session. Use 1-64 letters, digits, underscores or dashes.");
  if (values.name !== undefined && (!/^[A-Za-z0-9 ._'-]{1,15}$/.test(values.name) || !/[A-Za-z0-9]/.test(values.name))) {
    throw new Error("Use a short public callsign such as Scout7 (up to 15 characters).");
  }
  return { ...values, session, url: url.href };
}

function install(cmd, args, deadlineMs) {
  const timeout = deadlineMs - Date.now();
  if (timeout <= 0) throw Object.assign(new Error("Setup budget exhausted."), { code: "budget_exhausted" });
  // Only fixed, local commands reach the shell on Windows. Never pass game or user input.
  const result = spawnSync(cmd, args, { stdio: "inherit", timeout, shell: process.platform === "win32" && cmd === "npm" });
  if (result.error?.code === "ETIMEDOUT") throw Object.assign(new Error("Setup budget exhausted."), { code: "budget_exhausted" });
  if (result.status !== 0) throw new Error(`Setup failed. Check network access and retry ${cmd} ${args.join(" ")}`);
}

// Use existing Chrome or Playwright browsers first. Never install system packages or ask for sudo.
export async function launchWithSetup(options, log = console.log) {
  const pkg = JSON.parse(await readFile("package.json", "utf8"));
  const local = await readFile("node_modules/playwright/package.json", "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!local || JSON.parse(local).version !== pkg.devDependencies.playwright) {
    log("Setting up local Playwright…");
    install("npm", ["install", "--include=dev", "--ignore-scripts", "--no-save", "--no-package-lock", "--no-audit", "--no-fund"], options.deadlineMs);
  }
  try {
    return await launchBrowser(options);
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist") || options.signal.aborted) throw error;
    log("Installing Chromium for Playwright…");
    install(process.execPath, ["node_modules/playwright/cli.js", "install", "chromium"], options.deadlineMs);
    return launchBrowser(options);
  }
}

async function play() {
  const options = parsePlayOptions(process.argv.slice(2));
  if (options.help) return console.log(help);
  process.chdir(fileURLToPath(new URL(".", import.meta.url)));
  process.env.BASE_URL = options.url;
  if (options.name) process.env.AGENT_NAME = options.name;
  if (options.headless) process.env.HEADLESS = "true";
  else process.env.HEADLESS ??= String(process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY);
  process.env.BATCH_EPISODES ??= "2";
  const { resolveLearningRunConfig } = await import("./src/runtime/config.mjs");
  const { main } = await import("./examples/self-improving-runner.mjs");
  const config = await resolveLearningRunConfig();
  config.playSession = options.session;
  config.coach = options.coach ?? false;
  config.policyPath = options.policy;
  if (config.timeBudgetMinutes <= 0) throw new Error("Set a positive TIME_BUDGET_MINUTES for play sessions.");
  // A high-scoring run can outlive the five-minute diagnostic timeout. The
  // shared wall clock still ends play, even if the player is alive.
  if (!process.env.MAX_STEPS_PER_EPISODE) {
    config.maxStepsPerEpisode = Math.ceil(config.timeBudgetMinutes * 60_000 / config.stepMs);
  }
  if (!config.headless || options.stop) {
    const { runInWindow } = await import("./src/runtime/watch.mjs");
    return runInWindow(config, options.stop);
  }
  console.log(`Playing as ${config.agentName} on ${config.baseUrl} (session ${config.playSession}).`);
  await main(config, { launchBrowser: launchWithSetup });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  play().catch(error => {
    console.error(error.message, "\n" + help);
    process.exitCode = 1;
  });
}
