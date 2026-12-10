// GitHub Release update checker for Desktop Studio.
//
// Pure helpers (version compare, asset pick, checksum parse) are exported for
// tests; `createUpdateController` wires them to network/fs/shell side effects
// injected by main.mjs so this file stays free of a hard `electron` import.

import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { chmod, mkdir, rename, rm, stat } from "node:fs/promises";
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
 * @param {{ platform: string, arch: string, appImage?: boolean, portable?: boolean }} env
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
    return find(`-${arch}.dmg`, `-${arch}.zip`);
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
 *   status: "idle" | "checking" | "up-to-date" | "available" | "downloading" | "downloaded" | "error",
 *   currentVersion: string,
 *   latestVersion: string | null,
 *   releaseName: string | null,
 *   releaseNotes: string | null,
 *   releaseUrl: string,
 *   publishedAt: string | null,
 *   asset: { name: string, size: number } | null,
 *   progress: { received: number, total: number } | null,
 *   filePath: string | null,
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

  const set = (patch) => {
    state = { ...state, ...patch };
    deps.broadcast(state);
    return state;
  };

  async function runCheck() {
    // Don't clobber an active/finished download of the same release.
    if (state.status === "downloading") return state;
    set({ status: "checking", error: null });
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
      const picked = pickReleaseAsset(assets, deps);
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
      const sameAsDownloaded =
        state.status === "downloaded" && state.latestVersion === latest;
      return set({
        status: sameAsDownloaded
          ? "downloaded"
          : newer
            ? "available"
            : "up-to-date",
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
        checkedAt: new Date().toISOString(),
      });
    } catch (err) {
      return set({
        status: "error",
        error: err instanceof Error ? err.message : String(err),
        checkedAt: new Date().toISOString(),
      });
    }
  }

  function check() {
    if (!inflightCheck) {
      inflightCheck = runCheck().finally(() => {
        inflightCheck = null;
      });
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

  async function download() {
    if (state.status === "downloading") return state;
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
      if (!state.latestVersion) await check();
      if (!assetDownload) {
        throw new Error("当前平台没有可用的安装包，请前往发布页手动下载");
      }
    }
    const asset = assetDownload;
    const dir = deps.downloadsDir();
    await mkdir(dir, { recursive: true });
    const finalPath = path.join(dir, safeFileName(asset.name));
    const partPath = `${finalPath}.part`;
    downloadAbort = new AbortController();
    set({
      status: "downloading",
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
        progress: null,
        error: aborted ? null : err instanceof Error ? err.message : String(err),
      });
      if (!aborted) throw err;
      return state;
    } finally {
      downloadAbort = null;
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
    cancelDownload,
    revealDownloaded,
  };
}
