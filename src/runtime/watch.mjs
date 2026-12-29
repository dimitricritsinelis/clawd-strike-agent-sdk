// A visible play session outlives each short CLI invocation. Keep Playwright's
// private browser pipe in one local process; never expose a debug or TCP port.
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { createInterface } from "node:readline";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureFreshRun, gotoAgentRuntime, isDead, monitorWindow, readState } from "./browser.mjs";

const endpoint = key => process.platform === "win32"
  ? `\\\\.\\pipe\\clawd-${key}`
  : `/tmp/clawd-${key}/window.sock`;

function descriptor(config) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(config.playSession)) throw new Error("Invalid play session.");
  return path.join(config.outputDir, "sessions", `window-${config.playSession}.json`);
}

async function readWindow(config, stop) {
  try {
    const record = JSON.parse(await readFile(descriptor(config), "utf8"));
    if (record.closed && stop) return null;
    if (record.closed) throw new Error("The game window was closed. Start a new session to play again.");
    if (!/^[0-9a-f-]{36}$/.test(record.key)) throw new Error("Invalid window descriptor.");
    return record.key;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

async function openWindow(config) {
  const child = fork(fileURLToPath(import.meta.url), [], {
    detached: true, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"]
  });
  try {
    const ready = new Promise((resolve, reject) => {
      child.once("message", message => message.error ? reject(new Error(message.error)) : resolve(message.key));
      child.once("error", reject);
      child.once("exit", () => reject(new Error("The local window helper exited before startup.")));
    });
    child.send(config);
    return await ready;
  } finally {
    if (child.connected) child.disconnect();
    child.unref();
  }
}

export async function runInWindow(config, stop = false) {
  const existing = await readWindow(config, stop);
  if (!existing && stop) return console.log("No game window is running for this session.");
  const key = existing ?? await openWindow(config);
  const connection = createConnection(endpoint(key));
  try {
    try {
      await once(connection, "connect");
    } catch (error) {
      if (error.code === "ECONNREFUSED" || error.code === "ENOENT") {
        throw new Error("The game window helper is no longer running. Start a new session to play again.");
      }
      throw error;
    }
    const lines = createInterface({ input: connection });
    connection.write(JSON.stringify({ config, stop }) + "\n");
    for await (const line of lines) {
      const message = JSON.parse(line);
      if (message.error) throw new Error(message.error);
      if (message.log !== undefined) console.log(message.log);
      if (message.done) {
        if (message.failed) process.exitCode = 1;
        return;
      }
    }
    throw new Error("Game window disconnected.");
  } finally {
    connection.destroy();
  }
}

async function host(first) {
  const key = randomUUID();
  const address = endpoint(key);
  const file = descriptor(first);
  const directory = process.platform === "win32" ? null : path.dirname(address);
  const { main } = await import("../../examples/self-improving-runner.mjs");
  const { launchWithSetup } = await import("../../play.mjs");
  let resources, active, deadline, shuttingDown, closedByPlayer = false;
  const cancellation = new AbortController();
  const server = createServer(socket => {
    socket.on("error", () => socket.destroy());
    const input = createInterface({ input: socket });
    input.once("line", line => handle(socket, line).catch(error => {
      socket.end(JSON.stringify({ error: error.message }) + "\n");
    }));
  });
  const shutdown = () => {
    shuttingDown ??= (async () => {
      clearTimeout(deadline);
      // Retire the endpoint immediately. Chromium can take several seconds
      // to finish releasing GPU resources after it starts closing.
      server.close();
      const closing = resources?.browser.close().catch(() => {});
      if (closedByPlayer) await writeFile(file, JSON.stringify({ closed: true }), { mode: 0o600 });
      else await unlink(file).catch(() => {});
      if (directory) await rmdir(directory).catch(() => {});
      await closing;
    })();
    return shuttingDown;
  };
  const stop = () => {
    cancellation.abort();
    if (!active) void shutdown();
  };
  async function handle(socket, line) {
    const { config, stop: close } = JSON.parse(line);
    if (config.playSession !== first.playSession || config.outputDir !== first.outputDir || config.baseUrl !== first.baseUrl) {
      throw new Error("This window belongs to a different session or game.");
    }
    if (close) {
      closedByPlayer = true;
      stop();
      await active;
      await shutdown();
      socket.end(JSON.stringify({ done: true, log: "Game window stopped." }) + "\n");
      return;
    }
    if (shuttingDown || active) throw new Error("This game window is busy or closing.");
    if (config.agentName !== first.agentName) throw new Error("Resume with the original public callsign.");
    clearTimeout(deadline);
    const log = message => { if (!socket.destroyed) socket.write(JSON.stringify({ log: message }) + "\n"); };
    const onDisconnect = () => { closedByPlayer = true; stop(); };
    socket.once("close", onDisconnect);
    const reuse = !!resources;
    log(`${reuse ? "Resuming" : "Playing as"} ${config.agentName} on ${config.baseUrl} (session ${config.playSession}).`);
    let result, entered = false;
    try {
      active = main(config, {
        log, keepWindow: true, signal: cancellation.signal,
        launchBrowser: async options => {
          if (!resources) {
            resources = await launchWithSetup(options, log);
            resources.page.once("close", () => {
              if (!shuttingDown) { closedByPlayer = true; stop(); }
            });
          }
          return resources;
        },
        gotoAgentRuntime: async (page, options) => {
          entered = true;
          if (reuse) {
            if (new URL(page.url()).origin !== new URL(first.baseUrl).origin || !isDead(await readState(page))) {
              throw new Error("The saved window has left the game's results screen.");
            }
            return ensureFreshRun(page, options);
          }
          const state = await gotoAgentRuntime(page, options);
          await monitorWindow(page);
          return state;
        }
      });
      result = await active;
    } finally {
      active = undefined;
      socket.off("close", onDisconnect);
      const budget = result?.playBudget;
      if (!resources || !budget?.attemptsLeft || budget.deadlineMs <= Date.now()
        || result.stopReason === "stopped" || socket.destroyed || closedByPlayer
        || (result.failed && (entered || result.stopReason !== "startup_failure"))) {
        await shutdown();
      } else {
        deadline = setTimeout(shutdown, budget.deadlineMs - Date.now());
        log("The same game window is waiting for your next command.");
      }
    }
    socket.end(JSON.stringify({ done: true, failed: result.failed }) + "\n");
  }

  await mkdir(path.dirname(file), { recursive: true });
  if (directory) await mkdir(directory, { mode: 0o700 });
  try {
    server.listen(address);
    await once(server, "listening");
    await writeFile(file, JSON.stringify({ key }), { mode: 0o600, flag: "wx" });
  } catch (error) {
    server.close();
    if (directory) await rmdir(directory).catch(() => {});
    throw error;
  }
  deadline = setTimeout(shutdown, 30_000);
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  process.send({ key });
}

if (process.send && process.argv[1] === fileURLToPath(import.meta.url)) {
  process.once("message", config => host(config).catch(error => {
    process.send?.({ error: error.message });
    process.exitCode = 1;
  }));
}
