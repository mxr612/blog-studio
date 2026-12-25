/**
 * Markdown + YAML frontmatter codec, URL/ID helpers, and image scanners
 * shared by the `blog-studio` CLI and reusable by local desktop editors.
 */

import { createHash } from "node:crypto";
import { extractCitationFrontmatter } from "./bibtex.mjs";
import { normalizeBodyForCompare } from "./draft-compare.mjs";

export const POST_STATUSES = /** @type {const} */ ([
  "draft",
  "published",
  "hidden",
  "archived",
]);

export const CITATION_STYLES = /** @type {const} */ ([
  "apa",
  "ieee",
  "gb-t-7714",
  "chicago",
]);

/**
 * Normalize a citation style string, falling back to `"apa"`.
 * @param {unknown} value
 * @returns {"apa" | "ieee" | "gb-t-7714" | "chicago"}
 */
export function normalizeCitationStyle(value) {
  if (typeof value === "string") {
    const trimmed = value.trim().toLowerCase();
    if (
      CITATION_STYLES.includes(
        /** @type {(typeof CITATION_STYLES)[number]} */ (trimmed),
      )
    ) {
      return /** @type {"apa" | "ieee" | "gb-t-7714" | "chicago"} */ (trimmed);
    }
  }
  return "apa";
}

/**
 * Whether a post status is live on a permanent public URL (`published` or `hidden`).
 * @param {string | undefined | null} status
 * @returns {boolean}
 */
export function isLivePostStatus(status) {
  return status === "published" || status === "hidden";
}

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const OBJECT_ID_RE = /^[a-f\d]{24}$/i;
const NAIVE_DATE_TIME_RE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?$/;

/** @typedef {"draft" | "published" | "hidden" | "archived"} PostStatus */
/** @typedef {"zh" | "en"} Locale */
/** @typedef {"apa" | "ieee" | "gb-t-7714" | "chicago"} CitationStyle */

/**
 * @typedef {Object} PostTranslation
 * @property {string} title
 * @property {string} summary
 * @property {"author" | "ai"} [summarySource]
 * @property {string} body
 * @property {"author" | "ai"} source
 * @property {"missing" | "ready" | "stale" | "failed"} status
 * @property {string} contentHash
 * @property {string} updatedAt
 * @property {string} [error]
 */

/**
 * @typedef {Object} PostDraftRevision
 * @property {string} title
 * @property {string} [summary]
 * @property {string} body
 * @property {string[]} tags
 * @property {string | null} publishedAt
 * @property {string | null} [bibliography]
 * @property {CitationStyle | null} [citationStyle]
 * @property {string} updatedAt
 */

/**
 * @typedef {Object} PostRecord
 * @property {string} [id]
 * @property {string} [slug]
 * @property {string} [publicSlug]
 * @property {string} title
 * @property {string} [summary]
 * @property {string} body
 * @property {PostStatus | string} status
 * @property {boolean} [excludeFromRss]
 * @property {string[]} [tags]
 * @property {string | null} [publishedAt]
 * @property {string} [createdAt]
 * @property {string} [updatedAt]
 * @property {string} [syncedHash]
 * @property {Locale | string | null} [sourceLocale]
 * @property {string} [translationStatus]
 * @property {Partial<Record<Locale, PostTranslation>> | null} [translations]
 * @property {PostDraftRevision | null} [draft]
 * @property {string | null} [bibliography]
 * @property {CitationStyle | string | null} [citationStyle]
 */

/**
 * @typedef {Object} LocalImageRef
 * @property {number} start
 * @property {number} end
 * @property {number} destStart
 * @property {number} destEnd
 * @property {string} alt
 * @property {string} rawPath
 * @property {string} titlePart
 */

/**
 * @param {string} value
 * @returns {boolean}
 */
export function isObjectId(value) {
  return OBJECT_ID_RE.test(value);
}

/**
 * Encode a 24-hex MongoDB ObjectId into the site's 17-char Base58 slug prefix.
 * @param {string} id
 * @returns {string}
 */
export function encodePostId(id) {
  if (!isObjectId(id)) return id;
  let value = BigInt(`0x${id}`);
  let encoded = "";
  while (value > 0n) {
    encoded = (BASE58_ALPHABET[Number(value % 58n)] ?? "") + encoded;
    value /= 58n;
  }
  return encoded.padStart(17, "1");
}

/**
 * Decode a 17-char Base58 prefix or 24-hex ObjectId back into lowercase hex.
 * @param {string} value
 * @returns {string | null}
 */
export function decodePostId(value) {
  if (isObjectId(value)) return value.toLowerCase();
  if (!/^[1-9A-HJ-NP-Za-km-z]{17}$/.test(value)) return null;
  let decoded = 0n;
  for (const character of value) {
    const digit = BASE58_ALPHABET.indexOf(character);
    if (digit < 0) return null;
    decoded = decoded * 58n + BigInt(digit);
  }
  return decoded.toString(16).padStart(24, "0");
}

/**
 * @typedef {Object} PostUrlTarget
 * @property {string} [id]
 * @property {string} [slug]
 * @property {string | null} [title]
 * @property {string | null} [publicSlug]
 * @property {Partial<Record<string, { title?: string | null, status?: string | null } | null>> | null} [translations]
 */

/**
 * @param {string} title
 * @returns {string}
 */
function rawTitleSlug(title) {
  return title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
}

/**
 * @param {PostUrlTarget["translations"]} translations
 * @returns {string}
 */
function readyEnglishTitleSlug(translations) {
  const en = translations?.en;
  if (!en || en.status !== "ready" || typeof en.title !== "string") {
    return "";
  }
  const title = en.title.trim();
  return title ? rawTitleSlug(title) : "";
}

/**
 * @param {string} title
 * @returns {string}
 */
export function postTitleSlug(title) {
  return rawTitleSlug(title) || "post";
}

/**
 * @param {PostUrlTarget} post
 * @returns {string}
 */
export function resolvePostTitleSlug(post) {
  return (
    readyEnglishTitleSlug(post.translations) ||
    postTitleSlug(post.title ?? "")
  );
}

/**
 * @param {PostUrlTarget} post
 * @returns {string}
 */
export function publicPostSlug(post) {
  const id = typeof post.id === "string" ? post.id.trim() : "";
  if (!id) {
    const slug = typeof post.slug === "string" ? post.slug.trim() : "";
    return slug || resolvePostTitleSlug(post);
  }
  const encodedId = encodePostId(id);
  const enSlug = readyEnglishTitleSlug(post.translations);
  if (enSlug) {
    return `${encodedId}-${enSlug}`;
  }
  const existingPublicSlug =
    typeof post.publicSlug === "string" ? post.publicSlug.trim() : "";
  if (
    existingPublicSlug &&
    existingPublicSlug.startsWith(`${encodedId}-`) &&
    existingPublicSlug.length > encodedId.length + 1 &&
    existingPublicSlug !== `${encodedId}-post`
  ) {
    return existingPublicSlug;
  }
  return `${encodedId}-${postTitleSlug(post.title ?? "")}`;
}

/**
 * @param {PostUrlTarget} post
 * @returns {string}
 */
export function publicPostPath(post) {
  return `/blog/${publicPostSlug(post)}`;
}

/**
 * Derive a human-readable translation state matching `utils/translation-state.ts`.
 * @param {Pick<PostRecord, "sourceLocale" | "translations"> | undefined | null} post
 * @returns {string}
 */
export function translationStatusOf(post) {
  const source = post?.sourceLocale === "zh" ? "zh" : "en";
  const target = source === "zh" ? "en" : "zh";
  const storedHash = post?.translations?.[source]?.contentHash;
  const translated = post?.translations?.[target];
  const status = translated?.status ?? "missing";
  if (
    storedHash &&
    translated &&
    status === "ready" &&
    translated.contentHash !== storedHash
  ) {
    return "ready (out of date)";
  }
  return status;
}

/**
 * Detect allowed image MIME type from magic bytes, matching `server/utils/image-type.ts`.
 * @param {Uint8Array | Buffer} data
 * @returns {"image/png" | "image/jpeg" | "image/gif" | "image/webp" | null}
 */
export function detectImageMime(data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const starts = (/** @type {string} */ hex, offset = 0) =>
    buf.subarray(offset, offset + hex.length / 2).toString("hex") === hex;
  if (starts("89504e470d0a1a0a")) return "image/png";
  if (starts("ffd8ff")) return "image/jpeg";
  if (starts("47494638")) return "image/gif";
  if (starts("52494646") && starts("57454250", 8)) return "image/webp";
  return null;
}

/**
 * Map a validated image MIME type to a canonical file extension.
 * @param {string | null | undefined} mime
 * @returns {".png" | ".jpg" | ".gif" | ".webp" | null}
 */
export function imageExtensionForMime(mime) {
  switch (mime) {
    case "image/png":
      return ".png";
    case "image/jpeg":
      return ".jpg";
    case "image/gif":
      return ".gif";
    case "image/webp":
      return ".webp";
    default:
      return null;
  }
}

/**
 * Parse a CLI/frontmatter date-time string, reading naive values as UTC.
 * @param {string} value
 * @returns {Date}
 */
export function parseDateTimeInput(value) {
  const text = value.trim();
  return new Date(
    NAIVE_DATE_TIME_RE.test(text) ? `${text.replace(" ", "T")}Z` : text,
  );
}

/**
 * Strip an unquoted inline `# comment` from a scalar or flow value.
 * @param {string} raw
 * @returns {string}
 */
function stripInlineComment(raw) {
  let quote = /** @type {"'" | '"' | null} */ (null);
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote === '"') {
      if (ch === "\\") {
        i += 1;
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }
    if (quote === "'") {
      if (ch === "'" && raw[i + 1] === "'") {
        i += 1;
      } else if (ch === "'") {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#" && (i === 0 || /\s/.test(raw[i - 1] ?? ""))) {
      return raw.slice(0, i).trimEnd();
    }
  }
  return raw.trimEnd();
}

/**
 * Parse a single YAML scalar token into a string or `null`.
 * @param {string} rawValue
 * @returns {string | null}
 */
function parseYamlScalar(rawValue) {
  const value = stripInlineComment(rawValue.trim());
  if (!value || value === "null" || value === "~") return null;
  if (value.startsWith('"')) {
    if (value.length < 2 || !value.endsWith('"')) {
      throw new Error(
        `Unterminated double-quoted string in frontmatter: ${value}`,
      );
    }
    try {
      const parsed = JSON.parse(value);
      if (typeof parsed === "string") return parsed;
    } catch {
      // Fall back to permissive escape decoding when YAML escapes appear.
    }
    return value.slice(1, -1).replace(/\\(["\\/bfnrt])/g, (_, ch) => {
      const map = /** @type {Record<string, string>} */ ({
        '"': '"',
        "\\": "\\",
        "/": "/",
        b: "\b",
        f: "\f",
        n: "\n",
        r: "\r",
        t: "\t",
      });
      return map[ch] ?? ch;
    });
  }
  if (value.startsWith("'")) {
    if (value.length < 2 || !value.endsWith("'")) {
      throw new Error(
        `Unterminated single-quoted string in frontmatter: ${value}`,
      );
    }
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

/**
 * Parse a YAML inline flow array such as `[a, "b, c", 'd']`.
 * @param {string} rawArray
 * @returns {string[]}
 */
function parseInlineArray(rawArray) {
  const trimmed = stripInlineComment(rawArray.trim());
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) {
    throw new Error(`Invalid inline array in frontmatter: ${rawArray}`);
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  /** @type {string[]} */
  const items = [];
  let current = "";
  let quote = /** @type {"'" | '"' | null} */ (null);
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i] ?? "";
    if (quote === '"') {
      current += ch;
      if (ch === "\\" && i + 1 < inner.length) {
        i += 1;
        current += inner[i] ?? "";
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }
    if (quote === "'") {
      current += ch;
      if (ch === "'" && inner[i + 1] === "'") {
        i += 1;
        current += "'";
      } else if (ch === "'") {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === ",") {
      const parsed = parseYamlScalar(current);
      if (parsed !== null && parsed !== "") items.push(parsed);
      current = "";
    } else {
      current += ch;
    }
  }
  if (quote !== null) {
    throw new Error(`Unterminated quoted item in inline array: ${rawArray}`);
  }
  const tail = parseYamlScalar(current);
  if (tail !== null && tail !== "") items.push(tail);
  return items;
}

/**
 * Consume an indented YAML block scalar (`|` or `>`).
 * @param {string[]} lines
 * @param {number} startIndex
 * @param {string} indicator
 * @returns {{ value: string, nextIndex: number }}
 */
function parseBlockScalar(lines, startIndex, indicator) {
  const folded = indicator.startsWith(">");
  const chomp = indicator.endsWith("-")
    ? "strip"
    : indicator.endsWith("+")
      ? "keep"
      : "clip";
  /** @type {string[]} */
  const rawLines = [];
  let index = startIndex;
  let baseIndent = -1;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (/^[ \t]*$/.test(line)) {
      rawLines.push("");
      index += 1;
      continue;
    }
    const indentMatch = /^([ ]+)/.exec(line);
    if (!indentMatch) break;
    const indent = (indentMatch[1] ?? "").length;
    if (baseIndent === -1) baseIndent = indent;
    if (indent < baseIndent) break;
    rawLines.push(line.slice(baseIndent));
    index += 1;
  }

  let trailingCount = 0;
  while (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
    trailingCount += 1;
  }

  let text = "";
  if (rawLines.length > 0) {
    if (!folded) {
      text = rawLines.join("\n");
    } else {
      const chunks = /** @type {string[]} */ ([]);
      let paragraph = /** @type {string[]} */ ([]);
      for (const line of rawLines) {
        if (line === "") {
          if (paragraph.length > 0) {
            chunks.push(paragraph.join(" "));
            paragraph = [];
          } else {
            chunks.push("");
          }
        } else {
          paragraph.push(line);
        }
      }
      if (paragraph.length > 0) chunks.push(paragraph.join(" "));
      text = chunks.join("\n\n");
    }
    if (chomp === "clip") text += "\n";
    else if (chomp === "keep") text += "\n".repeat(trailingCount + 1);
  } else if (chomp === "keep") {
    text = "\n".repeat(trailingCount);
  }

  return { value: text, nextIndex: index - 1 };
}

/**
 * Parse YAML frontmatter and Markdown body from a document string.
 * @param {string} markdown
 * @returns {{ hasFrontmatter: boolean, attributes: Record<string, string | string[] | null>, body: string }}
 */
export function parseFrontmatter(markdown) {
  const normalized = markdown.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n") && normalized !== "---") {
    return { hasFrontmatter: false, attributes: {}, body: normalized };
  }
  if (normalized === "---") {
    throw new Error("Unterminated YAML frontmatter");
  }

  let searchFrom = 3;
  let closeLineStart = -1;
  let closeLineEnd = -1;
  while (searchFrom < normalized.length) {
    const idx = normalized.indexOf("\n---", searchFrom);
    if (idx < 0) break;
    const afterMarker = idx + 4;
    const nextNewline = normalized.indexOf("\n", afterMarker);
    const tail =
      nextNewline < 0
        ? normalized.slice(afterMarker)
        : normalized.slice(afterMarker, nextNewline);
    if (/^[ \t]*$/.test(tail)) {
      closeLineStart = idx;
      closeLineEnd = nextNewline < 0 ? normalized.length : nextNewline + 1;
      break;
    }
    searchFrom = idx + 4;
  }

  if (closeLineStart < 0) {
    throw new Error("Unterminated YAML frontmatter");
  }

  const headerText = normalized.slice(4, closeLineStart);
  let body = normalized.slice(closeLineEnd);
  if (body.startsWith("\n")) body = body.slice(1);

  /** @type {Record<string, string | string[] | null>} */
  const attributes = {};
  const lines = headerText === "" ? [] : headerText.split("\n");

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const match = /^([A-Za-z0-9_-]+):(.*)$/.exec(line);
    if (!match) {
      throw new Error(`Invalid YAML frontmatter on line ${i + 1}: ${trimmed}`);
    }
    const key = match[1] ?? "";
    const rest = (match[2] ?? "").trim();

    if (
      rest === "|" ||
      rest === "|-" ||
      rest === "|+" ||
      rest === ">" ||
      rest === ">-" ||
      rest === ">+"
    ) {
      const block = parseBlockScalar(lines, i + 1, rest);
      attributes[key] = block.value;
      i = block.nextIndex;
      continue;
    }

    if (rest.startsWith("[")) {
      attributes[key] = parseInlineArray(rest);
      continue;
    }

    const strippedRest = stripInlineComment(rest);
    if (strippedRest === "") {
      /** @type {string[]} */
      const items = [];
      let sawItem = false;
      let j = i + 1;
      while (j < lines.length) {
        const nextLine = lines[j] ?? "";
        const nextTrimmed = nextLine.trim();
        if (!nextTrimmed || nextTrimmed.startsWith("#")) {
          j += 1;
          continue;
        }
        const itemMatch = /^[ \t]*-[ \t]*(.*)$/.exec(nextLine);
        if (!itemMatch) break;
        sawItem = true;
        const parsedItem = parseYamlScalar(itemMatch[1] ?? "");
        if (parsedItem !== null && parsedItem !== "") items.push(parsedItem);
        j += 1;
      }
      if (sawItem) {
        attributes[key] = items;
        i = j - 1;
      } else {
        attributes[key] = null;
      }
      continue;
    }

    attributes[key] = parseYamlScalar(rest);
  }

  return { hasFrontmatter: true, attributes, body };
}

/**
 * Whether a string contains ASCII control characters (including newline/tab).
 * @param {string} str
 * @returns {boolean}
 */
function hasControlChar(str) {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Format a scalar value safely for YAML output.
 * @param {string | null | undefined} value
 * @returns {string}
 */
export function formatYamlScalar(value) {
  if (value === null || value === undefined) return "null";
  const str = String(value);
  if (str === "") return '""';
  const needsQuotes =
    /^\s|\s$/.test(str) ||
    hasControlChar(str) ||
    /^(?:true|false|null|~|yes|no|on|off)$/i.test(str) ||
    /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(str) ||
    /^[-?:,[\]{}#&*!|>'"%@`]/.test(str) ||
    str.includes(": ") ||
    str.includes(" #") ||
    str.endsWith(":");
  return needsQuotes ? JSON.stringify(str) : str;
}

/**
 * Compute a stable SHA-256 hash of a post's editable content fields
 * (title, summary, status, tags, publishedAt, citationStyle, bibliography, body)
 * for 3-way local/remote fast-forward vs conflict detection.
 *
 * @param {Partial<PostRecord> & { body?: string, bibliography?: string | null, citationStyle?: string | null }} post
 * @returns {string}
 */
export function computePostSyncHash(post) {
  const extracted = extractCitationFrontmatter(
    typeof post?.body === "string" ? post.body : "",
  );
  const bibSource =
    typeof post?.bibliography === "string"
      ? post.bibliography
      : (extracted.bibliography ?? "");
  const rawStyle = post?.citationStyle ?? extracted.citationStyle;
  const tags = Array.isArray(post?.tags)
    ? post.tags.map((t) => String(t).trim()).filter(Boolean)
    : [];
  const publishedValue = post?.publishedAt
    ? parseDateTimeInput(String(post.publishedAt))
    : null;
  const publishedAt =
    publishedValue && !Number.isNaN(publishedValue.getTime())
      ? publishedValue.toISOString()
      : post?.publishedAt
        ? String(post.publishedAt).trim() || null
        : null;

  const payload = {
    title: String(post?.title ?? "").trim(),
    summary: String(post?.summary ?? "").trim(),
    status: String(post?.status ?? "draft").trim() || "draft",
    ...(post?.excludeFromRss === true ? { excludeFromRss: true } : {}),
    tags,
    publishedAt,
    citationStyle: normalizeCitationStyle(rawStyle),
    bibliography: normalizeBodyForCompare(bibSource),
    body: normalizeBodyForCompare(extracted.body),
  };

  return createHash("sha256")
    .update(JSON.stringify(payload), "utf8")
    .digest("hex");
}

/**
 * Serialize a post object into a Markdown document with YAML frontmatter.
 * Sidecar `.bib` files are used on disk by default; pass
 * `{ inlineBibliography: true }` when a self-contained single-file dump
 * (such as `get --raw` or `$EDITOR` temp files) is needed.
 * @param {PostRecord} post
 * @param {{ inlineBibliography?: boolean }} [options]
 * @returns {string}
 */
export function formatPostMarkdown(post, options = {}) {
  /** @type {string[]} */
  const lines = ["---"];
  if (post.id) lines.push(`id: ${formatYamlScalar(post.id)}`);
  if (post.slug) lines.push(`slug: ${formatYamlScalar(post.slug)}`);
  lines.push(`title: ${formatYamlScalar(post.title ?? "")}`);
  lines.push(`summary: ${formatYamlScalar(post.summary ?? "")}`);
  lines.push(`status: ${formatYamlScalar(post.status ?? "draft")}`);
  if (post.excludeFromRss === true) {
    lines.push("excludeFromRss: true");
  }

  const tags = Array.isArray(post.tags)
    ? post.tags.map((t) => String(t).trim()).filter(Boolean)
    : [];
  if (tags.length === 0) {
    lines.push("tags: []");
  } else {
    lines.push("tags:");
    for (const tag of tags) lines.push(`  - ${formatYamlScalar(tag)}`);
  }

  const publishedValue = post.publishedAt
    ? parseDateTimeInput(String(post.publishedAt))
    : null;
  const publishedIso =
    publishedValue && !Number.isNaN(publishedValue.getTime())
      ? publishedValue.toISOString()
      : post.publishedAt
        ? String(post.publishedAt)
        : null;
  lines.push(`publishedAt: ${formatYamlScalar(publishedIso)}`);

  const extracted = extractCitationFrontmatter(post.body ?? "");
  const bibSource =
    typeof post.bibliography === "string"
      ? post.bibliography
      : (extracted.bibliography ?? "");
  const rawBibliography = bibSource.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  const hasBib = rawBibliography.trim().length > 0;
  const rawStyle = post.citationStyle ?? extracted.citationStyle;
  if (rawStyle) {
    const normalizedStyle = normalizeCitationStyle(rawStyle);
    if (normalizedStyle !== "apa" || hasBib) {
      lines.push(`citationStyle: ${formatYamlScalar(normalizedStyle)}`);
    }
  }
  if (options?.inlineBibliography === true && hasBib) {
    lines.push("bibliography: |-");
    for (const line of rawBibliography.split("\n")) {
      lines.push(line === "" ? "" : `  ${line}`);
    }
  }

  const translationStatus =
    post.translationStatus ??
    (post.sourceLocale || post.translations !== undefined
      ? translationStatusOf(post)
      : undefined);

  const syncedHash =
    typeof post.syncedHash === "string" && post.syncedHash.trim()
      ? post.syncedHash.trim()
      : undefined;

  if (post.sourceLocale || translationStatus || post.updatedAt || syncedHash) {
    lines.push("# Read-only metadata (refreshed on pull/push)");
    if (post.sourceLocale) {
      lines.push(`sourceLocale: ${formatYamlScalar(post.sourceLocale)}`);
    }
    if (translationStatus) {
      lines.push(`translationStatus: ${formatYamlScalar(translationStatus)}`);
    }
    if (post.updatedAt) {
      lines.push(`updatedAt: ${formatYamlScalar(post.updatedAt)}`);
    }
    if (syncedHash) {
      lines.push(`syncedHash: ${formatYamlScalar(syncedHash)}`);
    }
  }

  lines.push("---");
  const normalizedBody = extracted.body
    .replace(/\r\n/g, "\n")
    .replace(/\n+$/, "");
  return `${lines.join("\n")}\n\n${normalizedBody ? `${normalizedBody}\n` : ""}`;
}

/**
 * Extract normalized post fields from a Markdown file with optional frontmatter.
 * @param {string} markdown
 * @returns {{
 *   hasFrontmatter: boolean,
 *   id: string | undefined,
 *   slug: string | undefined,
 *   updatedAt: string | undefined,
 *   syncedHash: string | undefined,
 *   title: string | undefined,
 *   summary: string | undefined,
 *   status: PostStatus | undefined,
 *   excludeFromRss: boolean | undefined,
 *   tags: string[] | undefined,
 *   publishedAt: string | null | undefined,
 *   hasPublishedAt: boolean,
 *   citationStyle: CitationStyle | undefined,
 *   bibliography: string | undefined,
 *   body: string,
 * }}
 */
export function extractPostFromMarkdown(markdown) {
  const { hasFrontmatter, attributes, body } = parseFrontmatter(markdown);
  if (!hasFrontmatter) {
    return {
      hasFrontmatter: false,
      id: undefined,
      slug: undefined,
      updatedAt: undefined,
      syncedHash: undefined,
      title: undefined,
      summary: undefined,
      status: undefined,
      excludeFromRss: undefined,
      tags: undefined,
      publishedAt: undefined,
      hasPublishedAt: false,
      citationStyle: undefined,
      bibliography: undefined,
      body,
    };
  }

  const strOrUndef = (/** @type {string} */ key) => {
    const val = attributes[key];
    if (typeof val !== "string") return undefined;
    const trimmed = val.trim();
    return trimmed || undefined;
  };

  let title = /** @type {string | undefined} */ (undefined);
  if ("title" in attributes) {
    title =
      attributes.title === null
        ? ""
        : Array.isArray(attributes.title)
          ? attributes.title.join(" ").trim()
          : attributes.title.trim();
  }

  let summary = /** @type {string | undefined} */ (undefined);
  if ("summary" in attributes) {
    summary =
      attributes.summary === null
        ? ""
        : Array.isArray(attributes.summary)
          ? attributes.summary.join(" ").trim()
          : attributes.summary.trim();
  }

  let status = /** @type {PostStatus | undefined} */ (undefined);
  if ("status" in attributes && attributes.status !== null) {
    if (Array.isArray(attributes.status)) {
      throw new Error("Frontmatter `status` must be a string");
    }
    const rawStatus = attributes.status.trim();
    if (!POST_STATUSES.includes(/** @type {PostStatus} */ (rawStatus))) {
      throw new Error(
        `Invalid frontmatter status "${rawStatus}". Expected one of: ${POST_STATUSES.join(", ")}`,
      );
    }
    status = /** @type {PostStatus} */ (rawStatus);
  }

  let excludeFromRss = /** @type {boolean | undefined} */ (undefined);
  if ("excludeFromRss" in attributes) {
    const rawExclude = attributes.excludeFromRss;
    if (Array.isArray(rawExclude)) {
      throw new Error("Frontmatter `excludeFromRss` must be a boolean");
    }
    if (rawExclude === null) {
      excludeFromRss = false;
    } else {
      const normalizedExclude = rawExclude.trim().toLowerCase();
      if (normalizedExclude === "true") {
        excludeFromRss = true;
      } else if (normalizedExclude === "false" || normalizedExclude === "") {
        excludeFromRss = false;
      } else {
        throw new Error(
          `Invalid frontmatter excludeFromRss "${rawExclude}". Expected true or false`,
        );
      }
    }
  }

  let tags = /** @type {string[] | undefined} */ (undefined);
  if ("tags" in attributes) {
    const rawTags = attributes.tags;
    if (rawTags === null) {
      tags = [];
    } else if (Array.isArray(rawTags)) {
      tags = rawTags.map((item) => item.trim()).filter(Boolean);
    } else {
      tags = rawTags
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    }
  }

  const hasPublishedAt = "publishedAt" in attributes;
  let publishedAt = /** @type {string | null | undefined} */ (undefined);
  if (hasPublishedAt) {
    const rawPublished = attributes.publishedAt;
    if (
      rawPublished === null ||
      (typeof rawPublished === "string" && rawPublished.trim() === "")
    ) {
      publishedAt = null;
    } else if (typeof rawPublished === "string") {
      const parsed = parseDateTimeInput(rawPublished);
      if (Number.isNaN(parsed.getTime())) {
        throw new Error(`Invalid frontmatter publishedAt: "${rawPublished}"`);
      }
      publishedAt = parsed.toISOString();
    } else {
      throw new Error(
        "Frontmatter `publishedAt` must be a date string or null",
      );
    }
  }

  let citationStyle = /** @type {CitationStyle | undefined} */ (undefined);
  if ("citationStyle" in attributes && attributes.citationStyle !== null) {
    if (Array.isArray(attributes.citationStyle)) {
      throw new Error("Frontmatter `citationStyle` must be a string");
    }
    const rawStyle = attributes.citationStyle.trim().toLowerCase();
    if (rawStyle) {
      if (!CITATION_STYLES.includes(/** @type {CitationStyle} */ (rawStyle))) {
        throw new Error(
          `Invalid frontmatter citationStyle "${rawStyle}". Expected one of: ${CITATION_STYLES.join(", ")}`,
        );
      }
      citationStyle = /** @type {CitationStyle} */ (rawStyle);
    }
  }

  let bibliography = /** @type {string | undefined} */ (undefined);
  if ("bibliography" in attributes) {
    if (Array.isArray(attributes.bibliography)) {
      throw new Error("Frontmatter `bibliography` must be a string");
    }
    bibliography =
      attributes.bibliography === null
        ? ""
        : attributes.bibliography.replace(/\r\n?/g, "\n");
  }

  const innerCitations = extractCitationFrontmatter(body);
  const cleanBody =
    innerCitations.frontmatter !== null ? innerCitations.body : body;
  if (bibliography === undefined && innerCitations.bibliography !== null) {
    bibliography = innerCitations.bibliography;
  }
  if (citationStyle === undefined && innerCitations.citationStyle !== null) {
    citationStyle = innerCitations.citationStyle;
  }

  return {
    hasFrontmatter: true,
    id: strOrUndef("id"),
    slug: strOrUndef("slug"),
    updatedAt: strOrUndef("updatedAt"),
    syncedHash: strOrUndef("syncedHash"),
    title,
    summary,
    status,
    excludeFromRss,
    tags,
    publishedAt,
    hasPublishedAt,
    citationStyle,
    bibliography,
    body: cleanBody,
  };
}

/**
 * Determine whether an image destination should be treated as a local file to upload.
 * @param {string} dest
 * @returns {boolean}
 */
export function isLocalImageTarget(dest) {
  if (!dest) return false;
  if (/^(?:https?:|data:|blob:|file:|studio-asset:|\/\/)/i.test(dest)) {
    return false;
  }
  if (dest.startsWith("/") || dest.startsWith("#")) return false;
  return true;
}

/**
 * Find non-code-block Markdown image links referencing local relative file paths.
 * @param {string} markdownBody
 * @returns {LocalImageRef[]}
 */
export function findLocalImages(markdownBody) {
  const text = markdownBody.replace(/\r\n/g, "\n");
  /** @type {LocalImageRef[]} */
  const refs = [];

  let i = 0;
  let atLineStart = true;
  /** @type {{ char: string, count: number } | null} */
  let fence = null;
  let inlineBackticks = 0;

  while (i < text.length) {
    if (atLineStart) {
      const restOfLine = text.slice(i);
      const fenceMatch = /^ {0,3}(`{3,}|~{3,})([^\n]*)/.exec(restOfLine);
      if (fenceMatch) {
        const marker = fenceMatch[1] ?? "";
        const char = marker[0] ?? "`";
        const count = marker.length;
        const tail = (fenceMatch[2] ?? "").trim();
        if (!fence) {
          if (!(char === "`" && tail.includes("`"))) {
            fence = { char, count };
          }
        } else if (fence.char === char && count >= fence.count && tail === "") {
          fence = null;
        }
        const newlineIdx = text.indexOf("\n", i);
        if (newlineIdx < 0) break;
        i = newlineIdx + 1;
        atLineStart = true;
        continue;
      }
    }

    const ch = text[i] ?? "";
    if (fence) {
      if (ch === "\n") atLineStart = true;
      else atLineStart = false;
      i += 1;
      continue;
    }

    if (ch === "`") {
      let count = 0;
      while (text[i + count] === "`") count += 1;
      if (inlineBackticks === 0) {
        inlineBackticks = count;
      } else if (inlineBackticks === count) {
        inlineBackticks = 0;
      }
      i += count;
      atLineStart = false;
      continue;
    }

    if (inlineBackticks > 0) {
      if (ch === "\n") {
        if (text[i + 1] === "\n") inlineBackticks = 0;
        atLineStart = true;
      } else {
        atLineStart = false;
      }
      i += 1;
      continue;
    }

    if (ch === "\\" && i + 1 < text.length) {
      i += 2;
      atLineStart = false;
      continue;
    }

    if (ch === "!" && text[i + 1] === "[") {
      // Scan alt text up to unescaped closing `]`
      let altEnd = i + 2;
      while (altEnd < text.length) {
        const ac = text[altEnd];
        if (ac === "\\") {
          altEnd += 2;
          continue;
        }
        if (ac === "\n" || ac === "]") break;
        altEnd += 1;
      }
      if (text[altEnd] === "]" && text[altEnd + 1] === "(") {
        const parenStart = altEnd + 2;
        let pos = parenStart;
        while (pos < text.length && (text[pos] === " " || text[pos] === "\t")) {
          pos += 1;
        }
        let destStart = pos;
        let destEnd = pos;
        let rawPath = "";
        let ok = false;

        if (text[pos] === "<") {
          const closeAngle = text.indexOf(">", pos + 1);
          const nextNl = text.indexOf("\n", pos + 1);
          if (closeAngle > pos && (nextNl < 0 || closeAngle < nextNl)) {
            rawPath = text.slice(pos + 1, closeAngle).trim();
            destStart = pos;
            destEnd = closeAngle + 1;
            pos = closeAngle + 1;
            ok = true;
          }
        } else {
          let depth = 0;
          while (pos < text.length) {
            const dc = text[pos];
            if (dc === "\\" && pos + 1 < text.length) {
              pos += 2;
              continue;
            }
            if (dc === "(") {
              depth += 1;
            } else if (dc === ")") {
              if (depth === 0) break;
              depth -= 1;
            } else if (dc === " " || dc === "\t" || dc === "\n") {
              break;
            }
            pos += 1;
          }
          destEnd = pos;
          rawPath = text
            .slice(destStart, destEnd)
            .replace(/\\([ ()\\])/g, "$1");
          ok = rawPath.length > 0;
        }

        if (ok) {
          let tailPos = pos;
          while (
            tailPos < text.length &&
            (text[tailPos] === " " || text[tailPos] === "\t")
          ) {
            tailPos += 1;
          }
          let closeParen = -1;
          let titlePart = "";
          if (text[tailPos] === ")") {
            closeParen = tailPos;
          } else if (text[tailPos] === '"' || text[tailPos] === "'") {
            const tQuote = text[tailPos];
            let tEnd = tailPos + 1;
            while (tEnd < text.length) {
              if (text[tEnd] === "\\" && tQuote === '"') {
                tEnd += 2;
                continue;
              }
              if (text[tEnd] === "\n" || text[tEnd] === tQuote) break;
              tEnd += 1;
            }
            if (text[tEnd] === tQuote) {
              titlePart = text.slice(tailPos, tEnd + 1);
              let afterTitle = tEnd + 1;
              while (
                afterTitle < text.length &&
                (text[afterTitle] === " " || text[afterTitle] === "\t")
              ) {
                afterTitle += 1;
              }
              if (text[afterTitle] === ")") closeParen = afterTitle;
            }
          }

          if (closeParen >= 0 && isLocalImageTarget(rawPath)) {
            refs.push({
              start: i,
              end: closeParen + 1,
              destStart,
              destEnd,
              alt: text.slice(i + 2, altEnd),
              rawPath,
              titlePart,
            });
            i = closeParen + 1;
            atLineStart = false;
            continue;
          }
        }
      }
    }

    atLineStart = ch === "\n";
    i += 1;
  }

  return refs;
}

/**
 * Replace local image destinations found by {@link findLocalImages} with uploaded URLs.
 * @param {string} markdownBody
 * @param {Map<string, string> | Record<string, string>} urlByRawPath
 * @returns {{ body: string, rewrittenCount: number }}
 */
export function rewriteMarkdownImages(markdownBody, urlByRawPath) {
  const normalized = markdownBody.replace(/\r\n/g, "\n");
  const lookup = (/** @type {string} */ key) =>
    urlByRawPath instanceof Map ? urlByRawPath.get(key) : urlByRawPath[key];
  const refs = findLocalImages(normalized);
  if (refs.length === 0) return { body: normalized, rewrittenCount: 0 };

  let output = normalized;
  let rewrittenCount = 0;
  for (let idx = refs.length - 1; idx >= 0; idx -= 1) {
    const ref = refs[idx];
    if (!ref) continue;
    const uploadedUrl = lookup(ref.rawPath);
    if (!uploadedUrl) continue;
    output =
      output.slice(0, ref.destStart) + uploadedUrl + output.slice(ref.destEnd);
    rewrittenCount += 1;
  }
  return { body: output, rewrittenCount };
}
