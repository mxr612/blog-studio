export {
  CLI_VERSION_HEADER,
  LEGACY_CLI_VERSION_HEADER,
  LEGACY_MIN_CLI_VERSION_HEADER,
  LEGACY_PROTOCOL_VERSION_HEADER,
  MIN_CLI_VERSION_HEADER,
  PROTOCOL_VERSION_HEADER,
} from "./brand.mjs";

export const BUNDLE_ROOT_DIRS: readonly string[];
export const REQUIRED_BUNDLE_FILES: readonly string[];

export interface BundleVersionInfo {
  version: string;
  protocolVersion: number;
  minCliVersion: string;
  capabilities: string[];
}

export interface BundleFileDigest {
  path: string;
  sha256: string;
  size: number;
  executable: boolean;
}

export const FALLBACK_VERSION_INFO: BundleVersionInfo;

export function compareCodepoint(a: string, b: string): number;

export function sha256Hex(input: string | Uint8Array | Buffer): string;

export function parseSemver(raw: unknown): {
  major: number;
  minor: number;
  patch: number;
  prerelease: string;
} | null;

export function compareSemver(a: string, b: string): number;

export function validateBundleRelativePath(relPath: unknown): boolean;

export function normalizeVersionInfo(raw: unknown): BundleVersionInfo;

export function readBundleVersionInfoSync(
  assetsRoot: string,
): BundleVersionInfo;

export function readBundleVersionInfo(
  assetsRoot: string,
): Promise<BundleVersionInfo>;

export function computeAggregateBundleSha256(
  files: Array<{ path: string; sha256: string }>,
): string;

export function computeLocalBundleSummary(assetsRoot: string): Promise<
  BundleVersionInfo & {
    bundleSha256: string;
    skillSha256: string;
    files: BundleFileDigest[];
  }
>;

export function verifyBundlePayload(
  bundle: unknown,
): BundleVersionInfo & {
  bundleSha256: string;
  skillSha256: string;
  decodedFiles: Array<BundleFileDigest & { buffer: Buffer }>;
};

export function defaultManagedInstallRoot(options?: {
  homeDir?: string;
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
}): string;

export function detectInstallMode(
  assetsRoot: string,
  options?: {
    homeDir?: string;
    env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
    managedRoot?: string;
  },
): "app" | "managed" | "repo" | "custom";
