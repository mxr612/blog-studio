import { randomBytes } from "node:crypto";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLI_NAME,
  SKILL_META_FILENAME as BRAND_SKILL_META_FILENAME,
  SKILL_NAME as BRAND_SKILL_NAME,
} from "./brand.mjs";
import {
  compareCodepoint,
  compareSemver,
  defaultManagedInstallRoot,
  detectInstallMode,
  readBundleVersionInfo,
  sha256Hex,
  verifyBundlePayload,
} from "./version.mjs";

export const DEFAULT_SKILL_NAME = BRAND_SKILL_NAME;
export const SKILL_META_FILENAME = BRAND_SKILL_META_FILENAME;
const MAX_RETAINED_VERSIONS = 3;

/**
 * Resolve the root directory containing `bin/`, `core/`, and `skill/`.
 * In dev this is `<repo>/packages/cli`; in a packaged macOS `.app` it is `Contents/Resources`.
 * @returns {string}
 */
export function defaultAssetsRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
}

/**
 * Resolve concrete asset paths inside an assets root.
 * @param {string} [assetsRoot]
 * @returns {{
 *   assetsRoot: string,
 *   binEntry: string,
 *   coreDir: string,
 *   skillDir: string,
 *   skillFile: string,
 * }}
 */
export function resolveBundledAssets(assetsRoot = defaultAssetsRoot()) {
  const root = path.resolve(assetsRoot);
  return {
    assetsRoot: root,
    binEntry: path.join(root, "bin", `${CLI_NAME}.mjs`),
    coreDir: path.join(root, "core"),
    skillDir: path.join(root, "skill"),
    skillFile: path.join(root, "skill", "SKILL.md"),
  };
}

/**
 * Return `true` when `targetPath` exists on disk (following symlinks).
 * @param {string} targetPath
 * @returns {Promise<boolean>}
 */
async function pathExists(targetPath) {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Atomically replace or create a symlink at `targetPath` pointing to `linkTarget`.
 * @param {string} linkTarget
 * @param {string} targetPath
 * @returns {Promise<void>}
 */
async function atomicSymlink(linkTarget, targetPath) {
  const parentDir = path.dirname(targetPath);
  await mkdir(parentDir, { recursive: true });
  const tempPath = path.join(
    parentDir,
    `.${path.basename(targetPath)}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`,
  );
  await symlink(linkTarget, tempPath);
  try {
    await rename(tempPath, targetPath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * Read optional `.blog-studio-skill.json` metadata inside an installed skill directory.
 * @param {string} skillDir
 * @returns {Promise<{ version?: string, protocolVersion?: number, sha256?: string } | null>}
 */
async function readSkillMeta(skillDir) {
  try {
    const raw = await readFile(
      path.join(skillDir, SKILL_META_FILENAME),
      "utf8",
    );
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Detect default agent skill parent directories for this user environment.
 * Always includes `~/.agents/skills`; includes `~/.claude/skills` when `~/.claude` exists.
 * @param {{ homeDir?: string }} [options]
 * @returns {Promise<string[]>}
 */
export async function detectDefaultSkillDirs({ homeDir = os.homedir() } = {}) {
  const resolvedHome = path.resolve(homeDir);
  const candidates = [path.join(resolvedHome, ".agents", "skills")];
  if (await pathExists(path.join(resolvedHome, ".claude"))) {
    candidates.push(path.join(resolvedHome, ".claude", "skills"));
  }
  return [...new Set(candidates)];
}

/**
 * Recursively copy a directory with regular file permissions (`0o644`).
 * @param {string} srcDir
 * @param {string} destDir
 * @returns {Promise<void>}
 */
async function copyDirContents(srcDir, destDir) {
  await mkdir(destDir, { recursive: true });
  const entries = await readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirContents(srcPath, destPath);
    } else if (entry.isFile()) {
      await copyFile(srcPath, destPath);
      await chmod(destPath, 0o644).catch(() => {});
    }
  }
}

/**
 * Copy the bundled `blog-studio` skill directory and metadata into one or more agent skill roots.
 * @param {{
 *   assetsRoot?: string,
 *   dirs?: string[],
 *   homeDir?: string,
 *   skillName?: string,
 * }} [options]
 * @returns {Promise<{
 *   skillName: string,
 *   sourceDir: string,
 *   sourceFile: string,
 *   version: string,
 *   protocolVersion: number,
 *   sha256: string,
 *   installedDirs: string[],
 *   installedFiles: string[],
 * }>}
 */
export async function installSkill({
  assetsRoot,
  dirs,
  homeDir = os.homedir(),
  skillName = DEFAULT_SKILL_NAME,
} = {}) {
  const assets = resolveBundledAssets(assetsRoot);
  if (!(await pathExists(assets.skillFile))) {
    throw new Error(`Bundled SKILL.md not found at ${assets.skillFile}`);
  }

  const versionInfo = await readBundleVersionInfo(assets.assetsRoot);
  const skillBytes = await readFile(assets.skillFile);
  const skillSha256 = sha256Hex(skillBytes);

  const parentDirs =
    Array.isArray(dirs) && dirs.length > 0
      ? [...new Set(dirs.map((dir) => path.resolve(dir)))]
      : await detectDefaultSkillDirs({ homeDir });

  /** @type {string[]} */
  const installedDirs = [];
  /** @type {string[]} */
  const installedFiles = [];

  const metaJson = `${JSON.stringify(
    {
      skillName,
      version: versionInfo.version,
      protocolVersion: versionInfo.protocolVersion,
      sha256: skillSha256,
      syncedAt: new Date().toISOString(),
    },
    null,
    2,
  )}\n`;

  for (const parentDir of parentDirs) {
    const targetDir = path.join(parentDir, skillName);
    await copyDirContents(assets.skillDir, targetDir);
    const metaPath = path.join(targetDir, SKILL_META_FILENAME);
    await writeFile(metaPath, metaJson, { encoding: "utf8", mode: 0o644 });
    await chmod(metaPath, 0o644).catch(() => {});
    installedDirs.push(targetDir);
    installedFiles.push(path.join(targetDir, "SKILL.md"));
  }

  return {
    skillName,
    sourceDir: assets.skillDir,
    sourceFile: assets.skillFile,
    version: versionInfo.version,
    protocolVersion: versionInfo.protocolVersion,
    sha256: skillSha256,
    installedDirs,
    installedFiles,
  };
}

/**
 * Check whether `dir` appears in the process `PATH`.
 * @param {string} dir
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {boolean}
 */
export function isDirInPath(dir, env = process.env) {
  const resolved = path.resolve(dir);
  const rawPath = env.PATH ?? env.Path ?? "";
  return rawPath
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .some((entry) => path.resolve(entry) === resolved);
}

/**
 * Symlink the bundled `blog-studio.mjs` entrypoint into `~/.local/bin/blog-studio` (or `binDir`).
 * @param {{
 *   assetsRoot?: string,
 *   binDir?: string,
 *   homeDir?: string,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   force?: boolean,
 *   commandName?: string,
 * }} [options]
 * @returns {Promise<{
 *   installed: boolean,
 *   targetPath: string,
 *   sourcePath: string,
 *   binDir: string,
 *   inPath: boolean,
 * }>}
 */
export async function installCliBinary({
  assetsRoot,
  binDir,
  homeDir = os.homedir(),
  env = process.env,
  force = false,
  commandName = CLI_NAME,
} = {}) {
  const assets = resolveBundledAssets(assetsRoot);
  if (!(await pathExists(assets.binEntry))) {
    throw new Error(`Bundled CLI entrypoint not found at ${assets.binEntry}`);
  }

  await chmod(assets.binEntry, 0o755).catch(() => {});

  const resolvedHome = path.resolve(homeDir);
  const targetDir = binDir
    ? path.resolve(binDir)
    : path.join(resolvedHome, ".local", "bin");
  const targetPath = path.join(targetDir, commandName);

  await mkdir(targetDir, { recursive: true });

  let existingStat = null;
  try {
    existingStat = await lstat(targetPath);
  } catch (error) {
    if (!(
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    )) {
      throw error;
    }
  }

  if (existingStat) {
    if (!existingStat.isSymbolicLink()) {
      if (!force) {
        throw new Error(
          `${targetPath} already exists and is not a symlink (re-run with --force to replace)`,
        );
      }
      if (existingStat.isDirectory()) {
        await rm(targetPath, { recursive: true, force: true });
      }
    }
  }

  await atomicSymlink(assets.binEntry, targetPath);

  return {
    installed: true,
    targetPath,
    sourcePath: assets.binEntry,
    binDir: targetDir,
    inPath: isDirInPath(targetDir, env),
  };
}

/**
 * Inspect bundled version/assets as well as installed CLI symlink and skill copies.
 * @param {{
 *   assetsRoot?: string,
 *   binDir?: string,
 *   homeDir?: string,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   skillName?: string,
 *   commandName?: string,
 *   installRoot?: string,
 * }} [options]
 */
export async function getInstallStatus({
  assetsRoot,
  binDir,
  homeDir = os.homedir(),
  env = process.env,
  skillName = DEFAULT_SKILL_NAME,
  commandName = CLI_NAME,
  installRoot,
} = {}) {
  const assets = resolveBundledAssets(assetsRoot);
  const versionInfo = await readBundleVersionInfo(assets.assetsRoot);
  const resolvedHome = path.resolve(homeDir);
  const resolvedManagedRoot = path.resolve(
    installRoot ?? defaultManagedInstallRoot({ homeDir: resolvedHome, env }),
  );
  const installMode = detectInstallMode(assets.assetsRoot, {
    homeDir: resolvedHome,
    env,
    managedRoot: resolvedManagedRoot,
  });

  const targetBinDir = binDir
    ? path.resolve(binDir)
    : path.join(resolvedHome, ".local", "bin");
  const cliTargetPath = path.join(targetBinDir, commandName);

  let linkStat;
  try {
    linkStat = await lstat(cliTargetPath);
  } catch {
    linkStat = null;
  }

  let isSymlink = false;
  let linkTarget = null;
  let resolvedTargetExists = false;

  if (linkStat) {
    isSymlink = linkStat.isSymbolicLink();
    if (isSymlink) {
      const rawLink = await readlink(cliTargetPath);
      linkTarget = path.resolve(targetBinDir, rawLink);
      resolvedTargetExists = await pathExists(cliTargetPath);
    } else {
      resolvedTargetExists = true;
    }
  }

  const installed = Boolean(linkStat) && resolvedTargetExists;
  const broken = Boolean(linkStat) && isSymlink && !resolvedTargetExists;
  const pointsToBundled =
    installed &&
    isSymlink &&
    linkTarget !== null &&
    path.resolve(linkTarget) === path.resolve(assets.binEntry);

  let installedVersion = /** @type {string | null} */ (null);
  if (installed && isSymlink && linkTarget !== null) {
    const candidateRoot =
      path.basename(path.dirname(linkTarget)) === "bin"
        ? path.resolve(path.dirname(linkTarget), "..")
        : null;
    if (
      candidateRoot &&
      (await pathExists(path.join(candidateRoot, "core", "version.json")))
    ) {
      const targetInfo = await readBundleVersionInfo(candidateRoot);
      installedVersion = targetInfo.version;
    }
  }

  const isNewerThanBundled = Boolean(
    installedVersion &&
    compareSemver(installedVersion, versionInfo.version) > 0,
  );

  const sourceExists = await pathExists(assets.skillFile);
  const sourceContent = sourceExists
    ? await readFile(assets.skillFile, "utf8")
    : "";
  const skillSha256 = sourceExists ? sha256Hex(sourceContent) : "";

  const parentDirs = await detectDefaultSkillDirs({ homeDir: resolvedHome });
  const targets = await Promise.all(
    parentDirs.map(async (parentDir) => {
      const dir = path.join(parentDir, skillName);
      const file = path.join(dir, "SKILL.md");
      let fileContent;
      try {
        fileContent = await readFile(file, "utf8");
      } catch {
        fileContent = null;
      }
      const meta = fileContent !== null ? await readSkillMeta(dir) : null;
      return {
        parentDir,
        dir,
        file,
        installed: fileContent !== null,
        upToDate: sourceExists && fileContent === sourceContent,
        installedVersion:
          typeof meta?.version === "string" ? meta.version : null,
        installedSha256: fileContent !== null ? sha256Hex(fileContent) : null,
      };
    }),
  );

  return {
    version: versionInfo.version,
    protocolVersion: versionInfo.protocolVersion,
    minCliVersion: versionInfo.minCliVersion,
    capabilities: versionInfo.capabilities,
    installMode,
    managedRoot: resolvedManagedRoot,
    assets,
    cli: {
      targetPath: cliTargetPath,
      binDir: targetBinDir,
      inPath: isDirInPath(targetBinDir, env),
      installed,
      isSymlink,
      broken,
      pointsToBundled,
      linkTarget,
      installedVersion,
      isNewerThanBundled,
    },
    skill: {
      skillName,
      sourceFile: assets.skillFile,
      sourceExists,
      sha256: skillSha256,
      targets,
    },
  };
}

/**
 * Safely reconcile local CLI symlink and Skill copies against `assetsRoot`.
 * Used on Desktop Studio startup so users rarely need manual setup:
 * - Never overwrites a regular non-symlink binary (`cliAction: "conflict"`).
 * - Never downgrades if the active symlink points to a strictly newer CLI version (`"skipped-newer"`).
 * @param {{
 *   assetsRoot?: string,
 *   binDir?: string,
 *   homeDir?: string,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   skillName?: string,
 *   commandName?: string,
 *   installRoot?: string,
 * }} [options]
 */
export async function syncLocalBundleInstall(options = {}) {
  const status = await getInstallStatus(options);
  if (status.cli.isNewerThanBundled) {
    return {
      cliAction: "skipped-newer",
      skillAction: "skipped-newer",
      status,
    };
  }

  let cliAction = "up-to-date";
  if (!status.cli.pointsToBundled) {
    if (!status.cli.installed || status.cli.isSymlink || status.cli.broken) {
      await installCliBinary({
        assetsRoot: options.assetsRoot,
        binDir: options.binDir,
        homeDir: options.homeDir,
        env: options.env,
        force: false,
        commandName: options.commandName,
      });
      cliAction = "synced";
    } else {
      cliAction = "conflict";
    }
  }

  let skillAction = "up-to-date";
  if (
    status.skill.sourceExists &&
    status.skill.targets.some((target) => !target.upToDate)
  ) {
    await installSkill({
      assetsRoot: options.assetsRoot,
      homeDir: options.homeDir,
      skillName: options.skillName,
    });
    skillAction = "synced";
  }

  const finalStatus =
    cliAction === "synced" || skillAction === "synced"
      ? await getInstallStatus(options)
      : status;

  return {
    cliAction,
    skillAction,
    status: finalStatus,
  };
}

/**
 * Verify and atomically install a server-hosted CLI & Skill bundle into the managed
 * version directory (`~/.local/share/blog-studio/versions/<version>-<hash>/`), swap
 * `<managedRoot>/current`, update the CLI symlink, and sync installed skill directories.
 * @param {{
 *   bundle: unknown,
 *   installRoot?: string,
 *   binDir?: string,
 *   homeDir?: string,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   force?: boolean,
 *   syncSkill?: boolean,
 *   skillDirs?: string[],
 *   skillName?: string,
 *   commandName?: string,
 * }} options
 */
export async function installManagedBundle({
  bundle,
  installRoot,
  binDir,
  homeDir = os.homedir(),
  env = process.env,
  force = false,
  syncSkill = true,
  skillDirs,
  skillName = DEFAULT_SKILL_NAME,
  commandName = CLI_NAME,
}) {
  const verified = verifyBundlePayload(bundle);
  const resolvedHome = path.resolve(homeDir);
  const resolvedRoot = path.resolve(
    installRoot ?? defaultManagedInstallRoot({ homeDir: resolvedHome, env }),
  );
  const versionsDir = path.join(resolvedRoot, "versions");
  await mkdir(versionsDir, { recursive: true });

  const suffix = verified.bundleSha256.slice(0, 12);
  const versionDirName = `${verified.version}-${suffix}`;
  const targetVersionDir = path.join(versionsDir, versionDirName);
  const nonce = randomBytes(4).toString("hex");
  const stagingDir = path.join(
    versionsDir,
    `.staging-${versionDirName}-${nonce}`,
  );
  const backupDir = path.join(
    versionsDir,
    `.backup-${versionDirName}-${nonce}`,
  );

  try {
    await mkdir(stagingDir, { recursive: true });
    for (const file of verified.decodedFiles) {
      const destPath = path.join(stagingDir, ...file.path.split("/"));
      await mkdir(path.dirname(destPath), { recursive: true });
      const mode = file.executable ? 0o755 : 0o644;
      await writeFile(destPath, file.buffer, { mode });
      await chmod(destPath, mode).catch(() => {});
    }

    if (await pathExists(targetVersionDir)) {
      await rename(targetVersionDir, backupDir);
      try {
        await rename(stagingDir, targetVersionDir);
        await rm(backupDir, { recursive: true, force: true }).catch(() => {});
      } catch (err) {
        await rename(backupDir, targetVersionDir).catch(() => {});
        throw err;
      }
    } else {
      await rename(stagingDir, targetVersionDir);
    }
  } catch (err) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }

  const currentLink = path.join(resolvedRoot, "current");
  await atomicSymlink(targetVersionDir, currentLink);

  const cliRes = await installCliBinary({
    assetsRoot: currentLink,
    binDir,
    homeDir: resolvedHome,
    env,
    force,
    commandName,
  });

  const skillRes = syncSkill
    ? await installSkill({
        assetsRoot: currentLink,
        dirs: skillDirs,
        homeDir: resolvedHome,
        skillName,
      })
    : null;

  // Best-effort retention pruning: keep current version + previous recent copies.
  try {
    const entries = await readdir(versionsDir, { withFileTypes: true });
    const dirStats = [];
    for (const entry of entries) {
      if (
        !entry.isDirectory() ||
        entry.name.startsWith(".") ||
        entry.name === versionDirName
      ) {
        continue;
      }
      const full = path.join(versionsDir, entry.name);
      const st = await stat(full).catch(() => null);
      dirStats.push({
        name: entry.name,
        full,
        mtimeMs: st?.mtimeMs ?? 0,
      });
    }
    dirStats.sort(
      (a, b) => b.mtimeMs - a.mtimeMs || compareCodepoint(b.name, a.name),
    );
    const keepOther = Math.max(0, MAX_RETAINED_VERSIONS - 1);
    for (const old of dirStats.slice(keepOther)) {
      await rm(old.full, { recursive: true, force: true }).catch(() => {});
    }
  } catch {
    // Non-fatal cleanup
  }

  return {
    version: verified.version,
    protocolVersion: verified.protocolVersion,
    minCliVersion: verified.minCliVersion,
    capabilities: verified.capabilities,
    bundleSha256: verified.bundleSha256,
    skillSha256: verified.skillSha256,
    installRoot: resolvedRoot,
    versionDir: targetVersionDir,
    currentDir: currentLink,
    cli: cliRes,
    skill: skillRes,
  };
}
