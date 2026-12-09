import { normalizeBodyForCompare } from "@mxr612/blog-cli/draft-compare";
import { normalizeCitationStyle } from "@mxr612/blog-cli/frontmatter";

export function applyAssetMapToBody(body, uploadedAssetMap) {
  if (!body || !uploadedAssetMap || typeof uploadedAssetMap !== "object") {
    return body ?? "";
  }
  const replacements = new Map();
  for (const [rawKey, remoteUrl] of Object.entries(uploadedAssetMap)) {
    if (!rawKey || !remoteUrl) continue;
    replacements.set(rawKey, remoteUrl);
    if (rawKey.startsWith("./")) {
      const bareKey = rawKey.slice(2);
      if (bareKey && !replacements.has(bareKey)) {
        replacements.set(bareKey, remoteUrl);
      }
    }
  }
  if (replacements.size === 0) return body;
  const keys = [...replacements.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(
    keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"),
    "g",
  );
  return String(body).replace(
    pattern,
    (match) => replacements.get(match) ?? match,
  );
}

export function postsContentDiffers(local, remote) {
  return (
    String(local.title ?? "").trim() !== String(remote.title ?? "").trim() ||
    String(local.summary ?? "").trim() !== String(remote.summary ?? "").trim() ||
    (local.status ?? "draft") !== (remote.status ?? "draft") ||
    normalizeBodyForCompare(local.body) !==
      normalizeBodyForCompare(remote.body) ||
    normalizeBodyForCompare(local.bibliography ?? "") !==
      normalizeBodyForCompare(remote.bibliography ?? "") ||
    normalizeCitationStyle(local.citationStyle) !==
      normalizeCitationStyle(remote.citationStyle) ||
    JSON.stringify(local.tags ?? []) !== JSON.stringify(remote.tags ?? [])
  );
}

/**
 * Compare a local Markdown file against a remote site's working post snapshot.
 * For multi-site linked documents (`ignoreStatus: true`), post visibility status
 * and AI summaries are owned per site rather than by the shared local file.
 */
export function computeLocalSyncStateAgainstWorking(
  localFile,
  working,
  generationAtScan,
  options = {},
) {
  if (!localFile) return { syncState: "remote-only", needsWriteWorking: false };
  const compareLocal = options.uploadedAssetMap
    ? {
        ...localFile,
        body: applyAssetMapToBody(localFile.body, options.uploadedAssetMap),
      }
    : localFile;
  const sameTimestamp =
    !localFile.updatedAt ||
    !working.updatedAt ||
    localFile.updatedAt === working.updatedAt ||
    (Boolean(options.cachedBindingUpdatedAt) &&
      options.cachedBindingUpdatedAt === working.updatedAt);

  const contentLocal = {
    ...compareLocal,
    ...(options.ignoreStatus ? { status: working.status } : {}),
    summary: working.summary ?? "",
  };
  const editableContentMatches = !postsContentDiffers(contentLocal, working);
  const exactContentMatches =
    editableContentMatches &&
    (options.ignoreStatus ||
      (compareLocal.status ?? "draft") === (working.status ?? "draft")) &&
    String(compareLocal.summary ?? "").trim() ===
      String(working.summary ?? "").trim();

  if (sameTimestamp && exactContentMatches) {
    return {
      syncState: "synced",
      needsWriteWorking: Boolean(localFile.hasLegacyEmbeddedCitationFrontmatter),
      generation: generationAtScan,
    };
  }
  if (editableContentMatches) {
    const workingMs = working.updatedAt ? Date.parse(working.updatedAt) : 0;
    const serverNewerOrSame =
      sameTimestamp ||
      (!Number.isNaN(workingMs) && workingMs > (localFile.mtimeMs || 0));
    return {
      syncState: "synced",
      needsWriteWorking: Boolean(
        localFile.hasLegacyEmbeddedCitationFrontmatter ||
          (!exactContentMatches && serverNewerOrSame),
      ),
      generation: generationAtScan,
    };
  }
  return { syncState: "modified", needsWriteWorking: false };
}
