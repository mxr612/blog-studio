import { createHash } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import net from "node:net";
import { splitBibtexEntries } from "@mxr612/blog-cli/bibtex";

const DEFAULT_TIMEOUT_MS = 12_000;
const MAX_REDIRECTS = 5;
const MAX_BODY_BYTES = 512 * 1024;
const MAX_EXCERPT_CHARS = 600;
const USER_AGENT = "BlogStudio/2.2 (+https://github.com/mxr612/blog-studio)";

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "by",
  "for",
  "from",
  "in",
  "into",
  "is",
  "of",
  "on",
  "or",
  "the",
  "to",
  "via",
  "with",
]);

function isPrivateOrReservedIpv4(ip) {
  const parts = ip.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function parseIpv6ToWords(ip) {
  const withoutZone = ip.split("%")[0]?.toLowerCase() ?? "";
  if (!withoutZone) return null;

  let working = withoutZone;
  const lastColon = working.lastIndexOf(":");
  if (lastColon >= 0 && working.slice(lastColon + 1).includes(".")) {
    const ipv4Part = working.slice(lastColon + 1);
    if (!net.isIPv4(ipv4Part)) return null;
    const octets = ipv4Part.split(".").map((n) => Number(n));
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const dblIdx = working.indexOf("::");
  if (dblIdx >= 0 && working.indexOf("::", dblIdx + 2) >= 0) {
    return null;
  }

  let head = [];
  let tail = [];
  if (dblIdx >= 0) {
    const left = working.slice(0, dblIdx);
    const right = working.slice(dblIdx + 2);
    head = left ? left.split(":") : [];
    tail = right ? right.split(":") : [];
    if (head.length + tail.length >= 8) return null;
  } else {
    head = working.split(":");
    if (head.length !== 8) return null;
  }

  const missing = 8 - (head.length + tail.length);
  const full = [...head, ...Array(Math.max(0, missing)).fill("0"), ...tail];
  if (full.length !== 8) return null;

  const words = [];
  for (const part of full) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    words.push(Number.parseInt(part, 16));
  }
  return words;
}

function isPrivateOrReservedIp(rawIp) {
  const ip = String(rawIp ?? "").trim().split("%")[0] ?? "";
  const ipVersion = net.isIP(ip);
  if (ipVersion === 4) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (ipVersion === 6) {
    const words = parseIpv6ToWords(ip);
    if (!words) return true;
    const isAllZeroPrefix =
      words[0] === 0 &&
      words[1] === 0 &&
      words[2] === 0 &&
      words[3] === 0 &&
      words[4] === 0;
    // Unspecified (::) and loopback (::1)
    if (isAllZeroPrefix && words[5] === 0 && words[6] === 0 && (words[7] === 0 || words[7] === 1)) {
      return true;
    }
    // IPv4-mapped (::ffff:a.b.c.d) or IPv4-compatible (::a.b.c.d)
    if (isAllZeroPrefix && (words[5] === 0xffff || words[5] === 0)) {
      const a = (words[6] >> 8) & 0xff;
      const b = words[6] & 0xff;
      const c = (words[7] >> 8) & 0xff;
      const d = words[7] & 0xff;
      return isPrivateOrReservedIpv4(`${a}.${b}.${c}.${d}`);
    }
    // Unique local (fc00::/7)
    if ((words[0] & 0xfe00) === 0xfc00) return true;
    // Link-local (fe80::/10)
    if ((words[0] & 0xffc0) === 0xfe80) return true;
    // Multicast (ff00::/8)
    if ((words[0] & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

/**
 * Validate that a URL uses http(s) and does not resolve to localhost or
 * private/loopback/link-local addresses.
 * @param {string} rawUrl
 * @param {{ lookupImpl?: (hostname: string, opts: { all: true }) => Promise<Array<{ address: string }>> | { address: string }, skipDns?: boolean }} [options]
 * @returns {Promise<URL>}
 */
export async function assertSafePublicUrl(rawUrl, options = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl ?? "").trim());
  } catch {
    throw new Error(`无效的 URL：${String(rawUrl ?? "")}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`不支持的协议「${parsed.protocol}」，仅允许 http:// 或 https://`);
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "0.0.0.0"
  ) {
    throw new Error(`安全策略禁止访问内网或本机地址：${parsed.hostname}`);
  }

  if (net.isIP(host) !== 0) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error(`安全策略禁止访问内网或保留 IP 地址：${host}`);
    }
    return parsed;
  }

  if (options.skipDns && !options.lookupImpl) {
    return parsed;
  }

  const lookupFn = options.lookupImpl ?? dnsLookup;
  let records;
  try {
    records = await lookupFn(host, { all: true });
  } catch (error) {
    throw new Error(
      `域名解析失败（${host}）：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const addrList = Array.isArray(records) ? records : records ? [records] : [];
  if (addrList.length === 0) {
    throw new Error(`域名未返回有效 IP 地址：${host}`);
  }
  for (const item of addrList) {
    const address = typeof item === "string" ? item : item?.address;
    if (!address || isPrivateOrReservedIp(address)) {
      throw new Error(`安全策略禁止访问解析到内网/保留 IP 的域名：${host}`);
    }
  }
  return parsed;
}

function createLinkedAbortController(timeoutMs, externalSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`请求超时（>${timeoutMs}ms）`));
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new Error("请求已取消"));
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const cleanup = () => {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  };
  return { signal: controller.signal, cleanup };
}

async function readBoundedTextResponse(response, maxBytes = MAX_BODY_BYTES) {
  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    let truncated = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        const remaining = maxBytes - totalBytes;
        if (remaining <= 0) {
          truncated = true;
          await reader.cancel().catch(() => {});
          break;
        }
        if (value.byteLength > remaining) {
          chunks.push(Buffer.from(value.subarray(0, remaining)));
          totalBytes += remaining;
          truncated = true;
          await reader.cancel().catch(() => {});
          break;
        }
        chunks.push(Buffer.from(value));
        totalBytes += value.byteLength;
      }
    } finally {
      reader.releaseLock?.();
    }
    return {
      text: Buffer.concat(chunks, totalBytes).toString("utf8"),
      truncated,
      byteLength: totalBytes,
    };
  }

  const rawText = await response.text();
  const buf = Buffer.from(rawText, "utf8");
  if (buf.byteLength > maxBytes) {
    return {
      text: buf.subarray(0, maxBytes).toString("utf8"),
      truncated: true,
      byteLength: maxBytes,
    };
  }
  return {
    text: rawText,
    truncated: false,
    byteLength: buf.byteLength,
  };
}

async function safeFetchText(initialUrl, options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const skipDns = Boolean(options.fetchImpl) && !options.lookupImpl;
  const timeoutMs = Math.max(
    1000,
    Number(options.timeoutMs ?? DEFAULT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS,
  );
  const { signal, cleanup } = createLinkedAbortController(
    timeoutMs,
    options.signal,
  );

  try {
    let currentUrl = String(initialUrl);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      await assertSafePublicUrl(currentUrl, {
        lookupImpl: options.lookupImpl,
        skipDns,
      });

      const res = await fetchImpl(currentUrl, {
        method: "GET",
        headers: {
          "User-Agent": USER_AGENT,
          ...(options.headers ?? {}),
        },
        redirect: "manual",
        signal,
      });

      if (
        res.status === 301 ||
        res.status === 302 ||
        res.status === 303 ||
        res.status === 307 ||
        res.status === 308
      ) {
        const loc = res.headers?.get?.("location");
        if (!loc) {
          throw new Error(`HTTP ${res.status} 缺少 Location 重定向头`);
        }
        if (hop >= MAX_REDIRECTS) {
          throw new Error(`重定向次数超过上限（${MAX_REDIRECTS} 次）`);
        }
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }

      const body = await readBoundedTextResponse(res, MAX_BODY_BYTES);
      const contentType = String(res.headers?.get?.("content-type") ?? "").toLowerCase();
      return {
        ok: res.ok,
        status: res.status,
        url: res.url || currentUrl,
        contentType,
        ...body,
      };
    }

    throw new Error(`重定向次数超过上限（${MAX_REDIRECTS} 次）`);
  } finally {
    cleanup();
  }
}

function decodeHtmlEntities(input) {
  return String(input ?? "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    });
}

function cleanText(input) {
  return decodeHtmlEntities(String(input ?? ""))
    .replace(/\s+/g, " ")
    .trim();
}

function clipExcerpt(text, maxChars = MAX_EXCERPT_CHARS) {
  const clean = cleanText(text);
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

function escapeBibValue(value) {
  return String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\\/g, "\\textbackslash{}")
    .replace(/([{}$%&#_])/g, "\\$1");
}

function escapeBibVerbatimValue(value, { isUrl = false } = {}) {
  const cleaned = String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (isUrl) {
    return cleaned.replace(/\{/g, "%7B").replace(/\}/g, "%7D");
  }
  return cleaned.replace(/[{}]/g, "");
}

function extractYear(raw) {
  const match = /\b(1[6-9]\d{2}|20\d{2}|21\d{2})\b/.exec(String(raw ?? ""));
  return match?.[1] ?? "";
}

function normalizeAuthorSurname(authorStr) {
  const clean = cleanText(authorStr);
  if (!clean) return "";
  if (clean.includes(",")) {
    return clean.split(",")[0]?.trim() ?? "";
  }
  const parts = clean.split(/\s+/).filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

function toAsciiSlugToken(raw) {
  return String(raw ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

function extractHostSlug(urlStr) {
  try {
    const host = new URL(urlStr).hostname.toLowerCase().replace(/^www\./, "");
    const parts = host.split(".").filter(Boolean);
    const core =
      parts.length >= 2 ? parts[parts.length - 2] : (parts[0] ?? "ref");
    return toAsciiSlugToken(core) || "ref";
  } catch {
    return "ref";
  }
}

function extractTitleSlugWord(title) {
  const normalized = String(title ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  const words = normalized.match(/[a-z0-9]{2,}/g) ?? [];
  for (const w of words) {
    if (!STOP_WORDS.has(w)) return w.slice(0, 14);
  }
  return words[0]?.slice(0, 14) ?? "";
}

function synthesizeCiteKey({ authors = [], year = "", title = "", venue = "", url = "" }) {
  const surnameRaw = authors[0] ? normalizeAuthorSurname(authors[0]) : "";
  let head = toAsciiSlugToken(surnameRaw);
  if (!head) {
    head = toAsciiSlugToken(venue) || extractHostSlug(url);
  }
  if (!head || !/^[a-z]/.test(head)) {
    head = `ref${head}`;
  }
  const yearToken = extractYear(year);
  let wordToken = extractTitleSlugWord(title);
  if (!wordToken) {
    const seed = `${title}|${url}|${authors.join(",")}`;
    wordToken = createHash("sha1").update(seed).digest("hex").slice(0, 6);
  }
  const candidate = `${head}${yearToken}${wordToken}`.replace(/[^a-z0-9_:-]/g, "");
  return candidate || "ref_entry";
}

function isCleanCiteKey(key) {
  const trimmed = String(key ?? "").trim();
  if (!trimmed) return false;
  if (/^10\./.test(trimmed) || trimmed.includes("/") || /^https?:/i.test(trimmed)) {
    return false;
  }
  return /^[A-Za-z][A-Za-z0-9_:-]{1,63}$/.test(trimmed);
}

function rewriteBibtexKey(rawEntry, nextKey) {
  return String(rawEntry ?? "").replace(
    /^(@[A-Za-z]+\s*[{(])\s*[^,\s{}()]+/,
    `$1${nextKey}`,
  );
}

function extractBibField(raw, fieldName) {
  const re = new RegExp(
    `(?:^|[,\\n\\s])${fieldName}\\s*=\\s*(?:\\{([\\s\\S]*?)\\}|"([\\s\\S]*?)")`,
    "i",
  );
  const m = re.exec(raw);
  const val = m?.[1] ?? m?.[2] ?? "";
  return val.replace(/\s+/g, " ").trim();
}

function buildBibtexEntry({
  entryType = "misc",
  key,
  title,
  authors = [],
  year = "",
  journal = "",
  booktitle = "",
  publisher = "",
  volume = "",
  number = "",
  pages = "",
  doi = "",
  url = "",
  eprint = "",
  archivePrefix = "",
  howpublished = "",
}) {
  const safeKey = isCleanCiteKey(key)
    ? key
    : synthesizeCiteKey({ authors, year, title, venue: journal || booktitle || publisher, url });
  const lines = [`@${entryType}{${safeKey},`];
  const fields = [];
  if (title) fields.push(`  title = {${escapeBibValue(title)}}`);
  if (authors.length > 0) {
    fields.push(`  author = {${authors.map(escapeBibValue).join(" and ")}}`);
  }
  if (year) fields.push(`  year = {${escapeBibValue(year)}}`);
  if (journal) fields.push(`  journal = {${escapeBibValue(journal)}}`);
  if (booktitle) fields.push(`  booktitle = {${escapeBibValue(booktitle)}}`);
  if (publisher) fields.push(`  publisher = {${escapeBibValue(publisher)}}`);
  if (volume) fields.push(`  volume = {${escapeBibValue(volume)}}`);
  if (number) fields.push(`  number = {${escapeBibValue(number)}}`);
  if (pages) fields.push(`  pages = {${escapeBibValue(pages)}}`);
  if (doi) fields.push(`  doi = {${escapeBibVerbatimValue(doi)}}`);
  if (eprint) fields.push(`  eprint = {${escapeBibVerbatimValue(eprint)}}`);
  if (archivePrefix) {
    fields.push(`  archivePrefix = {${escapeBibValue(archivePrefix)}}`);
  }
  if (howpublished) {
    fields.push(`  howpublished = {${escapeBibValue(howpublished)}}`);
  }
  if (url) fields.push(`  url = {${escapeBibVerbatimValue(url, { isUrl: true })}}`);

  const bib = `${lines[0]}\n${fields.join(",\n")}\n}`;
  const parsed = splitBibtexEntries(bib);
  if (parsed.entries.length === 0) {
    throw new Error("生成的 BibTeX 无法通过语法校验");
  }
  return { key: parsed.entries[0].key, bibtex: parsed.entries[0].raw };
}

function classifyReferenceInput(rawInput) {
  const trimmed = String(rawInput ?? "").trim();
  if (!trimmed) {
    throw new Error("请提供非空的 URL、DOI 或 arXiv 编号。");
  }

  // doi:10.xxxx/...
  const doiScheme = /^doi:\s*(10\.\d{4,9}\/\S+)$/i.exec(trimmed);
  if (doiScheme?.[1]) {
    return { kind: "doi", doi: doiScheme[1].replace(/[.,;)]+$/, "") };
  }

  // Bare DOI
  if (/^10\.\d{4,9}\/\S+$/i.test(trimmed)) {
    return { kind: "doi", doi: trimmed.replace(/[.,;)]+$/, "") };
  }

  // arXiv:2301.00001 or arXiv:hep-th/9901001
  const arxivIdMatch =
    /^arxiv:\s*([a-z-]+(?:\.[a-z-]+)?\/\d{7}(?:v\d+)?|\d{4}\.\d{4,5}(?:v\d+)?)$/i.exec(
      trimmed,
    );
  if (arxivIdMatch?.[1]) {
    return { kind: "arxiv", arxivId: arxivIdMatch[1] };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`无法识别的链接或文献标识：${trimmed}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`不支持的协议「${parsed.protocol}」，仅允许 http:// 或 https://`);
  }

  const host = parsed.hostname.toLowerCase();
  if (host === "doi.org" || host === "dx.doi.org") {
    const rawPath = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
    if (/^10\.\d{4,9}\/\S+$/i.test(rawPath)) {
      return { kind: "doi", doi: rawPath };
    }
  }

  if (host === "arxiv.org" || host === "export.arxiv.org") {
    const arxUrlMatch =
      /^\/(?:abs|pdf|html)\/([a-z-]+(?:\.[a-z-]+)?\/\d{7}(?:v\d+)?|\d{4}\.\d{4,5}(?:v\d+)?)(?:\.pdf)?\/?$/i.exec(
        parsed.pathname,
      );
    if (arxUrlMatch?.[1]) {
      return { kind: "arxiv", arxivId: arxUrlMatch[1] };
    }
  }

  return { kind: "url", url: parsed.toString() };
}

function encodeDoiPath(doi) {
  return String(doi)
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function formatAuthorsFromCrossref(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const a of list) {
    if (!a || typeof a !== "object") continue;
    const family = cleanText(a.family);
    const given = cleanText(a.given);
    if (family && given) out.push(`${family}, ${given}`);
    else if (family) out.push(family);
    else if (a.name) out.push(cleanText(a.name));
  }
  return out;
}

function crossrefTypeToBib(type) {
  switch (String(type ?? "").toLowerCase()) {
    case "journal-article":
      return "article";
    case "proceedings-article":
      return "inproceedings";
    case "book":
    case "monograph":
    case "edited-book":
      return "book";
    case "book-chapter":
    case "book-section":
      return "incollection";
    default:
      return "misc";
  }
}

async function fetchDoiMetadata(doi, options = {}) {
  const encoded = encodeDoiPath(doi);
  const doiUrl = `https://doi.org/${encoded}`;

  // 1. Try DOI content negotiation for BibTeX
  try {
    const bibRes = await safeFetchText(doiUrl, {
      ...options,
      headers: {
        Accept: "application/x-bibtex; charset=utf-8, text/bibliography; style=bibtex; q=0.8",
      },
    });
    if (bibRes.ok) {
      const parsed = splitBibtexEntries(bibRes.text);
      if (parsed.entries.length > 0) {
        const entry = parsed.entries[0];
        const title = cleanText(extractBibField(entry.raw, "title").replace(/[{}]/g, ""));
        const authorRaw = extractBibField(entry.raw, "author");
        const authors = authorRaw
          ? authorRaw.split(/\s+and\s+/i).map((a) => cleanText(a.replace(/[{}]/g, ""))).filter(Boolean)
          : [];
        const year = extractYear(extractBibField(entry.raw, "year"));
        const venue = cleanText(
          (
            extractBibField(entry.raw, "journal") ||
            extractBibField(entry.raw, "booktitle") ||
            extractBibField(entry.raw, "publisher")
          ).replace(/[{}]/g, ""),
        );
        const resolvedUrl =
          cleanText(extractBibField(entry.raw, "url").replace(/[{}]/g, "")) ||
          doiUrl;
        const resolvedDoi =
          cleanText(extractBibField(entry.raw, "doi").replace(/[{}]/g, "")) || doi;
        const key = isCleanCiteKey(entry.key)
          ? entry.key
          : synthesizeCiteKey({ authors, year, title, venue, url: resolvedUrl });
        const rawBib = key === entry.key ? entry.raw : rewriteBibtexKey(entry.raw, key);
        return {
          ok: true,
          source: "doi",
          url: resolvedUrl,
          doi: resolvedDoi,
          title,
          authors,
          year,
          venue,
          excerpt: "",
          suggestedKey: key,
          suggestedBibtex: rawBib,
        };
      }
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes("安全策略")) {
      throw error;
    }
  }

  // 2. Fallback to Crossref JSON API
  const crRes = await safeFetchText(`https://api.crossref.org/works/${encoded}`, {
    ...options,
    headers: { Accept: "application/json" },
  });
  if (!crRes.ok) {
    throw new Error(`DOI 解析失败（HTTP ${crRes.status}）：${doi}`);
  }
  let payload;
  try {
    payload = JSON.parse(crRes.text);
  } catch {
    throw new Error(`Crossref 返回了无效的 JSON：${doi}`);
  }
  const msg = payload?.message;
  if (!msg || typeof msg !== "object") {
    throw new Error(`Crossref 未找到 DOI 记录：${doi}`);
  }

  const title = cleanText(Array.isArray(msg.title) ? msg.title[0] : msg.title);
  const authors = formatAuthorsFromCrossref(msg.author);
  const dateParts =
    msg["published-print"]?.["date-parts"]?.[0] ??
    msg["published-online"]?.["date-parts"]?.[0] ??
    msg.issued?.["date-parts"]?.[0] ??
    msg.created?.["date-parts"]?.[0];
  const year = dateParts?.[0] ? String(dateParts[0]) : "";
  const containerTitle = cleanText(
    Array.isArray(msg["container-title"])
      ? msg["container-title"][0]
      : msg["container-title"],
  );
  const publisher = cleanText(msg.publisher);
  const venue = containerTitle || publisher;
  const entryType = crossrefTypeToBib(msg.type);
  const resolvedUrl = cleanText(msg.URL) || doiUrl;
  const key = synthesizeCiteKey({ authors, year, title, venue, url: resolvedUrl });
  const built = buildBibtexEntry({
    entryType,
    key,
    title,
    authors,
    year,
    journal: entryType === "article" ? containerTitle : "",
    booktitle: entryType === "inproceedings" || entryType === "incollection" ? containerTitle : "",
    publisher,
    volume: cleanText(msg.volume),
    number: cleanText(msg.issue),
    pages: cleanText(msg.page),
    doi: cleanText(msg.DOI) || doi,
    url: resolvedUrl,
  });

  return {
    ok: true,
    source: "doi",
    url: resolvedUrl,
    doi: cleanText(msg.DOI) || doi,
    title,
    authors,
    year,
    venue,
    excerpt: msg.abstract ? clipExcerpt(String(msg.abstract).replace(/<[^>]+>/g, " ")) : "",
    suggestedKey: built.key,
    suggestedBibtex: built.bibtex,
  };
}

function extractXmlTag(xml, tagName) {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "i");
  const m = re.exec(xml);
  return m?.[1] ? cleanText(m[1]) : "";
}

async function fetchArxivMetadata(arxivId, options = {}) {
  const apiUrl = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivId)}`;
  const res = await safeFetchText(apiUrl, {
    ...options,
    headers: { Accept: "application/atom+xml, application/xml, text/xml" },
  });
  if (!res.ok) {
    throw new Error(`arXiv 查询失败（HTTP ${res.status}）：${arxivId}`);
  }
  const entryMatch = /<entry\b[^>]*>([\s\S]*?)<\/entry>/i.exec(res.text);
  if (!entryMatch?.[1]) {
    throw new Error(`未找到 arXiv 条目：${arxivId}`);
  }
  const entryXml = entryMatch[1];
  const title = extractXmlTag(entryXml, "title");
  if (!title) {
    throw new Error(`arXiv 返回条目缺少标题：${arxivId}`);
  }
  const authors = [];
  const authorRe = /<author\b[^>]*>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/gi;
  let am;
  while ((am = authorRe.exec(entryXml)) !== null) {
    const name = cleanText(am[1]);
    if (name) authors.push(name);
  }

  const published = extractXmlTag(entryXml, "published");
  const year = extractYear(published);
  const summary = clipExcerpt(extractXmlTag(entryXml, "summary"));
  const doi = extractXmlTag(entryXml, "arxiv:doi");
  const journalRef = extractXmlTag(entryXml, "arxiv:journal_ref");
  const absUrl = `https://arxiv.org/abs/${arxivId}`;
  const entryType = journalRef ? "article" : "misc";
  const key = synthesizeCiteKey({
    authors,
    year,
    title,
    venue: journalRef || "arXiv",
    url: absUrl,
  });

  const built = buildBibtexEntry({
    entryType,
    key,
    title,
    authors,
    year,
    journal: journalRef,
    eprint: arxivId,
    archivePrefix: "arXiv",
    howpublished: journalRef ? "" : `arXiv preprint arXiv:${arxivId}`,
    doi,
    url: absUrl,
  });

  return {
    ok: true,
    source: "arxiv",
    url: absUrl,
    doi,
    title,
    authors,
    year,
    venue: journalRef || "arXiv",
    excerpt: summary,
    suggestedKey: built.key,
    suggestedBibtex: built.bibtex,
  };
}

function parseHtmlAttributes(tag) {
  /** @type {Record<string, string>} */
  const attrs = {};
  const attrRe = /([A-Za-z_:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let m;
  while ((m = attrRe.exec(tag)) !== null) {
    const name = (m[1] ?? "").toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? "";
    if (name) attrs[name] = decodeHtmlEntities(val).trim();
  }
  return attrs;
}

function collectHtmlMeta(html) {
  /** @type {Map<string, string[]>} */
  const metas = new Map();
  const metaRe = /<meta\b[^>]*>/gi;
  let m;
  while ((m = metaRe.exec(html)) !== null) {
    const attrs = parseHtmlAttributes(m[0]);
    const key = (attrs.name || attrs.property || attrs["http-equiv"] || "").toLowerCase();
    const content = attrs.content ?? "";
    if (!key || !content.trim()) continue;
    const list = metas.get(key) ?? [];
    list.push(content.trim());
    metas.set(key, list);
  }
  return metas;
}

function extractCanonicalUrl(html) {
  const linkRe = /<link\b[^>]*>/gi;
  let m;
  while ((m = linkRe.exec(html)) !== null) {
    const attrs = parseHtmlAttributes(m[0]);
    const rel = (attrs.rel ?? "").toLowerCase().split(/\s+/);
    if (rel.includes("canonical") && attrs.href) {
      return attrs.href.trim();
    }
  }
  return "";
}

function extractJsonLdNodes(html) {
  const nodes = [];
  const scriptRe = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = scriptRe.exec(html)) !== null) {
    const raw = (m[1] ?? "").trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      const stack = Array.isArray(parsed) ? [...parsed] : [parsed];
      while (stack.length > 0) {
        const cur = stack.shift();
        if (!cur || typeof cur !== "object") continue;
        if (Array.isArray(cur["@graph"])) {
          stack.push(...cur["@graph"]);
        }
        nodes.push(cur);
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }
  return nodes;
}

function extractJsonLdAuthors(rawAuthor) {
  if (!rawAuthor) return [];
  const list = Array.isArray(rawAuthor) ? rawAuthor : [rawAuthor];
  const out = [];
  for (const item of list) {
    if (typeof item === "string" && item.trim()) {
      out.push(cleanText(item));
    } else if (item && typeof item === "object" && typeof item.name === "string" && item.name.trim()) {
      out.push(cleanText(item.name));
    }
  }
  return out;
}

function extractReadableExcerpt(html, fallbackDescription = "") {
  const articleMatch =
    /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(html) ??
    /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html) ??
    /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  const scopeHtml = articleMatch?.[1] ?? html;

  const stripped = scopeHtml
    .replace(/<(script|style|noscript|svg|nav|header|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");

  const paragraphs = [];
  const pRe = /<(?:p|li|blockquote)\b[^>]*>([\s\S]*?)<\/(?:p|li|blockquote)>/gi;
  let pm;
  while ((pm = pRe.exec(stripped)) !== null) {
    const txt = cleanText(pm[1].replace(/<[^>]+>/g, " "));
    if (txt.length >= 25) {
      paragraphs.push(txt);
    }
    if (paragraphs.join(" ").length >= MAX_EXCERPT_CHARS * 1.5) break;
  }

  if (paragraphs.length > 0) {
    return clipExcerpt(paragraphs.join(" "), MAX_EXCERPT_CHARS);
  }
  const bodyPlain = cleanText(stripped.replace(/<[^>]+>/g, " "));
  if (bodyPlain.length >= 40) {
    return clipExcerpt(bodyPlain, MAX_EXCERPT_CHARS);
  }
  return clipExcerpt(fallbackDescription, MAX_EXCERPT_CHARS);
}

async function fetchWebpageMetadata(rawUrl, options = {}) {
  const res = await safeFetchText(rawUrl, {
    ...options,
    headers: {
      Accept:
        "text/html,application/xhtml+xml,application/x-bibtex,application/xml;q=0.9,*/*;q=0.5",
    },
  });
  if (!res.ok) {
    throw new Error(`抓取网页失败（HTTP ${res.status}）：${rawUrl}`);
  }

  const finalUrl = res.url || rawUrl;
  // Direct BibTeX response
  if (
    res.contentType.includes("bibtex") ||
    /\.bib(?:$|\?)/i.test(finalUrl)
  ) {
    const parsed = splitBibtexEntries(res.text);
    if (parsed.entries.length > 0) {
      const entry = parsed.entries[0];
      const title = cleanText(extractBibField(entry.raw, "title").replace(/[{}]/g, ""));
      const authorRaw = extractBibField(entry.raw, "author");
      const authors = authorRaw
        ? authorRaw.split(/\s+and\s+/i).map((a) => cleanText(a.replace(/[{}]/g, ""))).filter(Boolean)
        : [];
      const year = extractYear(extractBibField(entry.raw, "year"));
      const venue = cleanText(
        (
          extractBibField(entry.raw, "journal") ||
          extractBibField(entry.raw, "booktitle") ||
          extractBibField(entry.raw, "publisher")
        ).replace(/[{}]/g, ""),
      );
      const doi = cleanText(extractBibField(entry.raw, "doi").replace(/[{}]/g, ""));
      return {
        ok: true,
        source: "bibtex",
        url: finalUrl,
        doi,
        title,
        authors,
        year,
        venue,
        excerpt: "",
        suggestedKey: entry.key,
        suggestedBibtex: entry.raw,
      };
    }
  }

  const html = res.text;
  const metas = collectHtmlMeta(html);
  const firstMeta = (...names) => {
    for (const name of names) {
      const vals = metas.get(name.toLowerCase());
      if (vals && vals[0]) return cleanText(vals[0]);
    }
    return "";
  };
  const allMeta = (...names) => {
    const out = [];
    const seen = new Set();
    for (const name of names) {
      for (const v of metas.get(name.toLowerCase()) ?? []) {
        const clean = cleanText(v);
        if (clean && !seen.has(clean)) {
          seen.add(clean);
          out.push(clean);
        }
      }
    }
    return out;
  };

  // Check Highwire citation_arxiv_id or citation_doi first
  const citationArxiv = firstMeta("citation_arxiv_id");
  const citationDoi =
    firstMeta("citation_doi", "dc.identifier.doi") ||
    (() => {
      const id = firstMeta("dc.identifier");
      return /^10\.\d{4,9}\/\S+$/i.test(id) ? id : "";
    })();

  const ldNodes = extractJsonLdNodes(html);
  const preferredLd =
    ldNodes.find((n) => {
      const t = String(n["@type"] ?? "").toLowerCase();
      return (
        t.includes("scholarlyarticle") ||
        t.includes("article") ||
        t.includes("blogposting") ||
        t.includes("techarticle") ||
        t.includes("book")
      );
    }) ?? ldNodes[0];

  const htmlTitleTag = cleanText(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "");
  const title =
    firstMeta("citation_title", "dc.title", "og:title", "twitter:title") ||
    cleanText(preferredLd?.headline || preferredLd?.name) ||
    htmlTitleTag ||
    finalUrl;

  let authors = allMeta("citation_author", "dc.creator", "article:author", "author");
  if (authors.length === 0 && preferredLd?.author) {
    authors = extractJsonLdAuthors(preferredLd.author);
  }

  const dateRaw =
    firstMeta(
      "citation_publication_date",
      "citation_date",
      "citation_year",
      "citation_online_date",
      "dc.date",
      "article:published_time",
      "date",
    ) || String(preferredLd?.datePublished ?? preferredLd?.dateCreated ?? "");
  const year = extractYear(dateRaw);

  const journal = firstMeta("citation_journal_title");
  const conference = firstMeta("citation_conference_title");
  const bookTitle = firstMeta("citation_book_title", "citation_inbook_title");
  const publisher =
    firstMeta("citation_publisher", "dc.publisher") ||
    cleanText(preferredLd?.publisher?.name ?? "");
  const siteName =
    firstMeta("og:site_name") ||
    cleanText(preferredLd?.isPartOf?.name ?? "") ||
    publisher;
  const venue = journal || conference || bookTitle || siteName;

  const volume = firstMeta("citation_volume");
  const issue = firstMeta("citation_issue");
  const firstPage = firstMeta("citation_firstpage");
  const lastPage = firstMeta("citation_lastpage");
  const pages =
    firstPage && lastPage
      ? `${firstPage}--${lastPage}`
      : firstPage || "";

  const description = firstMeta(
    "citation_abstract",
    "dc.description",
    "og:description",
    "description",
  );
  const excerpt = extractReadableExcerpt(html, description);

  let canonicalUrl = extractCanonicalUrl(html);
  if (canonicalUrl) {
    try {
      canonicalUrl = new URL(canonicalUrl, finalUrl).toString();
    } catch {
      canonicalUrl = finalUrl;
    }
  }
  const resolvedUrl = canonicalUrl || finalUrl;

  if (citationDoi) {
    try {
      const doiMeta = await fetchDoiMetadata(citationDoi, {
        ...options,
        timeoutMs: Math.min(5000, Number(options.timeoutMs ?? DEFAULT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS),
      });
      if (doiMeta.ok) {
        return {
          ...doiMeta,
          url: doiMeta.url || resolvedUrl,
          excerpt: excerpt || doiMeta.excerpt,
        };
      }
    } catch {
      // Fallback to extracted HTML metadata below
    }
  }

  const entryType = journal
    ? "article"
    : conference
      ? "inproceedings"
      : bookTitle
        ? "incollection"
        : "misc";

  const key = synthesizeCiteKey({
    authors,
    year,
    title,
    venue,
    url: resolvedUrl,
  });

  const built = buildBibtexEntry({
    entryType,
    key,
    title,
    authors,
    year,
    journal,
    booktitle: conference || bookTitle,
    publisher: entryType === "misc" ? "" : publisher,
    volume,
    number: issue,
    pages,
    doi: citationDoi,
    eprint: citationArxiv,
    archivePrefix: citationArxiv ? "arXiv" : "",
    howpublished: entryType === "misc" && siteName ? siteName : "",
    url: resolvedUrl,
  });

  return {
    ok: true,
    source: "webpage",
    url: resolvedUrl,
    doi: citationDoi,
    title,
    authors,
    year,
    venue,
    excerpt,
    suggestedKey: built.key,
    suggestedBibtex: built.bibtex,
  };
}

/**
 * Fetch scholarly or web reference metadata from a URL, DOI, or arXiv ID and
 * synthesize a validated BibTeX entry plus a readable text excerpt.
 *
 * @param {string} urlOrDoi
 * @param {{
 *   fetchImpl?: typeof globalThis.fetch,
 *   lookupImpl?: (hostname: string, opts: { all: true }) => Promise<Array<{ address: string }>>,
 *   signal?: AbortSignal,
 *   timeoutMs?: number,
 * }} [options]
 */
export async function fetchReferenceMetadata(urlOrDoi, options = {}) {
  try {
    const target = classifyReferenceInput(urlOrDoi);
    if (target.kind === "doi") {
      return await fetchDoiMetadata(target.doi, options);
    }
    if (target.kind === "arxiv") {
      return await fetchArxivMetadata(target.arxivId, options);
    }
    return await fetchWebpageMetadata(target.url, options);
  } catch (error) {
    return {
      ok: false,
      source: "error",
      url: String(urlOrDoi ?? "").trim(),
      doi: "",
      title: "",
      authors: [],
      year: "",
      venue: "",
      excerpt: "",
      suggestedKey: "",
      suggestedBibtex: "",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
