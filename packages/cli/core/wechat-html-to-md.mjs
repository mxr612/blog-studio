/**
 * Zero-dependency HTML-to-Markdown converter tailored for WeChat Official Account articles & drafts.
 */

const NAMED_ENTITIES = /** @type {const} */ ({
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  "#39": "'",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  ldquo: "“",
  rdquo: "”",
  lsquo: "‘",
  rsquo: "’",
  middot: "·",
  times: "×",
  divide: "÷",
  copy: "©",
  reg: "®",
});

/**
 * Decode common named and numeric HTML entities.
 * @param {string} text
 * @returns {string}
 */
export function decodeHtmlEntities(text) {
  return String(text ?? "").replace(
    /&(#x[0-9a-f]+|#\d+|[a-z0-9#]+);/gi,
    (full, entity) => {
      const lower = String(entity).toLowerCase();
      if (Object.hasOwn(NAMED_ENTITIES, lower)) {
        return NAMED_ENTITIES[/** @type {keyof typeof NAMED_ENTITIES} */ (lower)];
      }
      if (lower.startsWith("#x")) {
        const cp = Number.parseInt(lower.slice(2), 16);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
          ? String.fromCodePoint(cp)
          : full;
      }
      if (lower.startsWith("#")) {
        const cp = Number.parseInt(lower.slice(1), 10);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
          ? String.fromCodePoint(cp)
          : full;
      }
      return full;
    },
  );
}

/**
 * Parse HTML tag attributes into a lowercase key map.
 * @param {string} attrText
 * @returns {Record<string, string>}
 */
function parseAttrs(attrText) {
  /** @type {Record<string, string>} */
  const attrs = {};
  const attrRe =
    /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = attrRe.exec(attrText)) !== null) {
    const key = (m[1] ?? "").toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? "";
    if (key) attrs[key] = decodeHtmlEntities(val);
  }
  return attrs;
}

/**
 * Normalize a WeChat image URL (`//...` -> `https://...`).
 * @param {string} raw
 * @returns {string}
 */
function normalizeWechatImgUrl(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  return trimmed;
}

/**
 * Convert HTML `<table>` markup into a GFM pipe table.
 * @param {string} tableHtml
 * @returns {string}
 */
function convertTableToMarkdown(tableHtml) {
  const rowMatches = [...tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
  if (rowMatches.length === 0) return "";
  /** @type {string[][]} */
  const rows = [];
  for (const rm of rowMatches) {
    const rowBody = rm[1] ?? "";
    const cellMatches = [
      ...rowBody.matchAll(/<(t[hd])\b[^>]*>([\s\S]*?)<\/\1>/gi),
    ];
    if (cellMatches.length === 0) continue;
    rows.push(
      cellMatches.map((cm) =>
        wechatHtmlToMarkdown(cm[2] ?? "")
          .replace(/\r?\n+/g, " ")
          .replace(/\|/g, "\\|")
          .trim(),
      ),
    );
  }
  if (rows.length === 0) return "";
  const colCount = Math.max(...rows.map((r) => r.length));
  if (colCount === 0) return "";
  const padRow = (/** @type {string[]} */ r) =>
    Array.from({ length: colCount }, (_, idx) => r[idx] ?? "");
  const header = padRow(rows[0] ?? []);
  const sep = Array.from({ length: colCount }, () => "---");
  const body = rows.slice(1).map((r) => `| ${padRow(r).join(" | ")} |`);
  return `\n\n| ${header.join(" | ")} |\n| ${sep.join(" | ")} |\n${body.join("\n")}\n\n`;
}

/**
 * Convert WeChat Official Account HTML into clean Markdown.
 * @param {string} rawHtml
 * @returns {string}
 */
export function wechatHtmlToMarkdown(rawHtml) {
  let html = String(rawHtml ?? "");
  if (!html.trim()) return "";

  // Strip comments, scripts, styles, and noscript tags
  html = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, "");

  // Protect <pre> code blocks via placeholder tokens first
  /** @type {string[]} */
  const placeholders = [];
  const stash = (/** @type {string} */ md) => {
    const idx = placeholders.length;
    placeholders.push(md);
    return `\u0000WECHAT_MD_PH_${idx}\u0000`;
  };

  const convertPreInnerToMarkdown = (
    /** @type {string} */ inner,
    fallbackLang = "",
  ) => {
    const langMatch = /class=["'][^"']*?\blanguage-([a-z0-9_+-]+)/i.exec(
      String(inner),
    );
    const lang = langMatch?.[1] || fallbackLang || "";
    const codeText = decodeHtmlEntities(
      String(inner)
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(?:p|div|li|span)>/gi, (tag) =>
          tag.toLowerCase() === "</span>" ? "" : "\n",
        )
        .replace(/<[^>]+>/g, ""),
    )
      .replace(/\u00a0/g, " ")
      .replace(/\r\n?/g, "\n")
      .replace(/^\n+|\n+$/g, "");
    return `\n\n\`\`\`${lang}\n${codeText}\n\`\`\`\n\n`;
  };

  // Strip Blog Studio's decorative code header section immediately preceding <pre>
  html = html.replace(
    /<section\b([^>]*)>((?:(?!<section\b|<\/section>)[\s\S])*)<\/section>\s*<pre\b[^>]*>([\s\S]*?)<\/pre>/gi,
    (full, attrStr, headerInner, preInner) => {
      const headerText = decodeHtmlEntities(
        String(headerInner).replace(/<[^>]+>/g, " "),
      )
        .replace(/\u00a0/g, " ")
        .trim();
      const hasMacDots = headerText.includes("●");
      const isMinimalLangHeader =
        /text-transform\s*:\s*uppercase/i.test(attrStr) &&
        /^[a-z0-9_+-]{1,20}$/i.test(headerText);
      if (!hasMacDots && !isMinimalLangHeader) {
        return full;
      }
      const cleanedLang = headerText.replace(/●/g, "").trim();
      const fallbackLang = /^[a-z0-9_+-]{1,20}$/i.test(cleanedLang)
        ? cleanedLang.toLowerCase()
        : "";
      return stash(convertPreInnerToMarkdown(preInner, fallbackLang));
    },
  );

  html = html.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_full, inner) =>
    stash(convertPreInnerToMarkdown(inner)),
  );

  // Tables
  html = html.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, (tbl) =>
    stash(convertTableToMarkdown(tbl)),
  );

  // Images (prefer WeChat data-src over placeholder src)
  html = html.replace(/<img\b([^>]*)>/gi, (_full, attrStr) => {
    const attrs = parseAttrs(attrStr);
    const src = normalizeWechatImgUrl(attrs["data-src"] || attrs.src || "");
    if (!src || src.startsWith("data:image/gif;base64,R0lGOD")) return "";
    const alt = (attrs.alt || "").replace(/[\r\n]+/g, " ").trim();
    return stash(`![${alt}](${src})`);
  });

  // Inline code (outside <pre>)
  html = html.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_full, inner) => {
    const txt = decodeHtmlEntities(String(inner).replace(/<[^>]+>/g, ""))
      .replace(/\u00a0/g, " ")
      .trim();
    if (!txt) return "";
    return stash(`\`${txt.replace(/`/g, "\\`")}\``);
  });

  // Links
  html = html.replace(
    /<a\b([^>]*)>([\s\S]*?)<\/a>/gi,
    (_full, attrStr, inner) => {
      const attrs = parseAttrs(attrStr);
      const href = (attrs.href || "").trim();
      const label = wechatHtmlToMarkdown(inner).replace(/\r?\n+/g, " ").trim();
      if (!href || /^javascript:/i.test(href)) return label;
      return `[${label || href}](${href})`;
    },
  );

  // Headings
  html = html.replace(
    /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi,
    (_full, lvl, inner) => {
      const text = wechatHtmlToMarkdown(inner).replace(/\r?\n+/g, " ").trim();
      if (!text) return "";
      return `\n\n${"#".repeat(Number(lvl))} ${text}\n\n`;
    },
  );

  // Blockquotes
  html = html.replace(
    /<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi,
    (_full, inner) => {
      const md = wechatHtmlToMarkdown(inner).trim();
      if (!md) return "";
      const quoted = md
        .split("\n")
        .map((line) => (line ? `> ${line}` : ">"))
        .join("\n");
      return `\n\n${quoted}\n\n`;
    },
  );

  // Lists (handle innermost lists iteratively for clean nesting)
  let prevHtml = "";
  while (prevHtml !== html) {
    prevHtml = html;
    html = html.replace(
      /<(ul|ol)\b[^>]*>((?:(?!<(?:ul|ol)\b)[\s\S])*)<\/\1>/gi,
      (_full, tag, inner) => {
        const ordered = String(tag).toLowerCase() === "ol";
        let index = 1;
        const items = [...String(inner).matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map(
          (m) => {
            const content = wechatHtmlToMarkdown(m[1] ?? "").trim();
            const prefix = ordered ? `${index++}. ` : "- ";
            const lines = content.split("\n");
            return `${prefix}${lines[0] ?? ""}${lines
              .slice(1)
              .map((l) => (l ? `\n  ${l}` : ""))
              .join("")}`;
          },
        );
        return items.length > 0 ? `\n\n${items.join("\n")}\n\n` : "";
      },
    );
  }

  // Inline formatting
  html = html
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_f, _t, inner) => {
      const txt = inner.trim();
      return txt ? `**${txt}**` : "";
    })
    .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_f, _t, inner) => {
      const txt = inner.trim();
      return txt ? `*${txt}*` : "";
    })
    .replace(/<(del|s|strike)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_f, _t, inner) => {
      const txt = inner.trim();
      return txt ? `~~${txt}~~` : "";
    })
    .replace(
      /<span\b([^>]*)>([\s\S]*?)<\/span>/gi,
      (_f, attrStr, inner) => {
        const style = parseAttrs(attrStr).style || "";
        let out = inner;
        if (/font-weight\s*:\s*(?:bold|[6-9]00)/i.test(style) && out.trim()) {
          out = `**${out.trim()}**`;
        }
        if (/font-style\s*:\s*italic/i.test(style) && out.trim()) {
          out = `*${out.trim()}*`;
        }
        return out;
      },
    );

  // Horizontal rules, breaks, paragraphs, figures, sections
  html = html
    .replace(/<hr\b[^>]*\/?>/gi, "\n\n---\n\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/gi, (_f, inner) => {
      const cap = decodeHtmlEntities(String(inner).replace(/<[^>]+>/g, "")).trim();
      return cap ? `\n*${cap}*\n` : "";
    })
    .replace(/<\/(p|figure|figcaption|div|section|article|header|footer)>/gi, "\n\n")
    .replace(/<[^>]+>/g, "");

  let text = decodeHtmlEntities(html).replace(/\u00a0/g, " ");

  // Restore stashed placeholders
  for (let i = 0; i < placeholders.length; i += 1) {
    text = text.replaceAll(`\u0000WECHAT_MD_PH_${i}\u0000`, placeholders[i] ?? "");
  }

  return text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
