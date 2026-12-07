export const DEFAULT_SKILL_NAME: string;
export const SKILL_META_FILENAME: string;

export function defaultAssetsRoot(): string;

export function resolveBundledAssets(assetsRoot?: string): {
  assetsRoot: string;
  binEntry: string;
  coreDir: string;
  skillDir: string;
  skillFile: string;
};

export function detectDefaultSkillDirs(options?: {
  homeDir?: string;
}): Promise<string[]>;

export function installSkill(options?: {
  assetsRoot?: string;
  dirs?: string[];
  homeDir?: string;
  skillName?: string;
}): Promise<{
  skillName: string;
  sourceDir: string;
  sourceFile: string;
  version: string;
  protocolVersion: number;
  sha256: string;
  installedDirs: string[];
  installedFiles: string[];
}>;

export function isDirInPath(
  dir: string,
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
): boolean;

export function installCliBinary(options?: {
  assetsRoot?: string;
  binDir?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
  force?: boolean;
  commandName?: string;
}): Promise<{
  installed: boolean;
  targetPath: string;
  sourcePath: string;
  binDir: string;
  inPath: boolean;
}>;

export function getInstallStatus(options?: {
  assetsRoot?: string;
  binDir?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
  skillName?: string;
  commandName?: string;
  installRoot?: string;
}): Promise<{
  cli: {
    installed: boolean;
    pointsToBundled: boolean;
    isSymlink: boolean;
    broken: boolean;
    isNewerThanBundled: boolean;
    targetPath: string;
    binDir: string;
    inPath: boolean;
  };
  skill: {
    sourceExists: boolean;
    targets: Array<{ upToDate: boolean; dir: string }>;
  };
  [key: string]: unknown;
}>;

export function syncLocalBundleInstall(options?: {
  assetsRoot?: string;
  binDir?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
  skillName?: string;
  commandName?: string;
  installRoot?: string;
}): Promise<{
  cliAction: string;
  skillAction: string;
  status: unknown;
}>;

export function installManagedBundle(options: {
  bundle: unknown;
  installRoot?: string;
  binDir?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
  force?: boolean;
  syncSkill?: boolean;
  skillDirs?: string[];
  skillName?: string;
  commandName?: string;
}): Promise<Record<string, unknown>>;
