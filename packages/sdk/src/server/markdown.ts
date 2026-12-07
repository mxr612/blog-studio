import { marked } from "marked";
import sanitizeHtml from "sanitize-html";
import katex from "katex";

export type MathOutput = "html" | "mathml";

const mathTags = new Set([
  "math",
  "mrow",
  "mi",
  "mn",
  "mo",
  "mtext",
  "mspace",
  "mfrac",
  "msqrt",
  "mroot",
  "msub",
  "msup",
  "msubsup",
  "munder",
  "mover",
  "munderover",
  "mtable",
  "mtr",
  "mtd",
  "mstyle",
  "menclose",
  "mpadded",
  "mphantom",
  "semantics",
  "annotation",
  "span",
  "svg",
  "path",
  "line",
]);

const mathAttributes = new Set([
  "class",
  "style",
  "aria-hidden",
  "title",
  "xmlns",
  "display",
  "displaystyle",
  "scriptlevel",
  "mathvariant",
  "mathcolor",
  "mathbackground",
  "encoding",
  "accent",
  "accentunder",
  "stretchy",
  "fence",
  "separator",
  "maxsize",
  "minsize",
  "notation",
  "linebreak",
  "linethickness",
  "columnalign",
  "columnlines",
  "columnspacing",
  "rowlines",
  "rowspacing",
  "lspace",
  "rspace",
  "voffset",
  "depth",
  "height",
  "width",
  "d",
  "x1",
  "y1",
  "x2",
  "y2",
  "stroke-width",
  "viewBox",
  "preserveAspectRatio",
]);

const elementPattern = /<([a-zA-Z][\w:-]*)((?:"[^"]*"|[^>"])*)>/g;
const attributePattern = /([^\s=/>]+)(?:="[^"]*")?/g;

function isMathVocabulary(html: string): boolean {
  for (const [, tag = "", attributes = ""] of html.matchAll(elementPattern)) {
    if (!mathTags.has(tag.toLowerCase())) return false;
    for (const [, name = ""] of attributes.matchAll(attributePattern))
      if (!mathAttributes.has(name)) return false;
  }
  return true;
}

const mathFilter: Parameters<typeof sanitizeHtml>[1] = {
  allowedTags: [...mathTags],
  allowedAttributes: {
    "*": [...mathAttributes].flatMap((name) => [name, name.toLowerCase()]),
  },
  allowedSchemes: [],
  allowVulnerableTags: true,
  transformTags: {
    svg: (tagName, attributes) => {
      const kept: Record<string, string> = { ...attributes };
      const viewBox = kept.viewbox ?? kept.viewBox;
      const preserveAspectRatio =
        kept.preserveaspectratio ?? kept.preserveAspectRatio;
      delete kept.viewbox;
      delete kept.preserveaspectratio;
      if (viewBox !== undefined) kept.viewBox = viewBox;
      if (preserveAspectRatio !== undefined)
        kept.preserveAspectRatio = preserveAspectRatio;
      return { tagName, attribs: kept };
    },
  },
};

function renderMath(
  expression: string,
  displayMode: boolean,
  output: MathOutput,
): string {
  const html = katex.renderToString(expression.trim(), {
    displayMode,
    throwOnError: false,
    ...(output === "mathml" ? { output: "mathml" as const } : {}),
  });
  return isMathVocabulary(html) ? html : sanitizeHtml(html, mathFilter);
}

function saltFor(markdown: string): string {
  let salt: string;
  do salt = Math.random().toString(36).slice(2, 10);
  while (markdown.includes(salt));
  return salt;
}

function hoistMath(
  markdown: string,
  output: MathOutput,
  saltSource = markdown,
) {
  const formulas: string[] = [];
  const salt = saltFor(saltSource);
  const token = (index: number) => `KATEX-${salt}-${index}-END`;

  const hoist = (expression: string, displayMode: boolean) => {
    formulas.push(renderMath(expression, displayMode, output));
    return token(formulas.length - 1);
  };

  // Split by fenced code blocks so math delimiters inside code fences stay untouched.
  const segments: Array<{ code: boolean; text: string }> = [];
  const buf: string[] = [];
  let inFence: { char: string; len: number } | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const openMatch = openFencePattern.exec(line);
    const fence = openMatch?.[2];
    if (fence) {
      const char = fence[0] ?? "`";
      const len = fence.length;
      const tail = (openMatch?.[3] ?? "").trim();
      if (!inFence && !(char === "`" && (openMatch?.[3] ?? "").includes("`"))) {
        if (buf.length > 0) {
          segments.push({ code: false, text: buf.join("\n") });
          buf.length = 0;
        }
        inFence = { char, len };
        buf.push(line);
        continue;
      }
      if (inFence && inFence.char === char && len >= inFence.len && tail === "") {
        buf.push(line);
        segments.push({ code: true, text: buf.join("\n") });
        buf.length = 0;
        inFence = null;
        continue;
      }
    }
    buf.push(line);
  }
  if (buf.length > 0) {
    segments.push({ code: inFence !== null, text: buf.join("\n") });
  }

  const processed = segments.map((seg) => {
    if (seg.code) return seg.text;
    const inlineCodeSpans: string[] = [];
    let text = seg.text.replace(/(`+)([\s\S]*?)\1/g, (raw) => {
      const idx = inlineCodeSpans.length;
      inlineCodeSpans.push(raw);
      return `INLINECODE-${salt}-${idx}-END`;
    });
    text = text
      .replace(/\$\$([\s\S]+?)\$\$/g, (_match, expression: string) =>
        hoist(expression, true),
      )
      .replace(/\\\[([\s\S]+?)\\\]/g, (_match, expression: string) =>
        hoist(expression, true),
      )
      .replace(
        /(?<!\\)\$(?!\$)(?!\s)([^\n$]*?\S)(?<!\s)\$/g,
        (_match, expression: string) => hoist(expression, false),
      );
    for (let i = 0; i < inlineCodeSpans.length; i += 1) {
      text = text.replace(`INLINECODE-${salt}-${i}-END`, () => inlineCodeSpans[i]!);
    }
    return text;
  });

  return {
    markdown: processed.join("\n"),
    token,
    formulas,
  };
}

export const HTML_EMBED_LANGUAGE = "html-embed";

const embedFence =
  /^(`{3,}|~{3,})[ \t]*html-embed[ \t]*\r?\n([\s\S]*?)(?:\r?\n)?^\1[ \t]*\r?$/gm;

function hoistEmbeds(markdown: string) {
  const embeds: string[] = [];
  const salt = saltFor(markdown);
  const token = (index: number) => `HTMLEMBED-${salt}-${index}-END`;
  return {
    markdown: markdown.replace(embedFence, (_match, _fence, html: string) => {
      embeds.push(html);
      return `\n${token(embeds.length - 1)}\n`;
    }),
    token,
    embeds,
  };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export const MERMAID_LANGUAGE = "mermaid";

const openFencePattern = /^( {0,3})(`{3,}|~{3,})([^\r\n]*)$/;
const closeFencePattern = /^( {0,3})(`{3,}|~{3,})[ \t]*$/;

function hoistMermaid(markdown: string, saltSource: string) {
  const diagrams: string[] = [];
  const salt = saltFor(saltSource);
  const token = (index: number) => `MERMAID-${salt}-${index}-END`;
  const lines = markdown.split(/\r?\n/);
  const out: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const openMatch = openFencePattern.exec(line);
    if (!openMatch?.[2]) {
      out.push(line);
      i += 1;
      continue;
    }

    const fence = openMatch[2];
    const char = fence[0] ?? "`";
    const count = fence.length;
    const rawInfo = openMatch[3] ?? "";
    const info = rawInfo.trim();

    if (char === "`" && rawInfo.includes("`")) {
      out.push(line);
      i += 1;
      continue;
    }

    let closeIndex = -1;
    for (let j = i + 1; j < lines.length; j += 1) {
      const closeMatch = closeFencePattern.exec(lines[j] ?? "");
      if (!closeMatch?.[2]) continue;
      const closeFence = closeMatch[2];
      if ((closeFence[0] ?? "") === char && closeFence.length >= count) {
        closeIndex = j;
        break;
      }
    }

    if (closeIndex < 0) {
      out.push(...lines.slice(i));
      break;
    }

    if (info.toLowerCase() === MERMAID_LANGUAGE) {
      const body = lines.slice(i + 1, closeIndex).join("\n");
      if (body.trim().length > 0) {
        diagrams.push(body);
        out.push("", token(diagrams.length - 1), "");
        i = closeIndex + 1;
        continue;
      }
    }

    out.push(...lines.slice(i, closeIndex + 1));
    i = closeIndex + 1;
  }

  return {
    markdown: out.join("\n"),
    token,
    diagrams,
  };
}

const droppedTags = new Set([
  "script",
  "style",
  "base",
  "meta",
  "link",
  "template",
  "object",
  "embed",
  "form",
  "input",
  "button",
  "select",
  "textarea",
  "option",
  "noscript",
]);

const scriptScheme = /^(?:javascript|vbscript|file|blob):/i;
const rasterDataUri = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,/i;
const styleEscape = /expression\s*\(|javascript:/i;

const asBrowserReads = (value: string) =>
  [...value].filter((char) => char.charCodeAt(0) > 0x20).join("");

export type MarkdownOptions = {
  math?: MathOutput;
};

const proseFilter: Parameters<typeof sanitizeHtml>[1] = {
  allowedTags: false,
  allowedAttributes: false,
  allowedSchemes: ["http", "https", "mailto", "data"],
  allowVulnerableTags: true,
  nonTextTags: ["script", "style", "textarea", "option", "noscript"],
  exclusiveFilter: (frame) => droppedTags.has(frame.tag),
  transformTags: {
    "*": (tagName, attributes) => {
      const kept: Record<string, string> = {};
      for (const [name, written] of Object.entries(attributes)) {
        if (/^on/i.test(name)) continue;
        const value =
          (name === "src" || name === "href") && written.startsWith("//")
            ? `https:${written}`
            : written;
        if (name === "srcdoc") continue;
        const compact = asBrowserReads(value);
        if (scriptScheme.test(compact)) continue;
        if (/^data:/i.test(compact) && !rasterDataUri.test(compact)) continue;
        if (name === "style" && styleEscape.test(value)) continue;
        if (name === "encoding" && /html/i.test(value)) continue;
        kept[name] = value;
      }
      if (tagName === "iframe" && !("loading" in kept)) kept.loading = "lazy";
      return { tagName, attribs: kept };
    },
  },
};

/**
 * Render Markdown (with KaTeX math, Mermaid blocks, and sanitized `html-embed` blocks) to safe HTML.
 */
export function renderMarkdown(
  markdown: string,
  options: MarkdownOptions = {},
): string {
  const embedded = hoistEmbeds(markdown);
  const diagrams = hoistMermaid(embedded.markdown, markdown);
  const hoisted = hoistMath(
    diagrams.markdown,
    options.math ?? "html",
    markdown,
  );
  const html = marked.parse(hoisted.markdown, { async: false }) as string;
  const safe = embedded.embeds.reduce(
    (out, embed, index) => {
      const block = `<div class="html-embed">${sanitizeHtml(embed, proseFilter).trim()}</div>`;
      const token = embedded.token(index);
      return out
        .replace(`<p>${token}</p>`, () => block)
        .replace(token, () => block);
    },
    sanitizeHtml(html, proseFilter),
  );
  const withMath = hoisted.formulas.reduce(
    (out, formula, index) =>
      out.replaceAll(hoisted.token(index), () => formula),
    safe,
  );
  return diagrams.diagrams.reduce((out, source, index) => {
    const block = `<div class="mermaid-block"><pre class="mermaid-source"><code class="language-mermaid">${escapeHtml(source)}</code></pre></div>`;
    const token = diagrams.token(index);
    return out
      .replace(`<p>${token}</p>`, () => block)
      .replace(token, () => block);
  }, withMath);
}
