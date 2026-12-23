import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  CLI_NAME,
  CLI_VERSION_HEADER,
  INSTALL_DIR_ENV,
  LEGACY_CLI_VERSION_HEADER,
  LEGACY_INSTALL_DIR_ENV,
  LEGACY_MIN_CLI_VERSION_HEADER,
  LEGACY_PROTOCOL_VERSION_HEADER,
  MANAGED_INSTALL_DIR_NAME,
  MIN_CLI_VERSION_HEADER,
  PROTOCOL_VERSION_HEADER,
} from "./brand.mjs";

export {
  CLI_VERSION_HEADER,
  LEGACY_CLI_VERSION_HEADER,
  LEGACY_MIN_CLI_VERSION_HEADER,
  LEGACY_PROTOCOL_VERSION_HEADER,
  MIN_CLI_VERSION_HEADER,
  PROTOCOL_VERSION_HEADER,
};

export const BUNDLE_ROOT_DIRS = ["bin", "core", "skill"];
export const REQUIRED_BUNDLE_FILES = [
  `bin/${CLI_NAME}.mjs`,
  "core/cli.mjs",
  "core/version.json",
  "skill/SKILL.md",
];

/** @type {{ version: string, protocolVersion: number, minCliVersion: string, capabilities: string[] }} */
export const FALLBACK_VERSION_INFO = {
  version: "3.3.0",
  protocolVersion: 3,
  minCliVersion: "3.0.0",
  capabilities: [],
};

/**
 * Compare two strings strictly by UTF-16 codepoint order so sorting is locale-independent.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareCodepoint(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * Compute lowercase SHA-256 hex digest of a buffer, typed array, or UTF-8 string.
 * @param {Buffer | Uint8Array | string} input
 * @returns {string}
 */
export function sha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}

const SEMVER_NUMERIC_ID = "(?:0|[1-9]\\d*)";
const SEMVER_PRERELEASE_ID = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
const SEMVER_BUILD_ID = "[0-9A-Za-z-]+";
const STRICT_SEMVER_PATTERN = new RegExp(
  `^(${SEMVER_NUMERIC_ID})\\.(${SEMVER_NUMERIC_ID})\\.(${SEMVER_NUMERIC_ID})(?:-(${SEMVER_PRERELEASE_ID}(?:\\.${SEMVER_PRERELEASE_ID})*))?(?:\\+${SEMVER_BUILD_ID}(?:\\.${SEMVER_BUILD_ID})*)?$`,
);
const STRICT_NUMERIC_PRERELEASE_ID = /^(?:0|[1-9]\d*)$/;

/**
 * Parse a strict SemVer 2.0.0 string (`major.minor.patch[-prerelease][+build]`, optional leading `v`).
 * Returns `null` when invalid.
 * @param {unknown} raw
 * @returns {{ major: number, minor: number, patch: number, prerelease: string } | null}
 */
export function parseSemver(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^v/i, "");
  const match = STRICT_SEMVER_PATTERN.exec(trimmed);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? "",
  };
}

/**
 * Compare two semantic version strings according to SemVer 2.0.0 precedence. Returns `-1`, `0`, or `1`.
 * Pre-release versions sort lower than the corresponding stable release; build metadata is ignored.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa && !pb) return compareCodepoint(String(a), String(b));
  if (!pa) return -1;
  if (!pb) return 1;

  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  if (!pa.prerelease && !pb.prerelease) return 0;
  if (!pa.prerelease) return 1;
  if (!pb.prerelease) return -1;

  const idsA = pa.prerelease.split(".");
  const idsB = pb.prerelease.split(".");
  const len = Math.min(idsA.length, idsB.length);
  for (let i = 0; i < len; i += 1) {
    const idA = idsA[i] ?? "";
    const idB = idsB[i] ?? "";
    if (idA === idB) continue;
    const isNumA = STRICT_NUMERIC_PRERELEASE_ID.test(idA);
    const isNumB = STRICT_NUMERIC_PRERELEASE_ID.test(idB);
    if (isNumA && isNumB) {
      return BigInt(idA) < BigInt(idB) ? -1 : 1;
    }
    if (isNumA !== isNumB) {
      // SemVer 2.0.0 §11.4.3: numeric identifiers always have lower precedence than non-numeric
      return isNumA ? -1 : 1;
    }
    return compareCodepoint(idA, idB);
  }
  if (idsA.length !== idsB.length) {
    return idsA.length < idsB.length ? -1 : 1;
  }
  return 0;
}

/**
 * Validate a relative path inside the CLI/skill bundle archive.
 * Restricts paths to `bin/`, `core/`, and `skill/` with no traversal or dotfiles.
 * @param {unknown} relPath
 * @returns {relPath is string}
 */
export function validateBundleRelativePath(relPath) {
  if (typeof relPath !== "string" || !relPath) return false;
  if (
    relPath.includes("\\") ||
    relPath.startsWith("/") ||
    relPath.endsWith("/")
  ) {
    return false;
  }
  if (!/^(?:bin|core|skill)\/[A-Za-z0-9._/-]+$/.test(relPath)) {
    return false;
  }
  const segments = relPath.split("/");
  if (
    segments.some(
      (seg) => !seg || seg === "." || seg === ".." || seg.startsWith("."),
    )
  ) {
    return false;
  }
  return true;
}

/**
 * Normalize parsed `version.json` data into a consistent shape.
 * @param {unknown} raw
 * @returns {{ version: string, protocolVersion: number, minCliVersion: string, capabilities: string[] }}
 */
export function normalizeVersionInfo(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...FALLBACK_VERSION_INFO, capabilities: [] };
  }
  const record = /** @type {Record<string, unknown>} */ (raw);
  const version = parseSemver(record.version)
    ? String(record.version).trim().replace(/^v/i, "")
    : FALLBACK_VERSION_INFO.version;
  const protocolVersion =
    typeof record.protocolVersion === "number" &&
    Number.isInteger(record.protocolVersion) &&
    record.protocolVersion >= 1
      ? record.protocolVersion
      : FALLBACK_VERSION_INFO.protocolVersion;
  const minCliVersion = parseSemver(record.minCliVersion)
    ? String(record.minCliVersion).trim().replace(/^v/i, "")
    : FALLBACK_VERSION_INFO.minCliVersion;
  const capabilities = Array.isArray(record.capabilities)
    ? [
        ...new Set(
          record.capabilities
            .filter((item) => typeof item === "string")
            .map((item) => item.trim())
            .filter(Boolean),
        ),
      ]
    : [];

  return {
    version,
    protocolVersion,
    minCliVersion,
    capabilities,
  };
}

/**
 * Synchronously read `<assetsRoot>/core/version.json`, falling back safely if absent.
 * @param {string} assetsRoot
 * @returns {{ version: string, protocolVersion: number, minCliVersion: string, capabilities: string[] }}
 */
export function readBundleVersionInfoSync(assetsRoot) {
  try {
    const versionFile = path.join(
      path.resolve(assetsRoot),
      "core",
      "version.json",
    );
    const raw = readFileSync(versionFile, "utf8");
    return normalizeVersionInfo(JSON.parse(raw));
  } catch {
    return { ...FALLBACK_VERSION_INFO, capabilities: [] };
  }
}

/**
 * Read `<assetsRoot>/core/version.json`, falling back safely if absent.
 * @param {string} assetsRoot
 * @returns {Promise<{ version: string, protocolVersion: number, minCliVersion: string, capabilities: string[] }>}
 */
export async function readBundleVersionInfo(assetsRoot) {
  try {
    const versionFile = path.join(
      path.resolve(assetsRoot),
      "core",
      "version.json",
    );
    const raw = await readFile(versionFile, "utf8");
    return normalizeVersionInfo(JSON.parse(raw));
  } catch {
    return { ...FALLBACK_VERSION_INFO, capabilities: [] };
  }
}

/**
 * Compute aggregate SHA-256 digest over sorted `{ path, sha256 }` bundle entries.
 * @param {Array<{ path: string, sha256: string }>} files
 * @returns {string}
 */
export function computeAggregateBundleSha256(files) {
  const sorted = [...files].sort((a, b) => compareCodepoint(a.path, b.path));
  const payload = sorted
    .map((entry) => `${entry.path}\0${entry.sha256}\n`)
    .join("");
  return sha256Hex(payload);
}

/**
 * Walk `bin/`, `core/`, and `skill/` under `assetsRoot` and compute file & bundle digests.
 * @param {string} assetsRoot
 * @returns {Promise<{
 *   version: string,
 *   protocolVersion: number,
 *   minCliVersion: string,
 *   capabilities: string[],
 *   bundleSha256: string,
 *   skillSha256: string,
 *   files: Array<{ path: string, sha256: string, size: number, executable: boolean }>,
 * }>}
 */
export async function computeLocalBundleSummary(assetsRoot) {
  const root = path.resolve(assetsRoot);
  const versionInfo = await readBundleVersionInfo(root);
  /** @type {Array<{ path: string, sha256: string, size: number, executable: boolean }>} */
  const files = [];

  /**
   * @param {string} absDir
   * @param {string} relPrefix
   */
  async function walk(absDir, relPrefix) {
    let entries;
    try {
      entries = await readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const nextRel = `${relPrefix}/${entry.name}`;
      const nextAbs = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith(".")) {
          await walk(nextAbs, nextRel);
        }
      } else if (entry.isFile() && validateBundleRelativePath(nextRel)) {
        const buf = await readFile(nextAbs);
        files.push({
          path: nextRel,
          sha256: sha256Hex(buf),
          size: buf.length,
          executable: nextRel.startsWith("bin/"),
        });
      }
    }
  }

  for (const dirName of BUNDLE_ROOT_DIRS) {
    await walk(path.join(root, dirName), dirName);
  }

  files.sort((a, b) => compareCodepoint(a.path, b.path));
  const skillEntry = files.find((item) => item.path === "skill/SKILL.md");

  return {
    ...versionInfo,
    bundleSha256: files.length > 0 ? computeAggregateBundleSha256(files) : "",
    skillSha256: skillEntry?.sha256 ?? "",
    files,
  };
}

/**
 * Verify a downloaded `/api/admin/cli/bundle` payload strictly before touching disk.
 * @param {unknown} bundle
 * @returns {{
 *   version: string,
 *   protocolVersion: number,
 *   minCliVersion: string,
 *   capabilities: string[],
 *   bundleSha256: string,
 *   skillSha256: string,
 *   decodedFiles: Array<{ path: string, sha256: string, size: number, executable: boolean, buffer: Buffer }>,
 * }}
 */
export function verifyBundlePayload(bundle) {
  if (!bundle || typeof bundle !== "object" || Array.isArray(bundle)) {
    throw new Error("Invalid CLI bundle payload: expected an object");
  }
  const record = /** @type {Record<string, unknown>} */ (bundle);

  if (!parseSemver(record.version)) {
    throw new Error(`Invalid CLI bundle version "${String(record.version)}"`);
  }
  if (!parseSemver(record.minCliVersion)) {
    throw new Error(
      `Invalid CLI bundle minCliVersion "${String(record.minCliVersion)}"`,
    );
  }
  if (
    typeof record.protocolVersion !== "number" ||
    !Number.isInteger(record.protocolVersion) ||
    record.protocolVersion < 1
  ) {
    throw new Error(
      `Invalid CLI bundle protocolVersion "${String(record.protocolVersion)}"`,
    );
  }
  if (!Array.isArray(record.files) || record.files.length === 0) {
    throw new Error("Invalid CLI bundle payload: files array is empty");
  }

  /** @type {Array<{ path: string, sha256: string, size: number, executable: boolean, buffer: Buffer }>} */
  const decodedFiles = [];
  const seenPaths = new Set();

  for (const rawFile of record.files) {
    if (!rawFile || typeof rawFile !== "object" || Array.isArray(rawFile)) {
      throw new Error("Invalid CLI bundle entry: expected object");
    }
    const item = /** @type {Record<string, unknown>} */ (rawFile);
    if (!validateBundleRelativePath(item.path)) {
      throw new Error(`Unsafe CLI bundle file path "${String(item.path)}"`);
    }
    if (seenPaths.has(item.path)) {
      throw new Error(`Duplicate CLI bundle file path "${item.path}"`);
    }
    seenPaths.add(item.path);

    if (typeof item.contentBase64 !== "string") {
      throw new Error(`Missing contentBase64 for "${item.path}"`);
    }
    if (
      typeof item.size !== "number" ||
      !Number.isInteger(item.size) ||
      item.size < 0
    ) {
      throw new Error(`Invalid byte size for "${item.path}"`);
    }
    if (
      typeof item.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/i.test(item.sha256)
    ) {
      throw new Error(`Invalid sha256 digest for "${item.path}"`);
    }

    const buffer = Buffer.from(item.contentBase64, "base64");
    if (buffer.length !== item.size) {
      throw new Error(
        `Size mismatch for "${item.path}": expected ${item.size} bytes, got ${buffer.length}`,
      );
    }
    const actualHash = sha256Hex(buffer);
    if (actualHash !== item.sha256.toLowerCase()) {
      throw new Error(
        `Checksum mismatch for "${item.path}": expected ${item.sha256}, got ${actualHash}`,
      );
    }

    decodedFiles.push({
      path: item.path,
      sha256: actualHash,
      size: buffer.length,
      executable: Boolean(item.executable) || item.path.startsWith("bin/"),
      buffer,
    });
  }

  for (const requiredFile of REQUIRED_BUNDLE_FILES) {
    if (!seenPaths.has(requiredFile)) {
      throw new Error(`CLI bundle is missing required file "${requiredFile}"`);
    }
  }

  decodedFiles.sort((a, b) => compareCodepoint(a.path, b.path));
  const computedAggregate = computeAggregateBundleSha256(decodedFiles);
  if (
    typeof record.bundleSha256 !== "string" ||
    computedAggregate !== record.bundleSha256.toLowerCase()
  ) {
    throw new Error("Aggregate bundleSha256 checksum verification failed");
  }

  const skillEntry = decodedFiles.find(
    (file) => file.path === "skill/SKILL.md",
  );
  if (
    typeof record.skillSha256 !== "string" ||
    !skillEntry ||
    skillEntry.sha256 !== record.skillSha256.toLowerCase()
  ) {
    throw new Error("Bundle skillSha256 checksum verification failed");
  }

  const normalizedMeta = normalizeVersionInfo(record);
  return {
    ...normalizedMeta,
    bundleSha256: computedAggregate,
    skillSha256: skillEntry.sha256,
    decodedFiles,
  };
}

/**
 * Resolve default managed installation root (`~/.local/share/blog-studio` or `BLOG_STUDIO_INSTALL_DIR`).
 * @param {{ homeDir?: string, env?: NodeJS.ProcessEnv | Record<string, string | undefined> }} [options]
 * @returns {string}
 */
export function defaultManagedInstallRoot({
  homeDir = os.homedir(),
  env = process.env,
} = {}) {
  const override =
    env[INSTALL_DIR_ENV]?.trim() || env[LEGACY_INSTALL_DIR_ENV]?.trim();
  if (override) return path.resolve(override);
  return path.join(
    path.resolve(homeDir),
    ".local",
    "share",
    MANAGED_INSTALL_DIR_NAME,
  );
}

/**
 * Check whether `childPath` equals or resides inside `parentPath`.
 * @param {string} parentPath
 * @param {string} childPath
 * @returns {boolean}
 */
function isSameOrInsideDir(parentPath, childPath) {
  const rel = path.relative(parentPath, childPath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Safely resolve realpath when available, falling back to `path.resolve`.
 * @param {string} targetPath
 * @returns {string}
 */
function safeRealpath(targetPath) {
  const resolved = path.resolve(targetPath);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/**
 * Detect how the active `assetsRoot` is running:
 * - `"app"`: inside a packaged macOS `.app/Contents/Resources`
 * - `"managed"`: inside `~/.local/share/blog-studio` (or custom `managedRoot`)
 * - `"repo"`: local source repository checkout (`<repo>/packages/cli` or `<repo>/apps/studio`)
 * - `"custom"`: standalone custom directory
 * @param {string} assetsRoot
 * @param {{
 *   homeDir?: string,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   managedRoot?: string,
 * }} [options]
 * @returns {"app" | "managed" | "repo" | "custom"}
 */
export function detectInstallMode(
  assetsRoot,
  { homeDir = os.homedir(), env = process.env, managedRoot } = {},
) {
  const resolvedAssets = path.resolve(assetsRoot);
  if (
    path.basename(resolvedAssets) === "Resources" &&
    path.basename(path.dirname(resolvedAssets)) === "Contents" &&
    path.dirname(path.dirname(resolvedAssets)).endsWith(".app")
  ) {
    return "app";
  }

  const targetManagedRoot = path.resolve(
    managedRoot ?? defaultManagedInstallRoot({ homeDir, env }),
  );
  if (
    isSameOrInsideDir(targetManagedRoot, resolvedAssets) ||
    isSameOrInsideDir(
      safeRealpath(targetManagedRoot),
      safeRealpath(resolvedAssets),
    )
  ) {
    return "managed";
  }

  const parentDir = path.dirname(resolvedAssets);
  const grandParentDir = path.dirname(parentDir);
  if (
    (path.basename(resolvedAssets) === "studio" &&
      (existsSync(path.join(parentDir, ".git")) ||
        existsSync(path.join(parentDir, "nuxt.config.ts")) ||
        (path.basename(parentDir) === "apps" &&
          (existsSync(path.join(grandParentDir, ".git")) ||
            existsSync(path.join(grandParentDir, "pnpm-workspace.yaml")))))) ||
    (path.basename(resolvedAssets) === "cli" &&
      path.basename(parentDir) === "packages" &&
      (existsSync(path.join(grandParentDir, ".git")) ||
        existsSync(path.join(grandParentDir, "pnpm-workspace.yaml")))) ||
    (existsSync(path.join(resolvedAssets, "electron", "main.mjs")) &&
      existsSync(path.join(resolvedAssets, "package.json")))
  ) {
    return "repo";
  }

  return "custom";
}
