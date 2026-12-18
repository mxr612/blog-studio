import { t } from "../i18n";
import type {
  AgentComposerAttachmentInput,
  AgentMessageAttachmentView,
} from "../types/studio";

export const MAX_COMPOSER_ATTACHMENTS = 6;
export const MAX_COMPOSER_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_COMPOSER_INLINE_TEXT_BYTES = 64 * 1024;

export interface AgentComposerAttachment extends AgentComposerAttachmentInput {
  id: string;
  previewUrl?: string;
}

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp)$/i;

const MIME_BY_IMAGE_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

export function hasDraggedFiles(
  dataTransfer: DataTransfer | null | undefined,
): boolean {
  if (!dataTransfer) return false;
  if (Array.from(dataTransfer.types ?? []).includes("Files")) {
    return true;
  }
  return extractFilesFromDataTransfer(dataTransfer).length > 0;
}

export function extractFilesFromDataTransfer(
  dataTransfer: DataTransfer | null | undefined,
): File[] {
  if (!dataTransfer) return [];
  const items = dataTransfer.items;
  if (items && items.length > 0) {
    const fromItems: File[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (!item || item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file) fromItems.push(file);
    }
    if (fromItems.length > 0) return fromItems;
  }
  return Array.from(dataTransfer.files ?? []);
}

export function formatAttachmentSize(bytes: number): string {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x4000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(
      String.fromCharCode(...bytes.subarray(i, Math.min(i + chunkSize, bytes.length))),
    );
  }
  return btoa(parts.join(""));
}

function inferMimeForImageFile(file: File): string | null {
  const type = String(file.type ?? "").toLowerCase();
  if (type === "image/png" || type === "image/jpeg" || type === "image/gif" || type === "image/webp") {
    return type;
  }
  if (type === "image/jpg") return "image/jpeg";
  if (type.startsWith("image/")) {
    return type;
  }
  const match = /\.([a-z0-9]+)$/i.exec(file.name ?? "");
  const ext = match?.[1]?.toLowerCase() ?? "";
  return MIME_BY_IMAGE_EXT[ext] ?? null;
}

function hasNullByte(bytes: Uint8Array): boolean {
  const probeLen = Math.min(bytes.length, 4096);
  for (let i = 0; i < probeLen; i += 1) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

export async function readComposerFiles(
  files: ReadonlyArray<File>,
  existing: ReadonlyArray<AgentComposerAttachment>,
  getPathForFile?: (file: File) => string,
): Promise<{ added: AgentComposerAttachment[]; error: string }> {
  const existingKeys = new Set(
    existing.map((a) => a.localPath || `${a.name}:${a.size}`),
  );
  const remainingSlots = Math.max(0, MAX_COMPOSER_ATTACHMENTS - existing.length);
  if (files.length > 0 && remainingSlots === 0) {
    return {
      added: [],
      error: t("agent.attachLimit", { max: MAX_COMPOSER_ATTACHMENTS }),
    };
  }

  const added: AgentComposerAttachment[] = [];
  const errors: string[] = [];
  let overflowNotified = false;

  for (const file of files) {
    if (added.length >= remainingSlots) {
      overflowNotified = true;
      break;
    }

    const localPath = (() => {
      try {
        const raw = getPathForFile?.(file) ?? "";
        return typeof raw === "string" && raw.trim() ? raw.trim() : null;
      } catch {
        return null;
      }
    })();

    const imageMime = inferMimeForImageFile(file);
    const isImage =
      Boolean(imageMime) || IMAGE_EXT_RE.test(String(file.name ?? ""));
    const rawName = String(file.name ?? "").trim();
    const displayName =
      rawName || (isImage ? "pasted-image.png" : "attachment.txt");
    const dedupKey = localPath || `${displayName}:${file.size}`;
    if (existingKeys.has(dedupKey)) continue;
    existingKeys.add(dedupKey);

    if (isImage) {
      if (file.size <= 0) {
        errors.push(t("agent.attachImageEmpty", { name: displayName }));
        continue;
      }
      if (file.size > MAX_COMPOSER_IMAGE_BYTES) {
        errors.push(t("agent.attachImageTooLarge", { name: displayName }));
        continue;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const mimeType = imageMime || "image/png";
      const dataBase64 = uint8ToBase64(bytes);
      added.push({
        id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        kind: "image",
        name: displayName,
        mimeType,
        size: file.size || bytes.length,
        dataBase64,
        localPath,
        previewUrl: `data:${mimeType};base64,${dataBase64}`,
      });
      continue;
    }

    const mimeType =
      String(file.type ?? "").trim() || "application/octet-stream";
    let textContent: string | undefined;
    if (file.size <= MAX_COMPOSER_INLINE_TEXT_BYTES || !localPath) {
      const sliceSize = Math.min(file.size, MAX_COMPOSER_INLINE_TEXT_BYTES);
      const sliceBlob = file.size > sliceSize ? file.slice(0, sliceSize) : file;
      const bytes = new Uint8Array(await sliceBlob.arrayBuffer());
      if (!hasNullByte(bytes)) {
        textContent = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      }
    }

    added.push({
      id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      kind: "file",
      name: displayName,
      mimeType,
      size: file.size,
      localPath,
      ...(typeof textContent === "string" ? { textContent } : {}),
    });
  }

  if (overflowNotified) {
    errors.push(
      t("agent.attachLimitIgnored", { max: MAX_COMPOSER_ATTACHMENTS }),
    );
  }

  return {
    added,
    error: errors.join("；"),
  };
}

export function toAttachmentInputs(
  list: ReadonlyArray<AgentComposerAttachment>,
): AgentComposerAttachmentInput[] {
  return list.map(({ previewUrl: _previewUrl, ...input }) => input);
}

export function toAttachmentViews(
  list: ReadonlyArray<AgentComposerAttachment>,
): AgentMessageAttachmentView[] {
  return list.map((item) => ({
    id: item.id,
    kind: item.kind,
    name: item.name,
    mimeType: item.mimeType,
    size: item.size,
    ...(item.localPath ? { localPath: item.localPath } : {}),
    ...(item.previewUrl ? { previewUrl: item.previewUrl } : {}),
  }));
}
