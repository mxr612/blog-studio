import { spawn } from "node:child_process";
import { watch } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, "..");
const DEV_URL = "http://127.0.0.1:5173";

const viteBin = path.join(STUDIO_ROOT, "node_modules", ".bin", "vite");
const electronBin = path.join(STUDIO_ROOT, "node_modules", ".bin", "electron");

const vite = spawn(viteBin, ["--host", "127.0.0.1", "--port", "5173"], {
  cwd: STUDIO_ROOT,
  stdio: "inherit",
});

/** @type {import("node:child_process").ChildProcess | null} */
let electron = null;
/** @type {import("node:fs").FSWatcher[]} */
const watchers = [];
/** @type {ReturnType<typeof setTimeout> | null} */
let restartTimer = null;
let restarting = false;
let exiting = false;

function shutdown(code = 0) {
  if (exiting) return;
  exiting = true;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  for (const watcher of watchers) {
    watcher.close();
  }
  watchers.length = 0;
  if (electron && !electron.killed && electron.exitCode === null) {
    electron.kill("SIGTERM");
  }
  if (!vite.killed && vite.exitCode === null) {
    vite.kill("SIGTERM");
  }
  process.exitCode = code;
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => shutdown(0));
}

vite.on("exit", (code) => {
  if (!exiting) shutdown(code ?? 1);
});

async function waitForVite() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(DEV_URL);
      if (res.ok) return true;
    } catch {
      // Wait for dev server
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function launchElectron() {
  if (exiting) return;
  const child = spawn(electronBin, ["."], {
    cwd: STUDIO_ROOT,
    stdio: "inherit",
    env: { ...process.env, STUDIO_DEV_URL: DEV_URL },
  });
  electron = child;
  child.on("exit", (code) => {
    if (restarting || child !== electron || exiting) return;
    shutdown(code ?? 0);
  });
}

function restartElectron() {
  if (exiting || restarting) return;
  restarting = true;
  const prev = electron;
  if (!prev || prev.killed || prev.exitCode !== null) {
    restarting = false;
    launchElectron();
    return;
  }
  prev.once("exit", () => {
    restarting = false;
    if (!exiting) launchElectron();
  });
  prev.kill("SIGTERM");
}

function scheduleRestart() {
  if (exiting) return;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    restartElectron();
  }, 250);
}

function startWatchers() {
  for (const dir of ["electron", "core"]) {
    try {
      const watcher = watch(path.join(STUDIO_ROOT, dir), (_event, filename) => {
        if (filename && !/\.(mjs|cjs|js)$/i.test(String(filename))) return;
        scheduleRestart();
      });
      watchers.push(watcher);
    } catch {
      // Watchers are optional on restricted filesystems
    }
  }
}

const ready = await waitForVite();
if (!ready) {
  console.error("Timed out waiting for Vite dev server at", DEV_URL);
  shutdown(1);
} else if (!exiting) {
  launchElectron();
  startWatchers();
}
