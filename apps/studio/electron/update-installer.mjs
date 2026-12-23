// In-place update staging and atomic swap helper for Desktop Studio.
//
// Kept free of hard `electron` imports so it can be unit- and integration-tested
// directly under Node/Vitest.

import { execFile, spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, chmod, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { compareVersions } from "./update-check.mjs";

export const MAC_SWAP_SCRIPT = `
set -u
OLD_PID="$1"
TARGET="$2"
STAGED="$3"
STAGE_ROOT="$4"
RELAUNCH="$5"
LOG_FILE="$6"

LOG_DIR="$(dirname "$LOG_FILE")"
mkdir -p "$LOG_DIR" 2>/dev/null || true
exec >>"$LOG_FILE" 2>&1

echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] mac-app swap start pid=$OLD_PID target=$TARGET staged=$STAGED relaunch=$RELAUNCH"

if [ ! -d "$STAGED" ]; then
  echo "ERROR: staged app bundle missing: $STAGED"
  exit 1
fi
if [ ! -e "$TARGET" ]; then
  echo "ERROR: target app bundle missing: $TARGET"
  exit 1
fi

TRIES=0
while kill -0 "$OLD_PID" 2>/dev/null; do
  TRIES=$((TRIES + 1))
  if [ "$TRIES" -ge 150 ]; then
    echo "ERROR: timed out waiting for old pid $OLD_PID to exit"
    exit 1
  fi
  sleep 0.2
done
sleep 0.5

TEMP_NEW="\${TARGET}.new.$$"
BACKUP="\${TARGET}.bak.$$"
rm -rf "$TEMP_NEW" "$BACKUP"

if ! /usr/bin/ditto "$STAGED" "$TEMP_NEW"; then
  echo "ERROR: ditto failed copying staged app to $TEMP_NEW"
  rm -rf "$TEMP_NEW"
  exit 1
fi
/usr/bin/xattr -cr "$TEMP_NEW" 2>/dev/null || true

if ! mv "$TARGET" "$BACKUP"; then
  echo "ERROR: failed moving current app to backup $BACKUP"
  rm -rf "$TEMP_NEW"
  exit 1
fi

if ! mv "$TEMP_NEW" "$TARGET"; then
  echo "ERROR: failed moving new app into place; rolling back"
  mv "$BACKUP" "$TARGET" || echo "CRITICAL: rollback failed from $BACKUP to $TARGET"
  rm -rf "$TEMP_NEW"
  exit 1
fi

rm -rf "$BACKUP"
rm -rf "$STAGE_ROOT"

if [ "$RELAUNCH" = "1" ]; then
  echo "Relaunching $TARGET"
  /usr/bin/open "$TARGET" || echo "WARN: open failed for $TARGET"
fi

echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] mac-app swap complete"
`;

export const LINUX_APPIMAGE_SWAP_SCRIPT = `
set -u
OLD_PID="$1"
TARGET="$2"
STAGED="$3"
STAGE_ROOT="$4"
RELAUNCH="$5"
LOG_FILE="$6"

LOG_DIR="$(dirname "$LOG_FILE")"
mkdir -p "$LOG_DIR" 2>/dev/null || true
exec >>"$LOG_FILE" 2>&1

echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] linux-appimage swap start pid=$OLD_PID target=$TARGET staged=$STAGED relaunch=$RELAUNCH"

if [ ! -f "$STAGED" ]; then
  echo "ERROR: staged AppImage missing: $STAGED"
  exit 1
fi
if [ ! -e "$TARGET" ]; then
  echo "ERROR: target AppImage missing: $TARGET"
  exit 1
fi

TRIES=0
while kill -0 "$OLD_PID" 2>/dev/null; do
  TRIES=$((TRIES + 1))
  if [ "$TRIES" -ge 150 ]; then
    echo "ERROR: timed out waiting for old pid $OLD_PID to exit"
    exit 1
  fi
  sleep 0.2
done
sleep 0.5

TEMP_NEW="\${TARGET}.new.$$"
BACKUP="\${TARGET}.bak.$$"
rm -f "$TEMP_NEW" "$BACKUP"

if ! cp -p "$STAGED" "$TEMP_NEW" || ! chmod 755 "$TEMP_NEW"; then
  echo "ERROR: failed staging AppImage copy to $TEMP_NEW"
  rm -f "$TEMP_NEW"
  exit 1
fi

if ! mv "$TARGET" "$BACKUP"; then
  echo "ERROR: failed moving current AppImage to backup $BACKUP"
  rm -f "$TEMP_NEW"
  exit 1
fi

if ! mv "$TEMP_NEW" "$TARGET"; then
  echo "ERROR: failed moving new AppImage into place; rolling back"
  mv "$BACKUP" "$TARGET" || echo "CRITICAL: rollback failed from $BACKUP to $TARGET"
  rm -f "$TEMP_NEW"
  exit 1
fi

rm -f "$BACKUP"
rm -rf "$STAGE_ROOT"

if [ "$RELAUNCH" = "1" ]; then
  echo "Relaunching $TARGET"
  nohup "$TARGET" >/dev/null 2>&1 &
fi

echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] linux-appimage swap complete"
`;

/**
 * Resolve the owning `.app` bundle path from a packaged macOS executable path.
 * Returns `null` for dev runs, mounted DMGs (`/Volumes/`), or AppTranslocation copies.
 * @param {string | null | undefined} execPath
 * @returns {string | null}
 */
export function resolveMacAppBundlePath(execPath) {
  const raw = typeof execPath === "string" ? execPath.trim() : "";
  if (!raw) return null;
  const match = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(raw);
  if (!match?.[1]) return null;
  const bundlePath = match[1];
  if (
    bundlePath.startsWith("/Volumes/") ||
    bundlePath.includes("/AppTranslocation/")
  ) {
    return null;
  }
  return bundlePath;
}

/**
 * Detect whether the currently running copy can be updated in place without elevation.
 * @param {{
 *   platform: string,
 *   isPackaged: boolean,
 *   execPath?: string,
 *   appImagePath?: string,
 * }} env
 * @returns {Promise<{
 *   supported: boolean,
 *   kind: "mac-app" | "linux-appimage" | null,
 *   targetPath: string | null,
 * }>}
 */
export async function detectInPlaceTarget(env) {
  if (!env?.isPackaged) {
    return { supported: false, kind: null, targetPath: null };
  }
  if (env.platform === "darwin") {
    const targetPath = resolveMacAppBundlePath(env.execPath);
    if (!targetPath) {
      return { supported: false, kind: null, targetPath: null };
    }
    try {
      await access(targetPath, constants.W_OK);
      await access(path.dirname(targetPath), constants.W_OK);
      return { supported: true, kind: "mac-app", targetPath };
    } catch {
      return { supported: false, kind: null, targetPath: null };
    }
  }
  if (env.platform === "linux") {
    const targetPath =
      typeof env.appImagePath === "string" ? env.appImagePath.trim() : "";
    if (!targetPath) {
      return { supported: false, kind: null, targetPath: null };
    }
    try {
      const info = await stat(targetPath);
      if (!info.isFile()) {
        return { supported: false, kind: null, targetPath: null };
      }
      await access(targetPath, constants.W_OK);
      await access(path.dirname(targetPath), constants.W_OK);
      return { supported: true, kind: "linux-appimage", targetPath };
    } catch {
      return { supported: false, kind: null, targetPath: null };
    }
  }
  return { supported: false, kind: null, targetPath: null };
}

/**
 * @param {typeof execFile} execFileImpl
 * @param {string} file
 * @param {string[]} args
 * @returns {Promise<{ stdout: string, stderr: string }>}
 */
function runExecFile(execFileImpl, file, args) {
  return new Promise((resolve, reject) => {
    execFileImpl(file, args, (err, stdout, stderr) => {
      if (err) reject(err);
      else
        resolve({
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
        });
    });
  });
}

/**
 * Read `CFBundleShortVersionString` from a macOS `.app/Contents/Info.plist`.
 * Uses `plutil` first and falls back to XML regex parsing.
 * @param {string} infoPlistPath
 * @param {{ execFileImpl?: typeof execFile }} [options]
 * @returns {Promise<string | null>}
 */
export async function readMacBundleShortVersion(
  infoPlistPath,
  { execFileImpl = execFile } = {},
) {
  try {
    const { stdout } = await runExecFile(execFileImpl, "/usr/bin/plutil", [
      "-extract",
      "CFBundleShortVersionString",
      "raw",
      infoPlistPath,
    ]);
    const trimmed = stdout.trim();
    if (trimmed) return trimmed;
  } catch {
    // Fall back to direct XML read
  }
  try {
    const raw = await readFile(infoPlistPath, "utf8");
    const match =
      /<key>\s*CFBundleShortVersionString\s*<\/key>\s*<string>\s*([^<]+?)\s*<\/string>/.exec(
        raw,
      );
    return match?.[1]?.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Extract and verify a macOS `.zip` update archive inside `stageDir`.
 * @param {{
 *   zipPath: string,
 *   stageDir: string,
 *   expectedVersion?: string | null,
 *   execFileImpl?: typeof execFile,
 * }} params
 * @returns {Promise<{ stagedPath: string }>}
 */
export async function stageMacZipUpdate({
  zipPath,
  stageDir,
  expectedVersion,
  execFileImpl = execFile,
}) {
  const extractedDir = path.join(stageDir, "extracted");
  await rm(extractedDir, { recursive: true, force: true });
  await mkdir(extractedDir, { recursive: true });
  await runExecFile(execFileImpl, "/usr/bin/ditto", [
    "-xk",
    zipPath,
    extractedDir,
  ]);

  const entries = await readdir(extractedDir, { withFileTypes: true });
  const apps = entries
    .filter(
      (entry) =>
        entry.isDirectory() &&
        entry.name !== "__MACOSX" &&
        entry.name.endsWith(".app"),
    )
    .map((entry) => entry.name);
  const pickedName = apps.includes("Blog Studio.app")
    ? "Blog Studio.app"
    : apps.length === 1
      ? apps[0]
      : null;
  if (!pickedName) {
    throw new Error("更新包中未找到唯一的 .app 应用目录");
  }

  const stagedApp = path.join(extractedDir, pickedName);
  const infoPlistPath = path.join(stagedApp, "Contents", "Info.plist");
  const macOsDir = path.join(stagedApp, "Contents", "MacOS");
  const [plistInfo, macOsInfo] = await Promise.all([
    stat(infoPlistPath),
    stat(macOsDir),
  ]);
  if (!plistInfo.isFile() || !macOsInfo.isDirectory()) {
    throw new Error("更新包内的 .app 结构不完整");
  }

  if (expectedVersion) {
    const bundleVersion = await readMacBundleShortVersion(infoPlistPath, {
      execFileImpl,
    });
    if (bundleVersion && compareVersions(bundleVersion, expectedVersion) !== 0) {
      throw new Error(
        `更新包版本不匹配（期望 ${expectedVersion}，实际 ${bundleVersion}）`,
      );
    }
  }

  await runExecFile(execFileImpl, "/usr/bin/xattr", ["-cr", stagedApp]).catch(
    () => {},
  );
  await runExecFile(execFileImpl, "/usr/bin/codesign", [
    "--verify",
    "--deep",
    "--strict",
    stagedApp,
  ]);
  await rm(zipPath, { force: true }).catch(() => {});

  return { stagedPath: stagedApp };
}

/**
 * Mark a downloaded Linux AppImage executable.
 * @param {{ filePath: string }} params
 * @returns {Promise<{ stagedPath: string }>}
 */
export async function stageLinuxAppImageUpdate({ filePath }) {
  await chmod(filePath, 0o755);
  return { stagedPath: filePath };
}

/**
 * Spawn a detached `/bin/sh` helper that waits for `pid` to exit and performs
 * an atomic same-filesystem swap with rollback.
 * @param {{
 *   kind: "mac-app" | "linux-appimage",
 *   pid: number,
 *   targetPath: string,
 *   stagedPath: string,
 *   stageRoot: string,
 *   relaunch: boolean,
 *   logFile: string,
 *   spawnImpl?: typeof spawn,
 * }} params
 */
export function spawnInPlaceSwap({
  kind,
  pid,
  targetPath,
  stagedPath,
  stageRoot,
  relaunch,
  logFile,
  spawnImpl = spawn,
}) {
  const script =
    kind === "mac-app"
      ? MAC_SWAP_SCRIPT
      : kind === "linux-appimage"
        ? LINUX_APPIMAGE_SWAP_SCRIPT
        : null;
  if (!script) {
    throw new Error(`Unsupported in-place update kind: ${String(kind)}`);
  }
  const child = spawnImpl(
    "/bin/sh",
    [
      "-c",
      script,
      "blog-studio-updater",
      String(pid),
      targetPath,
      stagedPath,
      stageRoot,
      relaunch ? "1" : "0",
      logFile,
    ],
    {
      detached: true,
      stdio: "ignore",
    },
  );
  child?.unref?.();
  return child;
}
