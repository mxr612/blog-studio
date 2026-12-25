import { createHash } from "node:crypto";
import {
  type CliManifest,
  type CliVersionInfo,
  type SiteFeatureKey,
  type SiteFeatures,
} from "../protocol/index.js";

export const DEFAULT_CLI_VERSION_META: CliVersionInfo = {
  version: "3.4.0",
  protocolVersion: 3,
  minCliVersion: "3.0.0",
  capabilities: [
    "posts.stagedDraft",
    "posts.deferredSlug",
    "posts.scheduledPublish",
    "posts.clientTranslations",
    "posts.hidden",
    "posts.excludeFromRss",
    "comments.multiStatus",
    "comments.spamRules",
    "links.crud",
    "cli.manifest",
    "cli.multiSite",
    "cli.siteFeatures",
  ],
};

export interface CliBundleInputFile {
  path: string;
  content: Buffer | Uint8Array;
}

export interface CliBundleFileMeta {
  path: string;
  sha256: string;
  size: number;
  executable: boolean;
}

export interface CliBundleFileEntry extends CliBundleFileMeta {
  contentBase64: string;
}

export interface CliBundlePayload extends CliVersionInfo {
  bundleSha256: string;
  skillSha256: string;
  files: CliBundleFileEntry[];
}

const DISABLE_VALUES = new Set(["false", "0", "off", "no"]);
const ENABLE_VALUES = new Set(["true", "1", "on", "yes"]);

export function parseFeatureFlag(value: unknown, fallback = true): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (!normalized) return fallback;
    if (DISABLE_VALUES.has(normalized)) return false;
    if (ENABLE_VALUES.has(normalized)) return true;
  }
  return fallback;
}

export function resolveSiteFeatures(
  overrides?: Partial<Record<SiteFeatureKey, unknown>> | null,
): SiteFeatures {
  const src = overrides ?? {};
  return {
    posts: parseFeatureFlag(src.posts, true),
    comments: parseFeatureFlag(src.comments, true),
    links: parseFeatureFlag(src.links, true),
  };
}

export function filterCapabilitiesForFeatures(
  capabilities: readonly string[],
  features: SiteFeatures,
): string[] {
  return capabilities.filter((cap) => {
    if (!features.posts && cap.startsWith("posts.")) return false;
    if (!features.comments && cap.startsWith("comments.")) return false;
    if (!features.links && cap.startsWith("links.")) return false;
    return true;
  });
}

function compareCodepoint(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function sha256Hex(input: Buffer | Uint8Array | string): string {
  return createHash("sha256").update(input).digest("hex");
}

export function isSafeCliBundlePath(relPath: string): boolean {
  if (
    !relPath ||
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
  return !segments.some(
    (seg) => !seg || seg === "." || seg === ".." || seg.startsWith("."),
  );
}

export function buildCliBundleFromFiles(
  entries: CliBundleInputFile[],
  meta: CliVersionInfo = DEFAULT_CLI_VERSION_META,
): { manifest: CliManifest; bundle: CliBundlePayload } {
  const byPath = new Map<string, CliBundleFileEntry>();

  for (const entry of entries) {
    if (!isSafeCliBundlePath(entry.path)) continue;
    const buf = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(entry.content);
    const sha256 = sha256Hex(buf);
    byPath.set(entry.path, {
      path: entry.path,
      sha256,
      size: buf.length,
      executable: entry.path.startsWith("bin/"),
      contentBase64: buf.toString("base64"),
    });
  }

  const bundleFiles = [...byPath.values()].sort((a, b) =>
    compareCodepoint(a.path, b.path),
  );
  if (bundleFiles.length === 0) {
    throw new Error("CLI bundle contains no valid files");
  }

  const manifestFiles: CliBundleFileMeta[] = bundleFiles.map(
    ({ path: filePath, sha256, size, executable }) => ({
      path: filePath,
      sha256,
      size,
      executable,
    }),
  );

  const bundleSha256 = sha256Hex(
    bundleFiles.map((item) => `${item.path}\0${item.sha256}\n`).join(""),
  );
  const skillSha256 =
    bundleFiles.find((item) => item.path === "skill/SKILL.md")?.sha256 ?? "";

  const normalizedMeta: CliVersionInfo = {
    version: meta.version,
    protocolVersion: meta.protocolVersion,
    minCliVersion: meta.minCliVersion,
    capabilities: [...meta.capabilities],
  };

  return {
    manifest: {
      ...normalizedMeta,
      bundleSha256,
      skillSha256,
      files: manifestFiles,
    },
    bundle: {
      ...normalizedMeta,
      bundleSha256,
      skillSha256,
      files: bundleFiles,
    },
  };
}
