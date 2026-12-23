// GitHub Release update checker for Desktop Studio.
//
// Pure helpers (version compare, asset pick, checksum parse) are exported for
// tests; `createUpdateController` wires them to network/fs/shell side effects
// injected by main.mjs so this file stays free of a hard `electron` import.

import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { chmod, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";

export const UPDATE_REPO = "mxr612/blog-studio";
export const LATEST_RELEASE_API = `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`;
export const RELEASES_PAGE = `https://github.com/${UPDATE_REPO}/releases/latest`;

/** @param {string} raw */
export function parseVersion(raw) {
  const m = String(raw ?? "")
    .trim()
    .replace(/^v/i, "")
    .match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ?? "",
  };
}

/**
 * Semver-ish compare. Returns >0 if a is newer than b.
 * A release without prerelease suffix outranks the same version with one.
 */
export function compareVersions(a, b) {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb) return 0;
  for (const key of /** @type {const} */ (["major", "minor", "patch"])) {
    if (va[key] !== vb[key]) return va[key] - vb[key];
  }
  if (va.pre === vb.pre) return 0;
  if (!va.pre) return 1;
  if (!vb.pre) return -1;
  return va.pre < vb.pre ? -1 : 1;
}

/**
 * Pick the release asset matching how this copy of the app was installed.
 * Asset names follow electron-builder's artifactName config in package.json.
 *
 * @param {{ name: string }[]} assets
 * @param {{ platform: string, arch: string, appImage?: boolean, portable?: boolean, inPlaceSupported?: boolean }} env
 */
export function pickReleaseAsset(assets, env) {
  const list = Array.isArray(assets) ? assets : [];
  const lower = (s) => String(s ?? "").toLowerCase();
  const find = (...suffixes) => {
    for (const suffix of suffixes) {
      const hit = list.find((a) => lower(a.name).endsWith(lower(suffix)));
      if (hit) return hit;
    }
    return null;
  };
  const arch = env.arch === "arm64" ? "arm64" : "x64";
  if (env.platform === "darwin") {
    return env.inPlaceSupported
      ? find(`-${arch}.zip`, `-${arch}.dmg`)
      : find(`-${arch}.dmg`, `-${arch}.zip`);
  }
  if (env.platform === "win32") {
    return env.portable
      ? find("-x64-portable.exe", "-x64-setup.exe")
      : find("-x64-setup.exe", "-x64-portable.exe");
  }
  if (env.platform === "linux") {
    const appImage = find(
      arch === "arm64" ? "-arm64.AppImage" : "-x86_64.AppImage",
    );
    const deb = find(arch === "arm64" ? "-arm64.deb" : "-amd64.deb");
    return env.appImage ? appImage ?? deb : deb ?? appImage;
  }
  return null;
}

/** Parse `sha256sum` style output into a name → hex map. */
export function parseChecksums(text) {
  /** @type {Map<string, string>} */
  const map = new Map();
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const m = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
    if (m) map.set(path.basename(m[2].trim()), m[1].toLowerCase());
  }
  return map;
}

/**
 * GitHub's asset download names replace spaces with dots
 * ("Blog Studio-2.1.0-x64.dmg" → "Blog.Studio-2.1.0-x64.dmg"), while
 * SHA256SUMS.txt may use either form.
 */
function lookupChecksum(map, name) {
  const norm = (s) => s.replace(/ /g, ".");
  if (map.has(name)) return map.get(name);
  for (const [key, hex] of map) {
    if (norm(key) === norm(name)) return hex;
  }
  return null;
}

/** Strip anything that could escape the downloads dir. */
export function safeFileName(name) {
  const base = path.basename(String(name ?? "")).replace(/[\\/:*?"<>|]/g, "_");
  return base && base !== "." && base !== ".." ? base : "blog-studio-update";
}

/**
 * @typedef {{
 *   status: "idle" | "checking" | "up-to-date" | "available" | "downloading" | "staging" | "ready" | "downloaded" | "error",
 *   currentVersion: string,
 *   latestVersion: string | null,
 *   releaseName: string | null,
 *   releaseNotes: string | null,
 *   releaseUrl: string,
 *   publishedAt: string | null,
 *   asset: { name: string, size: number } | null,
 *   progress: { received: number, total: number } | null,
 *   filePath: string | null,
 *   canAutoInstall: boolean,
 *   background: boolean,
 *   error: string | null,
 *   checkedAt: string | null,
 * }} UpdateState
 */

/**
 * @param {{
 *   currentVersion: string,
 *   platform: string,
 *   arch: string,
 *   appImage?: boolean,
 *   portable?: boolean,
 *   inPlaceSupported?: boolean,
 *   resolveInPlaceTarget?: () => Promise<{ supported: boolean, kind: "mac-app" | "linux-appimage" | null, targetPath: string | null }>,
 *   updatesDir?: () => string,
 *   stageUpdate?: (params: { kind: "mac-app" | "linux-appimage", filePath: string, stageDir: string, expectedVersion: string }) => Promise<{ stagedPath: string }>,
 *   spawnSwap?: (params: { kind: "mac-app" | "linux-appimage", targetPath: string, stagedPath: string, stageRoot: string, relaunch: boolean, logFile: string }) => void,
 *   quitApp?: () => void,
 *   autoDownload?: boolean,
 *   fetch: typeof fetch,
 *   downloadsDir: () => string,
 *   openPath: (p: string) => Promise<string>,
 *   showItemInFolder: (p: string) => void,
 *   broadcast: (state: UpdateState) => void,
 * }} deps
 */
export function createUpdateController(deps) {
  /** @type {UpdateState} */
  let state = {
    status: "idle",
    currentVersion: deps.currentVersion,
    latestVersion: null,
    releaseName: null,
    releaseNotes: null,
    releaseUrl: RELEASES_PAGE,
    publishedAt: null,
    asset: null,
    progress: null,
    filePath: null,
    canAutoInstall: false,
    background: false,
    error: null,
    checkedAt: null,
  };
  /** @type {{ name: string, size: number, url: string } | null} */
  let assetDownload = null;
  /** @type {string | null} */
  let checksumsUrl = null;
  /** @type {Promise<UpdateState> | null} */
  let inflightCheck = null;
  /** @type {AbortController | null} */
  let downloadAbort = null;
  /** @type {{ supported: boolean, kind: "mac-app" | "linux-appimage" | null, targetPath: string | null }} */
  let resolvedTarget = {
    supported: Boolean(deps.inPlaceSupported),
    kind: null,
    targetPath: null,
  };
  /** @type {{ version: string, kind: "mac-app" | "linux-appimage", targetPath: string, stagedPath: string, stageRoot: string } | null} */
  let stagedInfo = null;
  /** @type {"silent" | "relaunch"} */
  let pendingQuitAction = "silent";
  let swapSpawned = false;

  const set = (patch) => {
    state = { ...state, ...patch };
    deps.broadcast(state);
    return state;
  };

  async function resolveTarget() {
    if (typeof deps.resolveInPlaceTarget === "function") {
      try {
        const res = await deps.resolveInPlaceTarget();
        resolvedTarget = res?.supported
          ? res
          : { supported: false, kind: null, targetPath: null };
      } catch {
        resolvedTarget = { supported: false, kind: null, targetPath: null };
      }
      return resolvedTarget;
    }
    resolvedTarget = {
      supported: Boolean(deps.inPlaceSupported),
      kind: deps.inPlaceSupported
        ? deps.platform === "darwin"
          ? "mac-app"
          : deps.platform === "linux"
            ? "linux-appimage"
            : null
        : null,
      targetPath: null,
    };
    return resolvedTarget;
  }

  function isAssetAutoInstallable(assetName, target) {
    if (!target?.supported || !target.kind) return false;
    const lower = String(assetName ?? "").toLowerCase();
    if (target.kind === "mac-app") return lower.endsWith(".zip");
    if (target.kind === "linux-appimage") return lower.endsWith(".appimage");
    return false;
  }

  async function cleanupStaleStageDirs(keepDirName = null) {
    if (typeof deps.updatesDir !== "function") return;
    const root = deps.updatesDir();
    let entries;
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch {
      return;
    }
    await Promise.all(
      entries
        .filter(
          (entry) =>
            entry.isDirectory() &&
            entry.name.startsWith("v") &&
            entry.name !== keepDirName,
        )
        .map((entry) =>
          rm(path.join(root, entry.name), { recursive: true, force: true }).catch(
            () => {},
          ),
        ),
    );
  }

  /** @param {{ background?: boolean }} [options] */
  async function runCheck({ background = false } = {}) {
    if (state.status === "downloading" || state.status === "staging") {
      if (!background && state.background) {
        return set({ background: false });
      }
      return state;
    }
    const target = await resolveTarget();
    if (!background) {
      set({ status: "checking", background: false, error: null });
    }
    try {
      const res = await deps.fetch(LATEST_RELEASE_API, {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "BlogStudio-UpdateCheck",
        },
      });
      if (!res.ok) {
        throw new Error(`GitHub 返回 ${res.status}`);
      }
      const release = await res.json();
      const latest = String(release?.tag_name ?? "").replace(/^v/i, "");
      if (!parseVersion(latest)) {
        throw new Error("无法解析最新版本号");
      }
      const assets = Array.isArray(release.assets) ? release.assets : [];
      const picked = pickReleaseAsset(assets, {
        ...deps,
        inPlaceSupported: target.supported,
      });
      const canAutoInstall =
        Boolean(picked) &&
        isAssetAutoInstallable(picked.name, target) &&
        typeof deps.stageUpdate === "function" &&
        typeof deps.updatesDir === "function";
      assetDownload = picked
        ? {
            name: picked.name,
            size: Number(picked.size) || 0,
            url: picked.browser_download_url,
          }
        : null;
      checksumsUrl =
        assets.find((a) => a?.name === "SHA256SUMS.txt")?.browser_download_url ??
        null;
      const newer = compareVersions(latest, deps.currentVersion) > 0;
      if (!newer) {
        stagedInfo = null;
        await cleanupStaleStageDirs(null);
        return set({
          status: "up-to-date",
          latestVersion: latest,
          releaseName: release.name || `v${latest}`,
          releaseNotes: typeof release.body === "string" ? release.body : null,
          releaseUrl: release.html_url || RELEASES_PAGE,
          publishedAt: release.published_at ?? null,
          asset: assetDownload
            ? { name: assetDownload.name, size: assetDownload.size }
            : null,
          progress: null,
          filePath: null,
          canAutoInstall,
          background: false,
          error: null,
          checkedAt: new Date().toISOString(),
        });
      }

      if (
        state.status === "ready" &&
        stagedInfo &&
        stagedInfo.version === latest
      ) {
        try {
          await stat(stagedInfo.stagedPath);
          return set({
            status: "ready",
            latestVersion: latest,
            releaseName: release.name || `v${latest}`,
            releaseNotes: typeof release.body === "string" ? release.body : null,
            releaseUrl: release.html_url || RELEASES_PAGE,
            publishedAt: release.published_at ?? null,
            asset: assetDownload
              ? { name: assetDownload.name, size: assetDownload.size }
              : null,
            canAutoInstall: true,
            background: false,
            error: null,
            checkedAt: new Date().toISOString(),
          });
        } catch {
          stagedInfo = null;
        }
      }

      const sameAsDownloaded =
        state.status === "downloaded" && state.latestVersion === latest;
      const nextState = set({
        status: sameAsDownloaded ? "downloaded" : "available",
        latestVersion: latest,
        releaseName: release.name || `v${latest}`,
        releaseNotes: typeof release.body === "string" ? release.body : null,
        releaseUrl: release.html_url || RELEASES_PAGE,
        publishedAt: release.published_at ?? null,
        asset: assetDownload
          ? { name: assetDownload.name, size: assetDownload.size }
          : null,
        progress: sameAsDownloaded ? state.progress : null,
        filePath: sameAsDownloaded ? state.filePath : null,
        canAutoInstall,
        background,
        error: null,
        checkedAt: new Date().toISOString(),
      });

      const autoDownloadEnabled =
        deps.autoDownload !== false &&
        canAutoInstall &&
        typeof deps.stageUpdate === "function" &&
        typeof deps.spawnSwap === "function";
      if (!sameAsDownloaded && autoDownloadEnabled) {
        try {
          return await download({ background });
        } catch {
          if (background) {
            return state;
          }
          return state;
        }
      }
      return nextState;
    } catch (err) {
      if (background) {
        return set({
          status: "idle",
          background: false,
          error: null,
          checkedAt: new Date().toISOString(),
        });
      }
      return set({
        status: "error",
        background: false,
        error: err instanceof Error ? err.message : String(err),
        checkedAt: new Date().toISOString(),
      });
    }
  }

  /** @param {{ background?: boolean }} [options] */
  function check(options = {}) {
    if (!inflightCheck) {
      inflightCheck = runCheck(options).finally(() => {
        inflightCheck = null;
      });
    } else if (!options.background && state.background) {
      set({ background: false });
    }
    return inflightCheck;
  }

  async function fetchExpectedChecksum(name) {
    if (!checksumsUrl) return null;
    try {
      const res = await deps.fetch(checksumsUrl);
      if (!res.ok) return null;
      return lookupChecksum(parseChecksums(await res.text()), name);
    } catch {
      return null;
    }
  }

  async function reveal(filePath) {
    const lower = filePath.toLowerCase();
    // Installers/images open directly; portable binaries are just revealed.
    if (
      lower.endsWith(".dmg") ||
      lower.endsWith("-setup.exe") ||
      lower.endsWith(".deb")
    ) {
      const err = await deps.openPath(filePath);
      if (!err) return;
    }
    deps.showItemInFolder(filePath);
  }

  /** @param {{ background?: boolean }} [options] */
  async function download({ background = false } = {}) {
    if (state.status === "downloading" || state.status === "staging") {
      if (!background && state.background) {
        set({ background: false });
      }
      return state;
    }
    if (
      state.status === "ready" &&
      stagedInfo &&
      stagedInfo.version === state.latestVersion
    ) {
      try {
        await stat(stagedInfo.stagedPath);
        if (!background && state.background) {
          set({ background: false });
        }
        return state;
      } catch {
        stagedInfo = null;
      }
    }
    if (state.status === "downloaded" && state.filePath) {
      try {
        await stat(state.filePath);
        await reveal(state.filePath);
        return state;
      } catch {
        // File vanished; fall through and fetch again.
      }
    }
    if (!assetDownload) {
      if (!state.latestVersion) await check({ background });
      if (!assetDownload) {
        throw new Error("当前平台没有可用的安装包，请前往发布页手动下载");
      }
    }

    const asset = assetDownload;
    const useInPlace =
      state.canAutoInstall &&
      resolvedTarget.supported &&
      Boolean(resolvedTarget.kind) &&
      typeof deps.updatesDir === "function" &&
      typeof deps.stageUpdate === "function";

    if (useInPlace && resolvedTarget.kind) {
      const versionTag = `v${safeFileName(state.latestVersion ?? "update")}`;
      const stageDir = path.join(deps.updatesDir(), versionTag);
      await cleanupStaleStageDirs(versionTag);
      await rm(stageDir, { recursive: true, force: true });
      await mkdir(stageDir, { recursive: true });
      const finalPath = path.join(stageDir, safeFileName(asset.name));
      const partPath = `${finalPath}.part`;
      downloadAbort = new AbortController();
      set({
        status: "downloading",
        background,
        progress: { received: 0, total: asset.size },
        error: null,
        filePath: null,
      });
      try {
        const expected = await fetchExpectedChecksum(asset.name);
        if (!expected) {
          throw new Error("缺少 SHA256SUMS.txt 校验值，已取消自动更新");
        }
        const res = await deps.fetch(asset.url, {
          signal: downloadAbort.signal,
        });
        if (!res.ok || !res.body) {
          throw new Error(`下载失败（HTTP ${res.status}）`);
        }
        const total = Number(res.headers.get("content-length")) || asset.size;
        const hash = createHash("sha256");
        const out = createWriteStream(partPath);
        let received = 0;
        let lastEmit = 0;
        try {
          const reader = res.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            hash.update(value);
            received += value.byteLength;
            if (!out.write(value)) {
              await new Promise((resolve) => out.once("drain", resolve));
            }
            const now = Date.now();
            if (now - lastEmit > 200) {
              lastEmit = now;
              set({ progress: { received, total } });
            }
          }
        } finally {
          await new Promise((resolve, reject) => {
            out.end((err) => (err ? reject(err) : resolve(undefined)));
          });
        }
        const actual = hash.digest("hex");
        if (expected !== actual) {
          throw new Error("安装包校验失败（SHA256 不匹配），已丢弃");
        }
        await rename(partPath, finalPath);
        set({
          status: "staging",
          progress: { received, total: total || received },
          error: null,
        });
        const { stagedPath } = await deps.stageUpdate({
          kind: resolvedTarget.kind,
          filePath: finalPath,
          stageDir,
          expectedVersion: state.latestVersion ?? "",
        });
        stagedInfo = {
          version: state.latestVersion ?? "",
          kind: resolvedTarget.kind,
          targetPath: resolvedTarget.targetPath ?? "",
          stagedPath,
          stageRoot: stageDir,
        };
        pendingQuitAction = "silent";
        swapSpawned = false;
        return set({
          status: "ready",
          canAutoInstall: true,
          background: false,
          progress: { received, total: total || received },
          filePath: null,
          error: null,
        });
      } catch (err) {
        await rm(partPath, { force: true }).catch(() => {});
        await rm(stageDir, { recursive: true, force: true }).catch(() => {});
        const aborted = Boolean(downloadAbort?.signal.aborted);
        if (aborted || background) {
          set({
            status: "available",
            background: false,
            progress: null,
            error: null,
          });
          if (!aborted && background) {
            return state;
          }
          return state;
        }
        set({
          status: "error",
          background: false,
          progress: null,
          error: err instanceof Error ? err.message : String(err),
        });
        throw err;
      } finally {
        downloadAbort = null;
      }
    }

    const dir = deps.downloadsDir();
    await mkdir(dir, { recursive: true });
    const finalPath = path.join(dir, safeFileName(asset.name));
    const partPath = `${finalPath}.part`;
    downloadAbort = new AbortController();
    set({
      status: "downloading",
      background: false,
      progress: { received: 0, total: asset.size },
      error: null,
      filePath: null,
    });
    try {
      const expected = await fetchExpectedChecksum(asset.name);
      const res = await deps.fetch(asset.url, { signal: downloadAbort.signal });
      if (!res.ok || !res.body) {
        throw new Error(`下载失败（HTTP ${res.status}）`);
      }
      const total = Number(res.headers.get("content-length")) || asset.size;
      const hash = createHash("sha256");
      const out = createWriteStream(partPath);
      let received = 0;
      let lastEmit = 0;
      try {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          hash.update(value);
          received += value.byteLength;
          if (!out.write(value)) {
            await new Promise((resolve) => out.once("drain", resolve));
          }
          const now = Date.now();
          if (now - lastEmit > 200) {
            lastEmit = now;
            set({ progress: { received, total } });
          }
        }
      } finally {
        await new Promise((resolve, reject) => {
          out.end((err) => (err ? reject(err) : resolve(undefined)));
        });
      }
      const actual = hash.digest("hex");
      if (expected && expected !== actual) {
        throw new Error("安装包校验失败（SHA256 不匹配），已丢弃");
      }
      await rename(partPath, finalPath);
      if (finalPath.toLowerCase().endsWith(".appimage")) {
        await chmod(finalPath, 0o755).catch(() => {});
      }
      set({
        status: "downloaded",
        background: false,
        progress: { received, total: total || received },
        filePath: finalPath,
      });
      await reveal(finalPath);
      return state;
    } catch (err) {
      await rm(partPath, { force: true }).catch(() => {});
      const aborted = downloadAbort?.signal.aborted;
      set({
        status: aborted ? "available" : "error",
        background: false,
        progress: null,
        error: aborted ? null : err instanceof Error ? err.message : String(err),
      });
      if (!aborted) throw err;
      return state;
    } finally {
      downloadAbort = null;
    }
  }

  async function installAndRestart() {
    if (state.status !== "ready" || !stagedInfo) {
      throw new Error("更新尚未准备就绪");
    }
    try {
      await stat(stagedInfo.stagedPath);
      if (typeof deps.resolveInPlaceTarget === "function") {
        const freshTarget = await deps.resolveInPlaceTarget();
        if (!freshTarget?.supported || !freshTarget.targetPath) {
          throw new Error("当前安装目录不可写，请前往发布页手动更新");
        }
        stagedInfo = {
          ...stagedInfo,
          targetPath: freshTarget.targetPath,
        };
      }
    } catch (err) {
      stagedInfo = null;
      set({
        status: "error",
        background: false,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
    pendingQuitAction = "relaunch";
    deps.quitApp?.();
    return state;
  }

  function applyOnQuit() {
    if (
      swapSpawned ||
      state.status !== "ready" ||
      !stagedInfo ||
      typeof deps.spawnSwap !== "function"
    ) {
      return false;
    }
    swapSpawned = true;
    try {
      const logFile =
        typeof deps.updatesDir === "function"
          ? path.join(deps.updatesDir(), "last-update.log")
          : "";
      deps.spawnSwap({
        kind: stagedInfo.kind,
        targetPath: stagedInfo.targetPath,
        stagedPath: stagedInfo.stagedPath,
        stageRoot: stagedInfo.stageRoot,
        relaunch: pendingQuitAction === "relaunch",
        logFile,
      });
      return true;
    } catch {
      return false;
    }
  }

  function cancelDownload() {
    downloadAbort?.abort();
    return state;
  }

  async function revealDownloaded() {
    if (state.filePath) deps.showItemInFolder(state.filePath);
    return state;
  }

  return {
    getState: () => state,
    check,
    download,
    installAndRestart,
    applyOnQuit,
    cancelDownload,
    revealDownloaded,
  };
}
