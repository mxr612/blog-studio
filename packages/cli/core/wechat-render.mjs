/**
 * Pure, browser-safe Markdown-to-WeChat inline-styled HTML renderer.
 * Must stay free of Node built-in imports so Vite can bundle it for Studio renderer views.
 */

const SAFE_IMAGE_SRC_RE =
  /^(?:https?:\/\/|data:image\/(?:png|jpe?g|gif|webp|avif);base64,|studio-asset:\/\/|\/(?!\/)|\.{0,2}\/)/i;
const SAFE_LINK_HREF_RE = /^(?:https?:\/\/|mailto:|#|\/(?!\/))/i;
const FRONTMATTER_RE = /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * @typedef {"classic" | "lapis" | "warm" | "minimal" | "academic"} WechatThemeId
 */

/**
 * @typedef {Object} WechatThemeTokens
 * @property {WechatThemeId} id
 * @property {string} name
 * @property {string} accent
 * @property {string} text
 * @property {string} muted
 * @property {string} border
 * @property {string} softBg
 * @property {string} quoteBg
 * @property {string} quoteBorder
 * @property {string} inlineCodeBg
 * @property {string} inlineCodeText
 * @property {string} codeBg
 * @property {string} codeHeaderBg
 * @property {string} codeText
 * @property {string} codeKeyword
 * @property {string} codeString
 * @property {string} codeComment
 * @property {string} codeNumber
 * @property {string} tableHeaderBg
 * @property {string} tableStripeBg
 * @property {"bar" | "border" | "pill" | "underline"} h2Variant
 */

/** @type {Record<WechatThemeId, WechatThemeTokens>} */
export const WECHAT_THEME_STYLES = Object.freeze({
  classic: {
    id: "classic",
    name: "默认经典",
    accent: "#07c160",
    text: "#2c3e50",
    muted: "#7f8c8d",
    border: "#e5e7eb",
    softBg: "#f6fdf9",
    quoteBg: "#f5f7f6",
    quoteBorder: "#07c160",
    inlineCodeBg: "#f0f3f2",
    inlineCodeText: "#059669",
    codeBg: "#1e222a",
    codeHeaderBg: "#282c34",
    codeText: "#abb2bf",
    codeKeyword: "#c678dd",
    codeString: "#98c379",
    codeComment: "#6a737d",
    codeNumber: "#d19a66",
    tableHeaderBg: "#f3f6f4",
    tableStripeBg: "#fafcfb",
    h2Variant: "bar",
  },
  lapis: {
    id: "lapis",
    name: "青金科技",
    accent: "#2563eb",
    text: "#1e293b",
    muted: "#64748b",
    border: "#dbeafe",
    softBg: "#eff6ff",
    quoteBg: "#f8fafc",
    quoteBorder: "#2563eb",
    inlineCodeBg: "#eff6ff",
    inlineCodeText: "#1d4ed8",
    codeBg: "#0f172a",
    codeHeaderBg: "#1e293b",
    codeText: "#e2e8f0",
    codeKeyword: "#93c5fd",
    codeString: "#6ee7b7",
    codeComment: "#64748b",
    codeNumber: "#fcd34d",
    tableHeaderBg: "#eff6ff",
    tableStripeBg: "#f8fafc",
    h2Variant: "pill",
  },
  warm: {
    id: "warm",
    name: "暖纸书摘",
    accent: "#9a4d2c",
    text: "#3b2f2f",
    muted: "#7c6a63",
    border: "#e8ddd3",
    softBg: "#fbf7f2",
    quoteBg: "#f9f3eb",
    quoteBorder: "#b45309",
    inlineCodeBg: "#f4ece3",
    inlineCodeText: "#9a3412",
    codeBg: "#29221e",
    codeHeaderBg: "#362d28",
    codeText: "#efe6dd",
    codeKeyword: "#f59e0b",
    codeString: "#a7c080",
    codeComment: "#8f7e73",
    codeNumber: "#fb923c",
    tableHeaderBg: "#f6eee5",
    tableStripeBg: "#fcf9f5",
    h2Variant: "border",
  },
  minimal: {
    id: "minimal",
    name: "极简黑白",
    accent: "#18181b",
    text: "#18181b",
    muted: "#71717a",
    border: "#e4e4e7",
    softBg: "#fafafa",
    quoteBg: "#fafafa",
    quoteBorder: "#18181b",
    inlineCodeBg: "#f4f4f5",
    inlineCodeText: "#27272a",
    codeBg: "#18181b",
    codeHeaderBg: "#27272a",
    codeText: "#e4e4e7",
    codeKeyword: "#ffffff",
    codeString: "#a1a1aa",
    codeComment: "#71717a",
    codeNumber: "#d4d4d8",
    tableHeaderBg: "#f4f4f5",
    tableStripeBg: "#fafafa",
    h2Variant: "underline",
  },
  academic: {
    id: "academic",
    name: "学术论文",
    accent: "#1e3a5f",
    text: "#1f2937",
    muted: "#6b7280",
    border: "#d1d5db",
    softBg: "#f3f6fa",
    quoteBg: "#f8fafc",
    quoteBorder: "#1e3a5f",
    inlineCodeBg: "#eef2f6",
    inlineCodeText: "#1e3a5f",
    codeBg: "#1a2332",
    codeHeaderBg: "#243044",
    codeText: "#dce4ef",
    codeKeyword: "#93c5fd",
    codeString: "#86efac",
    codeComment: "#8492a6",
    codeNumber: "#fde68a",
    tableHeaderBg: "#edf2f7",
    tableStripeBg: "#f9fbfd",
    h2Variant: "border",
  },
});

/**
 * @param {unknown} raw
 * @returns {WechatThemeTokens}
 */
function resolveThemeTokens(raw) {
  const id = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (Object.hasOwn(WECHAT_THEME_STYLES, id)) {
    return WECHAT_THEME_STYLES[/** @type {WechatThemeId} */ (id)];
  }
  return WECHAT_THEME_STYLES.classic;
}

/**
 * @param {string} text
 * @returns {string}
 */
function escapeHtml(text) {
  return String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * @param {string} value
 * @returns {string}
 */
function escapeAttr(value) {
  return escapeHtml(value);
}

const COMMONMARK_ESCAPABLE_RE =
  /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;
const COMMONMARK_UNESCAPE_RE =
  /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g;

/**
 * Strip CommonMark §2.4 backslash escapes before ASCII punctuation.
 * @param {string} text
 * @returns {string}
 */
export function unescapeMarkdownText(text) {
  return String(text ?? "").replace(COMMONMARK_UNESCAPE_RE, "$1");
}

const MILKDOWN_WHOLE_ALT_RATIO_RE = /^\d+\.\d+$/;
const MILKDOWN_ALT_RATIO_SUFFIX_RE = /\|\d+\.\d{2}$/;

/**
 * Strip Milkdown Crepe `image-block` resize ratio encoding from Markdown alt text
 * (`![1.00](src)` -> `""`, `![alt|0.75](src)` -> `"alt"`).
 * @param {string | null | undefined} rawAlt
 * @returns {string}
 */
export function stripMilkdownImageRatio(rawAlt) {
  const trimmed = String(rawAlt ?? "").trim();
  if (!trimmed || MILKDOWN_WHOLE_ALT_RATIO_RE.test(trimmed)) return "";
  return trimmed.replace(MILKDOWN_ALT_RATIO_SUFFIX_RE, "").trim();
}

const MARKDOWN_NAMED_ENTITIES = Object.freeze({
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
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
  trade: "™",
  plusmn: "±",
  le: "≤",
  ge: "≥",
  ne: "≠",
  approx: "≈",
  infin: "∞",
  deg: "°",
  permil: "‰",
  laquo: "«",
  raquo: "»",
  bull: "•",
  rarr: "→",
  larr: "←",
  uarr: "↑",
  darr: "↓",
  harr: "↔",
  alpha: "α",
  beta: "β",
  gamma: "γ",
  delta: "δ",
  epsilon: "ε",
  zeta: "ζ",
  eta: "η",
  theta: "θ",
  iota: "ι",
  kappa: "κ",
  lambda: "λ",
  mu: "μ",
  nu: "ν",
  xi: "ξ",
  omicron: "ο",
  pi: "π",
  rho: "ρ",
  sigma: "σ",
  tau: "τ",
  upsilon: "υ",
  phi: "φ",
  chi: "χ",
  psi: "ψ",
  omega: "ω",
  Alpha: "Α",
  Beta: "Β",
  Gamma: "Γ",
  Delta: "Δ",
  Theta: "Θ",
  Lambda: "Λ",
  Sigma: "Σ",
  Omega: "Ω",
});

/**
 * Decode a valid HTML character reference starting at `startIdx` (`&...;`).
 * @param {string} text
 * @param {number} startIdx
 * @returns {{ char: string, length: number } | null}
 */
function decodeMarkdownHtmlEntityAt(text, startIdx) {
  if (text[startIdx] !== "&") return null;
  const slice = text.slice(startIdx, startIdx + 24);
  const match =
    /^&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z][a-zA-Z0-9]{1,15});/.exec(slice);
  if (!match) return null;
  const raw = match[1] ?? "";
  if (raw.startsWith("#x") || raw.startsWith("#X")) {
    const cp = Number.parseInt(raw.slice(2), 16);
    if (
      Number.isFinite(cp) &&
      cp > 0 &&
      cp <= 0x10ffff &&
      !(cp >= 0xd800 && cp <= 0xdfff)
    ) {
      return { char: String.fromCodePoint(cp), length: match[0].length };
    }
    return null;
  }
  if (raw.startsWith("#")) {
    const cp = Number.parseInt(raw.slice(1), 10);
    if (
      Number.isFinite(cp) &&
      cp > 0 &&
      cp <= 0x10ffff &&
      !(cp >= 0xd800 && cp <= 0xdfff)
    ) {
      return { char: String.fromCodePoint(cp), length: match[0].length };
    }
    return null;
  }
  if (Object.hasOwn(MARKDOWN_NAMED_ENTITIES, raw)) {
    return {
      char: MARKDOWN_NAMED_ENTITIES[
        /** @type {keyof typeof MARKDOWN_NAMED_ENTITIES} */ (raw)
      ],
      length: match[0].length,
    };
  }
  const lower = raw.toLowerCase();
  if (Object.hasOwn(MARKDOWN_NAMED_ENTITIES, lower)) {
    return {
      char: MARKDOWN_NAMED_ENTITIES[
        /** @type {keyof typeof MARKDOWN_NAMED_ENTITIES} */ (lower)
      ],
      length: match[0].length,
    };
  }
  return null;
}

const SIMPLE_LATEX_DISALLOWED_MACROS = new Set([
  "frac",
  "dfrac",
  "tfrac",
  "cfrac",
  "sqrt",
  "sum",
  "prod",
  "coprod",
  "int",
  "iint",
  "iiint",
  "oint",
  "lim",
  "limsup",
  "liminf",
  "sup",
  "inf",
  "begin",
  "end",
  "left",
  "right",
  "middle",
  "bar",
  "hat",
  "tilde",
  "vec",
  "dot",
  "ddot",
  "overline",
  "underline",
  "widehat",
  "widetilde",
  "overbrace",
  "underbrace",
  "overset",
  "underset",
  "stackrel",
  "xrightarrow",
  "xleftarrow",
  "binom",
  "tbinom",
  "dbinom",
  "mathbb",
  "mathcal",
  "mathfrak",
  "mathbf",
  "boldsymbol",
  "mathrm",
  "mathit",
  "mathsf",
  "mathtt",
  "text",
  "textbf",
  "textit",
  "textrm",
  "operatorname",
  "phantom",
  "vphantom",
  "hphantom",
  "not",
  "cancel",
  "boxed",
]);

const SIMPLE_LATEX_FUNCS = new Set([
  "log",
  "ln",
  "lg",
  "sin",
  "cos",
  "tan",
  "cot",
  "sec",
  "csc",
  "arcsin",
  "arccos",
  "arctan",
  "sinh",
  "cosh",
  "tanh",
  "exp",
  "max",
  "min",
  "arg",
  "det",
  "dim",
  "gcd",
  "hom",
  "ker",
  "Pr",
  "mod",
]);

const SIMPLE_LATEX_GREEK_LOWER = Object.freeze({
  alpha: "α",
  beta: "β",
  gamma: "γ",
  delta: "δ",
  epsilon: "ε",
  varepsilon: "ε",
  zeta: "ζ",
  eta: "η",
  theta: "θ",
  vartheta: "ϑ",
  iota: "ι",
  kappa: "κ",
  lambda: "λ",
  mu: "μ",
  nu: "ν",
  xi: "ξ",
  pi: "π",
  varpi: "ϖ",
  rho: "ρ",
  varrho: "ϱ",
  sigma: "σ",
  varsigma: "ς",
  tau: "τ",
  upsilon: "υ",
  phi: "φ",
  varphi: "φ",
  chi: "χ",
  psi: "ψ",
  omega: "ω",
});

const SIMPLE_LATEX_GREEK_UPPER = Object.freeze({
  Gamma: "Γ",
  Delta: "Δ",
  Theta: "Θ",
  Lambda: "Λ",
  Xi: "Ξ",
  Pi: "Π",
  Sigma: "Σ",
  Upsilon: "Υ",
  Phi: "Φ",
  Psi: "Ψ",
  Omega: "Ω",
});

const SIMPLE_LATEX_SYMBOLS = Object.freeze({
  infty: "∞",
  partial: "∂",
  nabla: "∇",
  ell: "ℓ",
  hbar: "ℏ",
  prime: "′",
  dots: "…",
  ldots: "…",
  cdots: "⋯",
  vdots: "⋮",
  ddots: "⋱",
  emptyset: "∅",
  varnothing: "∅",
  deg: "°",
  circ: "∘",
  angle: "∠",
  perp: "⊥",
  parallel: "∥",
  neg: "¬",
  lnot: "¬",
});

const SIMPLE_LATEX_OPS = Object.freeze({
  le: "≤",
  leq: "≤",
  ge: "≥",
  geq: "≥",
  ne: "≠",
  neq: "≠",
  approx: "≈",
  equiv: "≡",
  sim: "∼",
  simeq: "≃",
  cong: "≅",
  propto: "∝",
  pm: "±",
  mp: "∓",
  times: "×",
  cdot: "·",
  div: "÷",
  ast: "∗",
  star: "⋆",
  oplus: "⊕",
  otimes: "⊗",
  in: "∈",
  notin: "∉",
  ni: "∋",
  subset: "⊂",
  supset: "⊃",
  subseteq: "⊆",
  supseteq: "⊇",
  cup: "∪",
  cap: "∩",
  setminus: "∖",
  land: "∧",
  wedge: "∧",
  lor: "∨",
  vee: "∨",
  to: "→",
  rightarrow: "→",
  leftarrow: "←",
  gets: "←",
  leftrightarrow: "↔",
  Rightarrow: "⇒",
  implies: "⇒",
  Leftarrow: "⇐",
  Leftrightarrow: "⇔",
  iff: "⇔",
  mapsto: "↦",
  mid: "|",
});

/**
 * Parse a simple inline LaTeX expression (variables, Greek, single-level sub/sup, basic ops).
 * Returns rendered HTML fragments array or `null` if KaTeX rasterization is required.
 * @param {string} src
 * @param {{ pos: number }} state
 * @param {boolean} allowScripts
 * @param {boolean} stopAtBrace
 * @returns {Array<{ html: string, hasScript: boolean, isOperator?: boolean, lengthHint: number }> | null}
 */
function parseSimpleLatexNodes(src, state, allowScripts, stopAtBrace) {
  /** @type {Array<{ html: string, hasScript: boolean, isOperator?: boolean, lengthHint: number }>} */
  const nodes = [];

  while (state.pos < src.length) {
    const ch = src[state.pos] ?? "";
    if (/\s/.test(ch)) {
      state.pos += 1;
      continue;
    }
    if (ch === "}") {
      if (stopAtBrace) {
        state.pos += 1;
        return nodes;
      }
      return null;
    }
    if (ch === "{") {
      state.pos += 1;
      const inner = parseSimpleLatexNodes(src, state, allowScripts, true);
      if (!inner || inner.length === 0) return null;
      const combinedHtml = inner.map((n) => n.html).join("");
      const combinedLen = inner.reduce((s, n) => s + n.lengthHint, 0);
      nodes.push({
        html: combinedHtml,
        hasScript: inner.some((n) => n.hasScript),
        lengthHint: combinedLen,
      });
      continue;
    }
    if (ch === "_" || ch === "^") {
      if (!allowScripts || nodes.length === 0) return null;
      const prev = nodes[nodes.length - 1];
      if (!prev || prev.hasScript || prev.isOperator) return null;
      const isSub = ch === "_";
      state.pos += 1;
      while (state.pos < src.length && /\s/.test(src[state.pos] ?? "")) {
        state.pos += 1;
      }
      if (state.pos >= src.length) return null;
      /** @type {Array<{ html: string, hasScript: boolean, isOperator?: boolean, lengthHint: number }> | null} */
      let scriptNodes = null;
      if (src[state.pos] === "{") {
        state.pos += 1;
        scriptNodes = parseSimpleLatexNodes(src, state, false, true);
      } else {
        const single = parseSingleSimpleLatexAtom(src, state);
        scriptNodes = single ? [single] : null;
      }
      if (!scriptNodes || scriptNodes.length === 0) return null;
      const scriptLen = scriptNodes.reduce((s, n) => s + n.lengthHint, 0);
      if (scriptLen > 10) return null;
      const tag = isSub ? "sub" : "sup";
      const valign = isSub ? "-0.25em" : "0.4em";
      const innerHtml = scriptNodes.map((n) => n.html).join("");
      prev.html = `${prev.html}<${tag} style="font-size:0.75em;line-height:0;vertical-align:${valign};">${innerHtml}</${tag}>`;
      prev.hasScript = true;
      prev.lengthHint += scriptLen;
      continue;
    }

    const atom = parseSingleSimpleLatexAtom(src, state);
    if (!atom) return null;
    nodes.push(atom);
  }

  if (stopAtBrace) return null;
  return nodes;
}

/**
 * Parse one non-brace, non-script LaTeX atom.
 * @param {string} src
 * @param {{ pos: number }} state
 * @returns {{ html: string, hasScript: boolean, isOperator?: boolean, lengthHint: number } | null}
 */
function parseSingleSimpleLatexAtom(src, state) {
  const ch = src[state.pos] ?? "";
  if (!ch || ch === "{" || ch === "}" || ch === "_" || ch === "^") {
    return null;
  }

  if (ch === "\\") {
    state.pos += 1;
    const next = src[state.pos] ?? "";
    if (!next) return null;
    if (next === ",") {
      state.pos += 1;
      return { html: "&thinsp;", hasScript: false, lengthHint: 0 };
    }
    if (next === ";" || next === ":" || next === " ") {
      state.pos += 1;
      return { html: " ", hasScript: false, lengthHint: 0 };
    }
    if (next === "!") {
      state.pos += 1;
      return { html: "", hasScript: false, lengthHint: 0 };
    }
    if ("%{}_&$".includes(next)) {
      state.pos += 1;
      return {
        html: `<span style="font-style:normal;">${escapeHtml(next)}</span>`,
        hasScript: false,
        lengthHint: 1,
      };
    }
    const nameMatch = /^[A-Za-z]+/.exec(src.slice(state.pos));
    if (!nameMatch) return null;
    const cmd = nameMatch[0];
    state.pos += cmd.length;
    if (SIMPLE_LATEX_DISALLOWED_MACROS.has(cmd)) return null;
    if (cmd === "quad") {
      return { html: "&#8195;", hasScript: false, lengthHint: 1 };
    }
    if (SIMPLE_LATEX_FUNCS.has(cmd)) {
      return {
        html: `<span style="font-style:normal;">${escapeHtml(cmd)}</span>`,
        hasScript: false,
        lengthHint: cmd.length,
      };
    }
    if (Object.hasOwn(SIMPLE_LATEX_GREEK_LOWER, cmd)) {
      const sym =
        SIMPLE_LATEX_GREEK_LOWER[
          /** @type {keyof typeof SIMPLE_LATEX_GREEK_LOWER} */ (cmd)
        ];
      return {
        html: `<i style="font-style:italic;">${sym}</i>`,
        hasScript: false,
        lengthHint: 1,
      };
    }
    if (Object.hasOwn(SIMPLE_LATEX_GREEK_UPPER, cmd)) {
      const sym =
        SIMPLE_LATEX_GREEK_UPPER[
          /** @type {keyof typeof SIMPLE_LATEX_GREEK_UPPER} */ (cmd)
        ];
      return {
        html: `<span style="font-style:normal;">${sym}</span>`,
        hasScript: false,
        lengthHint: 1,
      };
    }
    if (Object.hasOwn(SIMPLE_LATEX_SYMBOLS, cmd)) {
      const sym =
        SIMPLE_LATEX_SYMBOLS[
          /** @type {keyof typeof SIMPLE_LATEX_SYMBOLS} */ (cmd)
        ];
      return {
        html: `<span style="font-style:normal;">${sym}</span>`,
        hasScript: false,
        lengthHint: 1,
      };
    }
    if (Object.hasOwn(SIMPLE_LATEX_OPS, cmd)) {
      const sym =
        SIMPLE_LATEX_OPS[/** @type {keyof typeof SIMPLE_LATEX_OPS} */ (cmd)];
      return {
        html: `<span style="font-style:normal;margin:0 2px;">${escapeHtml(sym)}</span>`,
        hasScript: false,
        isOperator: true,
        lengthHint: 1,
      };
    }
    return null;
  }

  if (/[0-9]/.test(ch)) {
    const numMatch = /^\d+(?:\.\d+)?/.exec(src.slice(state.pos));
    if (!numMatch) return null;
    state.pos += numMatch[0].length;
    return {
      html: `<span style="font-style:normal;">${escapeHtml(numMatch[0])}</span>`,
      hasScript: false,
      lengthHint: numMatch[0].length,
    };
  }

  if (/[A-Za-z]/.test(ch)) {
    state.pos += 1;
    return {
      html: `<i style="font-style:italic;">${escapeHtml(ch)}</i>`,
      hasScript: false,
      lengthHint: 1,
    };
  }

  if ("=<>+".includes(ch)) {
    state.pos += 1;
    return {
      html: `<span style="font-style:normal;margin:0 2px;">${escapeHtml(ch)}</span>`,
      hasScript: false,
      isOperator: true,
      lengthHint: 1,
    };
  }

  if (ch === "-") {
    state.pos += 1;
    return {
      html: `<span style="font-style:normal;margin:0 1px;">−</span>`,
      hasScript: false,
      isOperator: true,
      lengthHint: 1,
    };
  }

  if (ch === "'") {
    state.pos += 1;
    return {
      html: `<span style="font-style:normal;">′</span>`,
      hasScript: false,
      lengthHint: 1,
    };
  }

  if ("()[]|*/.,:;!?".includes(ch)) {
    state.pos += 1;
    const margin = ch === "," || ch === ";" ? "margin-right:2px;" : "";
    return {
      html: `<span style="font-style:normal;${margin}">${escapeHtml(ch)}</span>`,
      hasScript: false,
      isOperator: ch === "(" || ch === "[" || ch === "," || ch === "*" || ch === "/",
      lengthHint: 1,
    };
  }

  return null;
}

/**
 * Render simple inline LaTeX (variables, Greek, single-level subscripts/superscripts, basic operators)
 * as clean native WeChat serif HTML that scales with font size and supports dark mode.
 * Returns `null` when complex layout requires KaTeX PNG rasterization.
 * @param {string} expr
 * @returns {string | null}
 */
function renderSimpleInlineLatexHtml(expr) {
  const trimmed = String(expr ?? "").trim();
  if (!trimmed || trimmed.includes("\n")) return null;
  const state = { pos: 0 };
  const nodes = parseSimpleLatexNodes(trimmed, state, true, false);
  if (!nodes || nodes.length === 0 || state.pos !== trimmed.length) {
    return null;
  }
  const inner = nodes.map((n) => n.html).join("");
  const totalLen = nodes.reduce((sum, n) => sum + n.lengthHint, 0);
  const nowrapCss = totalLen <= 16 ? "white-space:nowrap;" : "";
  return `<span data-blog-studio-math="inline-html" style="font-family:Cambria,Georgia,'Times New Roman',serif;padding:0 1px;${nowrapCss}">${inner}</span>`;
}

/**
 * Return `true` when inline LaTeX `$expr$` renders natively as clean serif HTML
 * and does not require KaTeX rasterization.
 * @param {string} expr
 * @returns {boolean}
 */
export function canRenderInlineLatexAsHtml(expr) {
  return renderSimpleInlineLatexHtml(expr) !== null;
}

/**
 * Strip leading YAML frontmatter block if present.
 * @param {string} markdown
 * @returns {string}
 */
export function stripLeadingFrontmatter(markdown) {
  const input = String(markdown ?? "").replace(/\r\n?/g, "\n");
  const match = FRONTMATTER_RE.exec(input);
  if (!match) return input;
  return input.slice(match[0].length);
}

/**
 * @param {string} dest
 * @returns {boolean}
 */
function isSafeImageSrc(dest) {
  const trimmed = dest.trim();
  if (!trimmed) return false;
  if (SAFE_IMAGE_SRC_RE.test(trimmed)) return true;
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)) return false;
  return true;
}

/**
 * @param {string} href
 * @returns {boolean}
 */
function isSafeLinkHref(href) {
  return SAFE_LINK_HREF_RE.test(href.trim());
}

/**
 * @param {string} href
 * @returns {boolean}
 */
function isWechatInternalHref(href) {
  try {
    const u = new URL(href);
    const host = u.hostname.toLowerCase();
    return (
      host === "mp.weixin.qq.com" ||
      host.endsWith(".mp.weixin.qq.com") ||
      host === "weixin.qq.com"
    );
  } catch {
    return false;
  }
}

/**
 * @param {Record<string, any> | Map<string, any> | null | undefined} collection
 * @param {string} key
 * @returns {any}
 */
function lookupMapOrRecord(collection, key) {
  if (!collection) return undefined;
  if (collection instanceof Map) {
    return collection.get(key);
  }
  if (typeof collection === "object" && Object.hasOwn(collection, key)) {
    return collection[key];
  }
  return undefined;
}

/**
 * Parse a Markdown image/link target `dest "title"`.
 * @param {string} raw
 * @returns {{ dest: string, title: string }}
 */
function parseDestAndTitle(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return { dest: "", title: "" };
  if (trimmed.startsWith("<")) {
    const closeIdx = trimmed.indexOf(">");
    if (closeIdx > 1) {
      const dest = trimmed.slice(1, closeIdx).trim();
      const rest = trimmed.slice(closeIdx + 1).trim();
      const titleMatch = /^(?:"([^"]*)"|'([^']*)')$/.exec(rest);
      return { dest, title: titleMatch?.[1] ?? titleMatch?.[2] ?? "" };
    }
  }
  const match = /^(\S+?)(?:\s+(?:"([^"]*)"|'([^']*)'))?$/.exec(trimmed);
  if (!match) return { dest: trimmed, title: "" };
  return {
    dest: match[1] ?? "",
    title: match[2] ?? match[3] ?? "",
  };
}

/**
 * Find matching closing `)` accounting for nested parentheses.
 * @param {string} str
 * @param {number} openParenIndex
 * @returns {number}
 */
function findClosingParen(str, openParenIndex) {
  let depth = 1;
  for (let i = openParenIndex + 1; i < str.length; i += 1) {
    const ch = str[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Find closing `]` accounting for nested brackets.
 * @param {string} str
 * @param {number} openBracketIndex
 * @returns {number}
 */
function findClosingBracket(str, openBracketIndex) {
  let depth = 1;
  for (let i = openBracketIndex + 1; i < str.length; i += 1) {
    const ch = str[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Find the closing `$` for an inline math span starting at `openIdx`.
 * Rejects currency expressions (`$100`, `10$20$`, `折扣$50，统计量$t$`) while allowing
 * pure-number inline math such as `$0.5$` or `$0$` when cleanly delimited.
 * @param {string} text
 * @param {number} openIdx
 * @returns {number}
 */
function findClosingInlineMath(text, openIdx) {
  if (text[openIdx] !== "$" || text[openIdx + 1] === "$") return -1;
  if (openIdx > 0 && /\d/.test(text[openIdx - 1] ?? "")) return -1;
  const nextChar = text[openIdx + 1] ?? "";
  if (!nextChar || /\s/.test(nextChar)) return -1;

  let endIdx = openIdx + 1;
  while (endIdx < text.length) {
    const cur = text[endIdx] ?? "";
    if (cur === "\n") return -1;
    if (cur === "\\") {
      endIdx += 2;
      continue;
    }
    if (cur === "$" && text[endIdx + 1] !== "$") {
      const prevChar = text[endIdx - 1] ?? "";
      const afterClose = text[endIdx + 1] ?? "";
      if (!prevChar || /\s/.test(prevChar) || /\d/.test(afterClose)) {
        return -1;
      }
      const expr = text.slice(openIdx + 1, endIdx).trim();
      if (
        !expr ||
        (/[，。、；：！？（）【】《》]/.test(expr) && !expr.includes("\\"))
      ) {
        return -1;
      }
      return endIdx;
    }
    endIdx += 1;
  }
  return -1;
}

/**
 * Scan Markdown outside fenced code blocks to collect images, LaTeX, and Mermaid diagrams.
 * @param {string} markdown
 * @returns {{
 *   images: Array<{ rawSrc: string, alt: string }>,
 *   blockLatex: string[],
 *   inlineLatex: string[],
 *   mermaidBlocks: string[],
 * }}
 */
export function extractWechatRenderAssets(markdown) {
  const body = stripLeadingFrontmatter(markdown);
  const lines = body.split("\n");
  /** @type {Array<{ rawSrc: string, alt: string }>} */
  const images = [];
  const seenImages = new Set();
  /** @type {string[]} */
  const blockLatex = [];
  const seenBlockLatex = new Set();
  /** @type {string[]} */
  const inlineLatex = [];
  const seenInlineLatex = new Set();
  /** @type {string[]} */
  const mermaidBlocks = [];
  const seenMermaid = new Set();

  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const fence = fenceMatch[1] ?? "```";
      const fenceChar = fence[0] ?? "`";
      const lang = (fenceMatch[2] ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
      const blockLines = [];
      i += 1;
      while (i < lines.length) {
        const cur = lines[i] ?? "";
        const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fence.length},}\\s*$`);
        if (closeRe.test(cur)) {
          i += 1;
          break;
        }
        blockLines.push(cur);
        i += 1;
      }
      if (lang === "mermaid") {
        const normalized = blockLines.join("\n").trim();
        if (normalized && !seenMermaid.has(normalized)) {
          seenMermaid.add(normalized);
          mermaidBlocks.push(normalized);
        }
      } else if (lang === "latex" || lang === "math") {
        const tex = blockLines.join("\n").trim();
        if (tex && !seenBlockLatex.has(tex)) {
          seenBlockLatex.add(tex);
          blockLatex.push(tex);
        }
      }
      continue;
    }

    const trimmed = line.trim();
    if (trimmed.startsWith("$$")) {
      const single = /^\$\$(.+?)\$\$\s*$/.exec(trimmed);
      if (single && single[1]?.trim()) {
        const tex = single[1].trim();
        if (!seenBlockLatex.has(tex)) {
          seenBlockLatex.add(tex);
          blockLatex.push(tex);
        }
        i += 1;
        continue;
      }
      if (trimmed === "$$") {
        const latexLines = [];
        let j = i + 1;
        let closed = false;
        while (j < lines.length) {
          if ((lines[j] ?? "").trim() === "$$") {
            closed = true;
            break;
          }
          latexLines.push(lines[j] ?? "");
          j += 1;
        }
        if (closed) {
          const tex = latexLines.join("\n").trim();
          if (tex && !seenBlockLatex.has(tex)) {
            seenBlockLatex.add(tex);
            blockLatex.push(tex);
          }
          i = j + 1;
          continue;
        }
      }
    }

    // Scan inline content (ignoring inline code spans)
    let cursor = 0;
    while (cursor < line.length) {
      if (line[cursor] === "\\") {
        cursor += 2;
        continue;
      }
      if (line[cursor] === "`") {
        let tickCount = 1;
        while (line[cursor + tickCount] === "`") tickCount += 1;
        const closeTicks = line.indexOf("`".repeat(tickCount), cursor + tickCount);
        cursor = closeTicks >= 0 ? closeTicks + tickCount : line.length;
        continue;
      }
      if (line[cursor] === "!" && line[cursor + 1] === "[") {
        const closeBracket = findClosingBracket(line, cursor + 1);
        if (closeBracket >= 0 && line[closeBracket + 1] === "(") {
          const closeParen = findClosingParen(line, closeBracket + 1);
          if (closeParen >= 0) {
            const alt = stripMilkdownImageRatio(
              unescapeMarkdownText(line.slice(cursor + 2, closeBracket)),
            );
            const rawTarget = line.slice(closeBracket + 2, closeParen);
            const { dest } = parseDestAndTitle(rawTarget);
            if (dest && !seenImages.has(dest)) {
              seenImages.add(dest);
              images.push({ rawSrc: dest, alt });
            }
            cursor = closeParen + 1;
            continue;
          }
        }
      }
      if (line[cursor] === "$" && line[cursor + 1] !== "$") {
        const found = findClosingInlineMath(line, cursor);
        if (found > cursor + 1) {
          const tex = line.slice(cursor + 1, found).trim();
          if (tex && !seenInlineLatex.has(tex)) {
            seenInlineLatex.add(tex);
            inlineLatex.push(tex);
          }
          cursor = found + 1;
          continue;
        }
      }
      cursor += 1;
    }

    i += 1;
  }

  return { images, blockLatex, inlineLatex, mermaidBlocks };
}

const CODE_KEYWORDS = new Set([
  "abstract", "as", "async", "await", "break", "case", "catch", "class",
  "const", "continue", "default", "def", "defer", "delete", "do", "elif",
  "else", "enum", "except", "export", "extends", "false", "finally", "fn",
  "for", "from", "func", "function", "go", "if", "impl", "import", "in",
  "interface", "let", "match", "new", "nil", "none", "null", "package",
  "pass", "private", "public", "pub", "raise", "return", "select", "self",
  "static", "struct", "switch", "this", "throw", "true", "try", "type",
  "typeof", "undefined", "use", "var", "void", "while", "with", "yield",
  "SELECT", "FROM", "WHERE", "INSERT", "INTO", "VALUES", "UPDATE", "SET",
  "DELETE", "CREATE", "TABLE", "JOIN", "LEFT", "RIGHT", "INNER", "ON",
  "GROUP", "BY", "ORDER", "LIMIT", "AND", "OR", "NOT", "NULL", "True", "False", "None",
]);

const C_STYLE_COMMENT_LANGS = new Set([
  "js", "jsx", "ts", "tsx", "mjs", "cjs", "c", "h", "cc", "cpp", "cxx", "hpp",
  "java", "kt", "kotlin", "swift", "go", "rs", "rust", "cs", "csharp", "php",
  "css", "scss", "less", "sass", "jsonc", "dart", "scala", "zig", "proto",
]);

/**
 * Lightweight tokenizer rendering inline syntax-highlighted code lines safe for WeChat MP.
 * Preserves spaces using `&nbsp;` so WeChat never collapses indentation on paste or API save.
 * @param {string} code
 * @param {string} lang
 * @param {WechatThemeTokens} theme
 * @returns {string}
 */
function renderHighlightedCodeLines(code, lang, theme) {
  const lowerLang = lang.toLowerCase();
  const hashComments = new Set([
    "py", "python", "sh", "bash", "zsh", "shell", "yaml", "yml", "toml", "ruby", "rb", "r",
  ]);
  const supportsHashComment = hashComments.has(lowerLang);
  const supportsSlashComment = C_STYLE_COMMENT_LANGS.has(lowerLang);
  const lines = code.replace(/\r\n?/g, "\n").split("\n");

  const preserveSpaces = (text) =>
    escapeHtml(text)
      .replace(/\t/g, "  ")
      .replace(/^( +)/, (m) => "&nbsp;".repeat(m.length))
      .replace(/ {2,}/g, (m) => `&nbsp;`.repeat(m.length - 1) + " ");

  let tokenPattern =
    `"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\`(?:\\\\.|[^\`\\\\])*\`|\\b\\d+(?:\\.\\d+)?\\b|\\b[A-Za-z_][A-Za-z0-9_]*\\b`;
  if (supportsSlashComment) {
    tokenPattern = `(?<!:)\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/|${tokenPattern}`;
  }
  if (supportsHashComment) {
    tokenPattern = `#[^\\n]*|${tokenPattern}`;
  }
  const tokenRe = new RegExp(`(${tokenPattern})`, "g");

  return lines
    .map((line) => {
      if (!line) return "&nbsp;";
      let out = "";
      let lastIdx = 0;
      tokenRe.lastIndex = 0;
      let m;
      while ((m = tokenRe.exec(line)) !== null) {
        if (m.index > lastIdx) {
          out += preserveSpaces(line.slice(lastIdx, m.index));
        }
        const tok = m[0];
        let color = "";
        if (
          tok.startsWith("//") ||
          tok.startsWith("/*") ||
          (supportsHashComment && tok.startsWith("#"))
        ) {
          color = theme.codeComment;
        } else if (
          tok.startsWith('"') ||
          tok.startsWith("'") ||
          tok.startsWith("`")
        ) {
          color = theme.codeString;
        } else if (/^\d/.test(tok)) {
          color = theme.codeNumber;
        } else if (CODE_KEYWORDS.has(tok)) {
          color = theme.codeKeyword;
        }
        const escaped = preserveSpaces(tok);
        out += color
          ? `<span style="color:${color};">${escaped}</span>`
          : escaped;
        lastIdx = m.index + tok.length;
      }
      if (lastIdx < line.length) {
        out += preserveSpaces(line.slice(lastIdx));
      }
      return out || "&nbsp;";
    })
    .join("<br/>");
}

/**
 * @typedef {Object} WechatRenderCtx
 * @property {WechatThemeTokens} theme
 * @property {boolean} footnoteLinks
 * @property {Record<string, string> | Map<string, string> | undefined} imageUrlMap
 * @property {Record<string, { src: string, width?: number, height?: number, baselineOffset?: number }> | Map<string, { src: string, width?: number, height?: number, baselineOffset?: number }> | undefined} visualMap
 * @property {Map<string, string> | ((raw: string) => string) | undefined} citationLabels
 * @property {Array<{ index: number, label: string, url: string }>} footnotes
 * @property {Map<string, number>} footnoteIndexByUrl
 * @property {string[]} imageUrls
 * @property {string[]} plainParts
 */

/**
 * @param {string} rawSrc
 * @param {WechatRenderCtx} ctx
 * @returns {string}
 */
function resolveRenderImageSrc(rawSrc, ctx) {
  const trimmed = rawSrc.trim();
  const mapped = lookupMapOrRecord(ctx.imageUrlMap, trimmed);
  const candidate =
    typeof mapped === "string" && mapped.trim() ? mapped.trim() : trimmed;
  if (!isSafeImageSrc(candidate)) return "";
  return candidate;
}

/**
 * @param {string} key
 * @param {WechatRenderCtx} ctx
 * @returns {{ src: string, width?: number, height?: number, baselineOffset?: number } | null}
 */
function lookupVisualAsset(key, ctx) {
  const hit = lookupMapOrRecord(ctx.visualMap, key);
  if (!hit || typeof hit !== "object") {
    return null;
  }
  if (typeof hit.html === "string" && hit.html.trim()) {
    return { html: hit.html };
  }
  if (typeof hit.src !== "string") {
    return null;
  }
  const src = hit.src.trim();
  if (!src || !isSafeImageSrc(src)) return null;
  return {
    src,
    width: typeof hit.width === "number" ? hit.width : undefined,
    height: typeof hit.height === "number" ? hit.height : undefined,
    baselineOffset:
      typeof hit.baselineOffset === "number" ? hit.baselineOffset : undefined,
  };
}

/**
 * Append a rendered hyperlink (converted to numbered footnote when `footnoteLinks` is on).
 * @param {string} labelHtml
 * @param {string} labelPlain
 * @param {string} dest
 * @param {string} title
 * @param {WechatRenderCtx} ctx
 * @returns {{ html: string, plain: string }}
 */
function renderLinkOutput(labelHtml, labelPlain, dest, title, ctx) {
  const t = ctx.theme;
  const cleanTitle = unescapeMarkdownText(title);
  if (!isSafeLinkHref(dest)) {
    return { html: labelHtml, plain: labelPlain };
  }
  if (
    ctx.footnoteLinks &&
    /^https?:\/\//i.test(dest) &&
    !isWechatInternalHref(dest)
  ) {
    let idx = ctx.footnoteIndexByUrl.get(dest);
    if (!idx) {
      idx = ctx.footnotes.length + 1;
      ctx.footnoteIndexByUrl.set(dest, idx);
      ctx.footnotes.push({
        index: idx,
        label: labelPlain || cleanTitle || dest,
        url: dest,
      });
    }
    return {
      html: `<span style="color:${t.accent};border-bottom:1px solid ${t.accent};padding-bottom:1px;">${labelHtml}</span><sup style="color:${t.accent};font-size:11px;margin-left:2px;">[${idx}]</sup>`,
      plain: `${labelPlain}[${idx}]`,
    };
  }
  return {
    html: `<a href="${escapeAttr(dest)}"${cleanTitle ? ` title="${escapeAttr(cleanTitle)}"` : ""} style="color:${t.accent};text-decoration:underline;">${labelHtml}</a>`,
    plain: labelPlain,
  };
}

/**
 * Advance past inline syntax (`\\`, `` `...` ``, `$...$`, `![...](...)`, `[...](...)`)
 * whose interior characters must not close outer inline delimiters.
 * @param {string} text
 * @param {number} scan
 * @returns {number} New scan index, or `-1` if `scan` is not at a skippable construct.
 */
function skipNonDelimiterSpan(text, scan) {
  const cur = text[scan] ?? "";
  if (cur === "\\") {
    return Math.min(text.length, scan + 2);
  }
  if (cur === "`") {
    let tickLen = 1;
    while (text[scan + tickLen] === "`") tickLen += 1;
    const closeTick = text.indexOf("`".repeat(tickLen), scan + tickLen);
    return closeTick >= 0 ? closeTick + tickLen : text.length;
  }
  if (cur === "$" && text[scan + 1] !== "$") {
    const closeMath = findClosingInlineMath(text, scan);
    if (closeMath > scan) return closeMath + 1;
  }
  if (cur === "!" && text[scan + 1] === "[") {
    const closeBracket = findClosingBracket(text, scan + 1);
    if (closeBracket >= 0 && text[closeBracket + 1] === "(") {
      const closeParen = findClosingParen(text, closeBracket + 1);
      if (closeParen >= 0) return closeParen + 1;
    }
  }
  if (cur === "[") {
    const closeBracket = findClosingBracket(text, scan);
    if (closeBracket >= 0 && text[closeBracket + 1] === "(") {
      const closeParen = findClosingParen(text, closeBracket + 1);
      if (closeParen >= 0) return closeParen + 1;
    }
  }
  return -1;
}

/**
 * Find closing `~~` delimiter, skipping escaped chars, inline code, inline math, and links.
 * @param {string} text
 * @param {number} openIdx
 * @returns {number}
 */
function findClosingStrikethrough(text, openIdx) {
  const afterOpen = text[openIdx + 2] ?? "";
  if (!afterOpen || /\s/.test(afterOpen)) return -1;

  let scan = openIdx + 2;
  while (scan < text.length) {
    const skipped = skipNonDelimiterSpan(text, scan);
    if (skipped > scan) {
      scan = skipped;
      continue;
    }
    if (text[scan] === "~" && text[scan + 1] === "~") {
      const prev = text[scan - 1] ?? "";
      if (prev && !/\s/.test(prev) && text[scan + 2] !== "~") {
        return scan;
      }
    }
    scan += 1;
  }
  return -1;
}

/**
 * Resolve a matching closing boundary for an emphasis/strong run (`*` or `_`) at `openIdx`,
 * supporting `***both***`, `***bold** italic*`, `***italic* bold**`, `*italic **bold***`,
 * `**bold *italic***`, and nested `**outer **inner** end**`, while ignoring delimiters inside
 * code spans, inline math `$...$`, and Markdown link/image spans.
 * @param {string} text
 * @param {number} openIdx
 * @param {string} ch
 * @param {number} openRunLength
 * @param {{ wordBoundary?: boolean }} [opts]
 * @returns {{ tagRun: 1 | 2 | 3, innerStart: number, innerEnd: number, afterCloseIdx: number } | null}
 */
function findEmphasisMatch(text, openIdx, ch, openRunLength, opts = {}) {
  const openRun = Math.min(3, openRunLength);
  if (openRun <= 0) return null;
  const prevOpen = openIdx > 0 ? (text[openIdx - 1] ?? "") : "";
  const afterOpen = text[openIdx + openRunLength] ?? "";
  if (!afterOpen || /\s/.test(afterOpen)) return null;
  if (opts.wordBoundary && /[A-Za-z0-9]/.test(prevOpen)) return null;

  /** @type {Array<{ root: boolean, idx: number, origLen: number, rem: number, canOpen: boolean, canClose: boolean }>} */
  const stack = [
    {
      root: true,
      idx: openIdx,
      origLen: openRun,
      rem: openRun,
      canOpen: true,
      canClose: false,
    },
  ];
  let rootFirstCloseScan = -1;
  let scan = openIdx + openRunLength;

  while (scan < text.length) {
    const skipped = skipNonDelimiterSpan(text, scan);
    if (skipped > scan) {
      scan = skipped;
      continue;
    }

    const cur = text[scan] ?? "";
    if (cur !== ch) {
      scan += 1;
      continue;
    }

    let runLen = 1;
    while (text[scan + runLen] === ch) runLen += 1;
    const prev = text[scan - 1] ?? "";
    const next = text[scan + runLen] ?? "";
    const canClose = Boolean(
      prev &&
        !/\s/.test(prev) &&
        (!opts.wordBoundary || !/[A-Za-z0-9]/.test(next)),
    );
    const canOpen = Boolean(
      next &&
        !/\s/.test(next) &&
        (!opts.wordBoundary || !/[A-Za-z0-9]/.test(prev)),
    );

    const closerOrigLen = runLen;
    let closerRem = runLen;
    let closerOffset = 0;

    if (canClose) {
      while (closerRem > 0 && stack.length > 0) {
        let matchIdx = -1;
        for (let s = stack.length - 1; s >= 0; s -= 1) {
          const opener = stack[s];
          if (!opener || opener.rem <= 0) continue;
          if (
            (opener.canClose || canOpen) &&
            (opener.origLen + closerOrigLen) % 3 === 0 &&
            (opener.origLen % 3 !== 0 || closerOrigLen % 3 !== 0)
          ) {
            continue;
          }
          // Protect `**A* 算法**` from letting a trailing non-opening `*` split root `**`
          if (opener.root && opener.origLen === 2 && closerOrigLen === 1 && !canOpen) {
            continue;
          }
          matchIdx = s;
          break;
        }
        if (matchIdx < 0) break;

        const opener = stack[matchIdx];
        if (!opener) break;
        const use = closerRem >= 2 && opener.rem >= 2 ? 2 : 1;
        opener.rem -= use;
        closerRem -= use;
        const innerEnd = scan + closerOffset;
        closerOffset += use;
        stack.length = opener.rem === 0 && !opener.root ? matchIdx : matchIdx + 1;

        if (opener.root) {
          if (rootFirstCloseScan < 0) {
            rootFirstCloseScan = scan;
          }
          if (opener.rem === 0) {
            if (openRun === 3 && rootFirstCloseScan === scan) {
              return {
                tagRun: 3,
                innerStart: openIdx + openRunLength,
                innerEnd: scan + closerOffset - 3,
                afterCloseIdx: scan + closerOffset,
              };
            }
            const tagRun = /** @type {1 | 2} */ (use);
            return {
              tagRun,
              innerStart: openIdx + tagRun,
              innerEnd,
              afterCloseIdx: scan + closerOffset,
            };
          }
        }
      }
    }

    if (closerRem > 0 && canOpen) {
      stack.push({
        root: false,
        idx: scan + closerOffset,
        origLen: closerOrigLen,
        rem: closerRem,
        canOpen,
        canClose,
      });
    }

    scan += runLen;
  }

  return null;
}

/**
 * Render inline Markdown into WeChat-compatible inline HTML.
 * @param {string} text
 * @param {WechatRenderCtx} ctx
 * @returns {{ html: string, plain: string }}
 */
function renderInline(text, ctx) {
  const t = ctx.theme;
  let html = "";
  let plain = "";
  let i = 0;

  while (i < text.length) {
    const ch = text[i] ?? "";

    // Escaped character (full CommonMark §2.4 ASCII punctuation set)
    if (ch === "\\" && i + 1 < text.length) {
      const next = text[i + 1] ?? "";
      if (COMMONMARK_ESCAPABLE_RE.test(next)) {
        html += escapeHtml(next);
        plain += next;
        i += 2;
        continue;
      }
    }

    // HTML entity character reference (`&amp;`, `&#x20;`, `&#39;`, etc.)
    if (ch === "&") {
      const entity = decodeMarkdownHtmlEntityAt(text, i);
      if (entity) {
        html += escapeHtml(entity.char);
        plain += entity.char;
        i += entity.length;
        continue;
      }
    }

    // Inline `<br>` / `<br />` and CommonMark `<https://...>` / `<mailto:...>` autolinks
    if (ch === "<") {
      const brMatch = /^<br\s*\/?>/i.exec(text.slice(i));
      if (brMatch) {
        html += "<br/>";
        plain += "\n";
        i += brMatch[0].length;
        continue;
      }
      const autoMatch = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(
        text.slice(i),
      );
      if (autoMatch?.[1]) {
        const href = autoMatch[1];
        const linked = renderLinkOutput(escapeHtml(href), href, href, "", ctx);
        html += linked.html;
        plain += linked.plain;
        i += autoMatch[0].length;
        continue;
      }
    }

    // Hard line break `<br>` / newline
    if (ch === "\n") {
      html += "<br/>";
      plain += "\n";
      i += 1;
      continue;
    }

    // Inline code span
    if (ch === "`") {
      let tickLen = 1;
      while (text[i + tickLen] === "`") tickLen += 1;
      const needle = "`".repeat(tickLen);
      const closeIdx = text.indexOf(needle, i + tickLen);
      if (closeIdx >= 0) {
        let codeText = text.slice(i + tickLen, closeIdx);
        if (codeText.startsWith(" ") && codeText.endsWith(" ") && codeText.trim()) {
          codeText = codeText.slice(1, -1);
        }
        html += `<code style="background:${t.inlineCodeBg};color:${t.inlineCodeText};padding:2px 6px;border-radius:4px;font-family:Menlo,Monaco,Consolas,monospace;font-size:0.9em;word-break:normal;overflow-wrap:anywhere;">${escapeHtml(codeText)}</code>`;
        plain += codeText;
        i = closeIdx + tickLen;
        continue;
      }
    }

    // Inline math `$...$`
    if (ch === "$" && text[i + 1] !== "$") {
      const found = findClosingInlineMath(text, i);
      if (found > i + 1) {
        const expr = text.slice(i + 1, found).trim();
        if (expr) {
          const visual = lookupVisualAsset(`latex-inline:${expr}`, ctx);
          if (visual?.html) {
            html += `<span data-blog-studio-math="inline" style="display:inline-block;vertical-align:baseline;">${visual.html}</span>`;
          } else {
            const simpleHtml = renderSimpleInlineLatexHtml(expr);
            if (simpleHtml) {
              html += simpleHtml;
            } else if (visual?.src) {
              ctx.imageUrls.push(visual.src);
              const cssWidth =
                typeof visual.width === "number" && visual.width > 0
                  ? Math.round(visual.width)
                  : null;
              const widthAttr = cssWidth ? ` width="${cssWidth}"` : "";
              const widthStyle = cssWidth ? `width:${cssWidth}px;` : "";
              const valign =
                typeof visual.baselineOffset === "number" &&
                Number.isFinite(visual.baselineOffset)
                  ? `${Math.abs(visual.baselineOffset) < 0.05 ? "0px" : `${(-visual.baselineOffset).toFixed(1)}px`}`
                  : "middle";
              html += `<img data-blog-studio-math="inline" src="${escapeAttr(visual.src)}" alt="${escapeAttr(expr)}"${widthAttr} style="display:inline-block;${widthStyle}max-width:100%;height:auto;vertical-align:${valign};margin:0 1px;border-radius:2px;" />`;
            } else {
              html += `<span style="font-family:Cambria,Georgia,'Times New Roman',serif;font-style:italic;padding:0 2px;color:${t.text};">${escapeHtml(expr)}</span>`;
            }
          }
          plain += `$${expr}$`;
          i = found + 1;
          continue;
        }
      }
    }

    // Image `![alt](dest "title")`
    if (ch === "!" && text[i + 1] === "[") {
      const closeBracket = findClosingBracket(text, i + 1);
      if (closeBracket >= 0 && text[closeBracket + 1] === "(") {
        const closeParen = findClosingParen(text, closeBracket + 1);
        if (closeParen >= 0) {
          const alt = stripMilkdownImageRatio(
            unescapeMarkdownText(text.slice(i + 2, closeBracket)),
          );
          const { dest, title: rawImgTitle } = parseDestAndTitle(
            text.slice(closeBracket + 2, closeParen),
          );
          const title = unescapeMarkdownText(rawImgTitle).trim();
          const resolved = resolveRenderImageSrc(dest, ctx);
          const caption = title || alt;
          if (resolved) {
            ctx.imageUrls.push(resolved);
            html += `<section data-blog-studio-figure="1" style="margin:18px 0;text-align:center;"><img src="${escapeAttr(resolved)}"${alt ? ` alt="${escapeAttr(alt)}"` : ""}${title ? ` title="${escapeAttr(title)}"` : ""} style="max-width:100%;height:auto;border-radius:6px;display:block;margin:0 auto;" />${caption ? `<p style="margin:8px 0 0;font-size:13px;color:${t.muted};line-height:1.5;text-align:center;">${escapeHtml(caption)}</p>` : ""}</section>`;
          } else if (caption) {
            html += escapeHtml(caption);
          }
          plain += caption ? `[图片: ${caption}]` : "";
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Pandoc citation `[@key...]` / `[-@key...]` / `[see @key...]` (must come before generic `[text](url)`)
    if (ch === "[") {
      const closeBracket = findClosingBracket(text, i);
      if (closeBracket > i + 2 && text[closeBracket + 1] !== "(") {
        const rawCitation = text.slice(i + 1, closeBracket);
        if (/(?:^|[;\s])-?@[A-Za-z0-9_]/.test(rawCitation)) {
          let resolvedLabel = "";
          if (typeof ctx.citationLabels === "function") {
            resolvedLabel = ctx.citationLabels(rawCitation) ?? "";
          } else if (ctx.citationLabels instanceof Map) {
            resolvedLabel = ctx.citationLabels.get(rawCitation) ?? "";
          }
          if (resolvedLabel) {
            html += `<span style="color:${t.accent};">${escapeHtml(resolvedLabel)}</span>`;
            plain += resolvedLabel;
            i = closeBracket + 1;
            continue;
          }
          if (/^\s*-?@[A-Za-z0-9_]/.test(rawCitation)) {
            const fallback = `[${rawCitation}]`;
            html += escapeHtml(fallback);
            plain += fallback;
            i = closeBracket + 1;
            continue;
          }
        }
      }
    }

    // Link `[label](href "title")`
    if (ch === "[") {
      const closeBracket = findClosingBracket(text, i);
      if (closeBracket >= 0 && text[closeBracket + 1] === "(") {
        const closeParen = findClosingParen(text, closeBracket + 1);
        if (closeParen >= 0) {
          const rawLabel = text.slice(i + 1, closeBracket);
          const { dest, title } = parseDestAndTitle(
            text.slice(closeBracket + 2, closeParen),
          );
          const inner = renderInline(rawLabel, ctx);
          const linked = renderLinkOutput(inner.html, inner.plain, dest, title, ctx);
          html += linked.html;
          plain += linked.plain;
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Strikethrough `~~...~~`
    if (ch === "~" && text[i + 1] === "~") {
      const closeIdx = findClosingStrikethrough(text, i);
      if (closeIdx > i + 2) {
        const inner = renderInline(text.slice(i + 2, closeIdx), ctx);
        html += `<del style="color:${t.muted};text-decoration:line-through;">${inner.html}</del>`;
        plain += inner.plain;
        i = closeIdx + 2;
        continue;
      }
    }

    // Emphasis / Strong (`*`, `**`, `***`, `_`, `__`, `___`)
    if (ch === "*" || ch === "_") {
      let openRunLength = 1;
      while (text[i + openRunLength] === ch) openRunLength += 1;
      const match = findEmphasisMatch(text, i, ch, openRunLength, {
        wordBoundary: ch === "_",
      });
      if (match) {
        const inner = renderInline(
          text.slice(match.innerStart, match.innerEnd),
          ctx,
        );
        if (match.tagRun === 3) {
          html += `<strong style="font-weight:700;color:${t.text};"><em style="font-style:italic;">${inner.html}</em></strong>`;
        } else if (match.tagRun === 2) {
          html += `<strong style="font-weight:700;color:${t.text};">${inner.html}</strong>`;
        } else {
          html += `<em style="font-style:italic;">${inner.html}</em>`;
        }
        plain += inner.plain;
        i = match.afterCloseIdx;
        continue;
      }
    }

    html += escapeHtml(ch);
    plain += ch;
    i += 1;
  }

  return { html, plain };
}

/**
 * @param {number} level
 * @param {string} inlineHtml
 * @param {WechatThemeTokens} theme
 * @returns {string}
 */
function renderHeadingHtml(level, inlineHtml, theme) {
  if (level === 1) {
    return `<h1 style="margin:28px 0 14px;font-size:22px;font-weight:700;line-height:1.4;color:${theme.text};border-bottom:2px solid ${theme.accent};padding-bottom:8px;">${inlineHtml}</h1>`;
  }
  if (level === 2) {
    if (theme.h2Variant === "pill") {
      return `<h2 style="margin:26px 0 14px;font-size:18px;font-weight:700;line-height:1.4;"><span style="display:inline-block;background:${theme.accent};color:#ffffff;padding:4px 12px;border-radius:6px;">${inlineHtml}</span></h2>`;
    }
    if (theme.h2Variant === "underline") {
      return `<h2 style="margin:26px 0 14px;font-size:18px;font-weight:700;line-height:1.4;color:${theme.text};border-bottom:1px solid ${theme.border};padding-bottom:6px;">${inlineHtml}</h2>`;
    }
    if (theme.h2Variant === "border") {
      return `<h2 style="margin:26px 0 14px;font-size:18px;font-weight:700;line-height:1.4;color:${theme.accent};border-left:4px solid ${theme.accent};padding:2px 0 2px 10px;background:${theme.softBg};">${inlineHtml}</h2>`;
    }
    return `<h2 style="margin:26px 0 14px;font-size:18px;font-weight:700;line-height:1.4;color:${theme.text};border-left:4px solid ${theme.accent};padding-left:10px;">${inlineHtml}</h2>`;
  }
  if (level === 3) {
    return `<h3 style="margin:22px 0 10px;font-size:16px;font-weight:700;line-height:1.45;color:${theme.text};"><span style="color:${theme.accent};margin-right:6px;">▍</span>${inlineHtml}</h3>`;
  }
  const sizes = { 4: "15px", 5: "14px", 6: "13px" };
  const fontSize = sizes[/** @type {4 | 5 | 6} */ (level)] ?? "14px";
  return `<h${level} style="margin:18px 0 8px;font-size:${fontSize};font-weight:700;line-height:1.45;color:${theme.text};">${inlineHtml}</h${level}>`;
}

/**
 * Parse pipe-delimited table row into cells.
 * @param {string} line
 * @returns {string[]}
 */
function splitTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  /** @type {string[]} */
  const cells = [];
  let cur = "";
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === "\\" && trimmed[i + 1] === "|") {
      cur += "|";
      i += 1;
      continue;
    }
    if (trimmed[i] === "|") {
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += trimmed[i];
  }
  cells.push(cur.trim());
  return cells;
}

/**
 * @param {string} sepLine
 * @returns {Array<"left" | "center" | "right"> | null}
 */
function parseTableSeparator(sepLine) {
  if (!sepLine.includes("|")) return null;
  const cells = splitTableRow(sepLine);
  if (cells.length === 0) return null;
  /** @type {Array<"left" | "center" | "right">} */
  const aligns = [];
  for (const cell of cells) {
    const m = /^(:?)-+(:?)$/.exec(cell.trim());
    if (!m) return null;
    if (m[1] === ":" && m[2] === ":") aligns.push("center");
    else if (m[2] === ":") aligns.push("right");
    else aligns.push("left");
  }
  return aligns;
}

/**
 * @param {string} line
 * @returns {{ indent: number, ordered: boolean, order: number, checked: boolean | null, text: string } | null}
 */
function parseListLine(line) {
  const m = /^(\s*)(?:([-*+])|(\d{1,4})\.)\s+(.*)$/.exec(line);
  if (!m) return null;
  const indent = (m[1] ?? "").replace(/\t/g, "  ").length;
  const ordered = Boolean(m[3]);
  const order = ordered ? Number.parseInt(m[3] ?? "1", 10) : 1;
  let text = m[4] ?? "";
  /** @type {boolean | null} */
  let checked = null;
  const taskMatch = /^\[( |x|X)\]\s+(.*)$/.exec(text);
  if (taskMatch) {
    checked = taskMatch[1]?.toLowerCase() === "x";
    text = taskMatch[2] ?? "";
  }
  return { indent, ordered, order, checked, text };
}

/**
 * @param {string} line
 * @returns {boolean}
 */
function isBlockStarter(line) {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^ {0,3}(`{3,}|~{3,})/.test(line)) return true;
  if (/^ {0,3}#{1,6}(?:[ \t]|$)/.test(line)) return true;
  if (/^ {0,3}(?:[-*_])(?:\s*\1){2,}\s*$/.test(line)) return true;
  if (/^ {0,3}>/.test(line)) return true;
  if (parseListLine(line)) return true;
  if (trimmed.startsWith("$$")) return true;
  return false;
}

/**
 * Render nested list block recursively.
 * @param {string[]} lines
 * @param {number} startIdx
 * @param {number} baseIndent
 * @param {boolean} ordered
 * @param {WechatRenderCtx} ctx
 * @returns {{ html: string, nextIdx: number }}
 */
function renderListBlock(lines, startIdx, baseIndent, ordered, ctx) {
  const t = ctx.theme;
  const tag = ordered ? "ol" : "ul";
  const firstMeta = parseListLine(lines[startIdx] ?? "");
  const startAttr =
    ordered && firstMeta && firstMeta.order !== 1
      ? ` start="${firstMeta.order}"`
      : "";
  const listStyle = ordered
    ? `margin:12px 0;padding-left:24px;color:${t.text};font-size:15.5px;line-height:1.75;list-style-type:decimal;`
    : `margin:12px 0;padding-left:22px;color:${t.text};font-size:15.5px;line-height:1.75;list-style-type:disc;`;

  /** @type {string[]} */
  const itemsHtml = [];
  let i = startIdx;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const meta = parseListLine(line);
    if (!meta || meta.indent < baseIndent || (meta.indent === baseIndent && meta.ordered !== ordered)) {
      break;
    }
    if (meta.indent > baseIndent) {
      const nested = renderListBlock(lines, i, meta.indent, meta.ordered, ctx);
      if (itemsHtml.length > 0) {
        const prevItem = itemsHtml[itemsHtml.length - 1] ?? "";
        itemsHtml[itemsHtml.length - 1] = prevItem.replace(
          /<\/li>$/,
          `${nested.html}</li>`,
        );
      } else {
        itemsHtml.push(`<li style="margin:6px 0;">${nested.html}</li>`);
      }
      i = nested.nextIdx;
      continue;
    }

    let itemCombined = meta.text;
    i += 1;
    while (i < lines.length) {
      const nextLine = lines[i] ?? "";
      if (!nextLine.trim()) break;
      const nextMeta = parseListLine(nextLine);
      if (nextMeta) break;
      if (isBlockStarter(nextLine)) break;
      if (itemCombined.endsWith("  ") || itemCombined.endsWith("\\")) {
        itemCombined = `${itemCombined.replace(/(?: {2}|\\)$/, "")}\n${nextLine.trim()}`;
      } else {
        itemCombined = `${itemCombined.trimEnd()} ${nextLine.trim()}`;
      }
      i += 1;
    }

    // Consume single blank line between list items if followed by another item at >= baseIndent
    if (i < lines.length && !(lines[i] ?? "").trim()) {
      const afterBlank = parseListLine(lines[i + 1] ?? "");
      if (
        afterBlank &&
        afterBlank.indent >= baseIndent &&
        (afterBlank.indent > baseIndent || afterBlank.ordered === ordered)
      ) {
        i += 1;
      }
    }

    const inline = renderInline(itemCombined, ctx);
    const taskPrefix =
      meta.checked === true ? "☑ " : meta.checked === false ? "☐ " : "";
    ctx.plainParts.push(`${meta.ordered ? `${meta.order}. ` : "- "}${taskPrefix}${inline.plain}`);
    itemsHtml.push(
      `<li style="margin:6px 0;font-size:15.5px;line-height:1.75;color:${t.text};">${taskPrefix}${inline.html}</li>`,
    );
  }

  return {
    html: `<${tag}${startAttr} style="${listStyle}">${itemsHtml.join("")}</${tag}>`,
    nextIdx: i,
  };
}

/**
 * @param {string} tex
 * @param {WechatRenderCtx} ctx
 * @returns {string}
 */
function renderBlockLatexSection(tex, ctx) {
  const t = ctx.theme;
  const visual = lookupVisualAsset(`latex:${tex}`, ctx);
  ctx.plainParts.push(`$$${tex}$$`);
  if (visual?.html) {
    return `<section data-blog-studio-figure="1" data-blog-studio-math="block" style="margin:18px 0;text-align:center;overflow-x:auto;">${visual.html}</section>`;
  }
  if (visual?.src) {
    ctx.imageUrls.push(visual.src);
    const cssWidth =
      typeof visual.width === "number" && visual.width > 0
        ? Math.round(visual.width)
        : null;
    const widthAttr = cssWidth ? ` width="${cssWidth}"` : "";
    const widthStyle = cssWidth ? `width:${cssWidth}px;` : "";
    const singleLineAlt =
      String(tex ?? "").replace(/\s+/g, " ").trim().slice(0, 200) || "Formula";
    return `<section data-blog-studio-figure="1" style="margin:18px 0;text-align:center;"><img data-blog-studio-math="block" src="${escapeAttr(visual.src)}" alt="${escapeAttr(singleLineAlt)}"${widthAttr} style="${widthStyle}max-width:100%;height:auto;display:block;margin:0 auto;border-radius:4px;" /></section>`;
  }
  return `<section style="margin:16px 0;padding:12px 16px;background:${t.softBg};border:1px solid ${t.border};border-radius:6px;text-align:center;font-family:Cambria,Georgia,'Times New Roman',serif;font-size:15px;color:${t.text};overflow-x:auto;">${escapeHtml(tex)}</section>`;
}

/**
 * Render block Markdown lines into HTML.
 * @param {string[]} lines
 * @param {WechatRenderCtx} ctx
 * @returns {string}
 */
function renderBlocks(lines, ctx) {
  const t = ctx.theme;
  /** @type {string[]} */
  const chunks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block, Mermaid diagram, or fenced LaTeX block
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const fence = fenceMatch[1] ?? "```";
      const fenceChar = fence[0] ?? "`";
      const lang = (fenceMatch[2] ?? "").trim().split(/\s+/)[0] ?? "";
      const blockLines = [];
      i += 1;
      while (i < lines.length) {
        const cur = lines[i] ?? "";
        const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fence.length},}\\s*$`);
        if (closeRe.test(cur)) {
          i += 1;
          break;
        }
        blockLines.push(cur);
        i += 1;
      }
      const rawCode = blockLines.join("\n");
      const lowerLang = lang.toLowerCase();
      if (lowerLang === "mermaid") {
        const normalized = rawCode.trim();
        const visual = lookupVisualAsset(`mermaid:${normalized}`, ctx);
        if (visual?.html) {
          ctx.plainParts.push("[流程图]");
          chunks.push(
            `<section data-blog-studio-figure="1" data-blog-studio-mermaid="1" style="margin:18px 0;text-align:center;">${visual.html}</section>`,
          );
          continue;
        }
        if (visual?.src) {
          ctx.imageUrls.push(visual.src);
          ctx.plainParts.push("[流程图]");
          const cssWidth =
            typeof visual.width === "number" && visual.width > 0
              ? Math.round(visual.width)
              : null;
          const widthAttr = cssWidth ? ` width="${cssWidth}"` : "";
          const widthStyle = cssWidth ? `width:${cssWidth}px;` : "";
          chunks.push(
            `<section data-blog-studio-figure="1" style="margin:18px 0;text-align:center;"><img src="${escapeAttr(visual.src)}" alt="Mermaid Diagram"${widthAttr} style="${widthStyle}max-width:100%;height:auto;border-radius:6px;display:block;margin:0 auto;" /></section>`,
          );
          continue;
        }
      } else if (lowerLang === "latex" || lowerLang === "math") {
        const normalized = rawCode.trim();
        if (normalized) {
          chunks.push(renderBlockLatexSection(normalized, ctx));
          continue;
        }
      }
      ctx.plainParts.push(rawCode);
      const highlighted = renderHighlightedCodeLines(rawCode, lang, t);
      const headerHtml =
        t.id === "minimal"
          ? lang
            ? `<section style="padding:6px 14px;background:${t.codeHeaderBg};color:${t.muted};font-size:11px;font-family:Menlo,Monaco,Consolas,monospace;text-transform:uppercase;letter-spacing:0.06em;">${escapeHtml(lang)}</section>`
            : ""
          : `<section style="padding:8px 14px;background:${t.codeHeaderBg};display:flex;align-items:center;justify-content:space-between;"><span style="font-size:12px;letter-spacing:2px;"><span style="color:#ff5f56;">●</span> <span style="color:#ffbd2e;">●</span> <span style="color:#27c93f;">●</span></span>${lang ? `<span style="color:#9ca3af;font-size:11px;font-family:Menlo,Monaco,Consolas,monospace;">${escapeHtml(lang)}</span>` : ""}</section>`;
      chunks.push(
        `<section style="margin:18px 0;border-radius:8px;overflow:hidden;border:1px solid ${t.border};background:${t.codeBg};">${headerHtml}<pre style="margin:0;padding:14px 16px;overflow-x:auto;background:${t.codeBg};color:${t.codeText};font-family:Menlo,Monaco,Consolas,'Courier New',monospace;font-size:13px;line-height:1.6;white-space:pre;word-wrap:normal;"><code style="font-family:inherit;white-space:pre;">${highlighted}</code></pre></section>`,
      );
      continue;
    }

    // Block LaTeX `$$...$$`
    const trimmed = line.trim();
    if (trimmed.startsWith("$$")) {
      let tex = "";
      let consumed = false;
      const single = /^\$\$(.+?)\$\$\s*$/.exec(trimmed);
      if (single && single[1]?.trim()) {
        tex = single[1].trim();
        i += 1;
        consumed = true;
      } else if (trimmed === "$$") {
        const latexLines = [];
        let j = i + 1;
        while (j < lines.length) {
          if ((lines[j] ?? "").trim() === "$$") {
            tex = latexLines.join("\n").trim();
            i = j + 1;
            consumed = true;
            break;
          }
          latexLines.push(lines[j] ?? "");
          j += 1;
        }
      }
      if (consumed && tex) {
        chunks.push(renderBlockLatexSection(tex, ctx));
        continue;
      }
    }

    // ATX Heading `#`..`######`
    const headingMatch = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/.exec(line);
    if (headingMatch) {
      const level = (headingMatch[1] ?? "#").length;
      const rawHeading = (headingMatch[2] ?? "")
        .replace(/(?:^|[ \t]+)#+[ \t]*$/, "")
        .trim();
      const inline = renderInline(rawHeading, ctx);
      ctx.plainParts.push(inline.plain);
      chunks.push(renderHeadingHtml(level, inline.html, t));
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      chunks.push(
        `<hr style="border:none;border-top:1px solid ${t.border};margin:24px 0;" />`,
      );
      i += 1;
      continue;
    }

    // Blockquote
    if (/^ {0,3}>/.test(line)) {
      const quoteLines = [];
      while (i < lines.length) {
        const cur = lines[i] ?? "";
        if (/^ {0,3}>/.test(cur)) {
          quoteLines.push(cur.replace(/^ {0,3}>\s?/, ""));
          i += 1;
        } else if (cur.trim() && !isBlockStarter(cur) && quoteLines.length > 0) {
          quoteLines.push(cur);
          i += 1;
        } else {
          break;
        }
      }
      const innerHtml = renderBlocks(quoteLines, ctx);
      chunks.push(
        `<blockquote style="margin:18px 0;padding:12px 16px;border-left:4px solid ${t.quoteBorder};background:${t.quoteBg};color:${t.muted};border-radius:0 6px 6px 0;">${innerHtml}</blockquote>`,
      );
      continue;
    }

    // GFM Table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      parseTableSeparator(lines[i + 1] ?? "")
    ) {
      const aligns = parseTableSeparator(lines[i + 1] ?? "") ?? [];
      const headerCells = splitTableRow(line);
      i += 2;
      const bodyRows = [];
      while (i < lines.length) {
        const rowLine = lines[i] ?? "";
        if (!rowLine.trim() || !rowLine.includes("|")) break;
        bodyRows.push(splitTableRow(rowLine));
        i += 1;
      }

      /** @type {string[]} */
      const headerPlains = [];
      const colCount = headerCells.length;
      const tdMinWidth = colCount >= 4 ? 84 : 56;
      const thHtml = headerCells
        .map((cell, colIdx) => {
          const inline = renderInline(cell, ctx);
          headerPlains.push(inline.plain);
          const align = aligns[colIdx] ?? "left";
          return `<th style="border:1px solid ${t.border};padding:7px 10px;background:${t.tableHeaderBg};color:${t.text};font-weight:700;text-align:${align};font-size:13.5px;white-space:nowrap;word-break:normal;">${inline.html}</th>`;
        })
        .join("");
      /** @type {string[][]} */
      const bodyPlainRows = [];
      const bodyHtml = bodyRows
        .map((row, rowIdx) => {
          const rowBg = rowIdx % 2 === 1 ? t.tableStripeBg : "#ffffff";
          /** @type {string[]} */
          const rowPlains = [];
          const tds = headerCells
            .map((_, colIdx) => {
              const inline = renderInline(row[colIdx] ?? "", ctx);
              rowPlains.push(inline.plain);
              const align = aligns[colIdx] ?? "left";
              return `<td style="border:1px solid ${t.border};padding:7px 10px;background:${rowBg};color:${t.text};text-align:${align};font-size:13.5px;min-width:${tdMinWidth}px;word-break:normal;overflow-wrap:break-word;">${inline.html}</td>`;
            })
            .join("");
          bodyPlainRows.push(rowPlains);
          return `<tr>${tds}</tr>`;
        })
        .join("");
      ctx.plainParts.push(headerPlains.join("\t"));
      for (const r of bodyPlainRows) ctx.plainParts.push(r.join("\t"));
      chunks.push(
        `<section style="overflow-x:auto;margin:18px 0;"><table style="width:100%;border-collapse:collapse;font-size:13.5px;line-height:1.55;"><thead><tr>${thHtml}</tr></thead>${bodyHtml ? `<tbody>${bodyHtml}</tbody>` : ""}</table></section>`,
      );
      continue;
    }

    // Lists
    const listMeta = parseListLine(line);
    if (listMeta) {
      const renderedList = renderListBlock(lines, i, listMeta.indent, listMeta.ordered, ctx);
      chunks.push(renderedList.html);
      i = renderedList.nextIdx;
      continue;
    }

    // Paragraph (or standalone image)
    const paraLines = [];
    while (i < lines.length) {
      const cur = lines[i] ?? "";
      if (!cur.trim()) break;
      if (paraLines.length > 0 && isBlockStarter(cur)) break;
      // Also break before table
      if (
        paraLines.length > 0 &&
        cur.includes("|") &&
        i + 1 < lines.length &&
        parseTableSeparator(lines[i + 1] ?? "")
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }

    const joinedPara = paraLines
      .map((l, idx) => {
        if (idx === paraLines.length - 1) return l.trimEnd();
        if (l.endsWith("  ") || l.endsWith("\\")) {
          return `${l.replace(/(?: {2}|\\)$/, "")}\n`;
        }
        return `${l.trimEnd()} `;
      })
      .join("")
      .trim();

    if (!joinedPara) continue;
    const inline = renderInline(joinedPara, ctx);
    if (
      !inline.plain.replace(/\u00a0/g, " ").trim() &&
      !inline.html.includes("<img")
    ) {
      continue;
    }
    ctx.plainParts.push(inline.plain);

    // Avoid wrapping standalone figure sections in `<p>`
    if (/^<section\b[^>]*data-blog-studio-figure="1"[\s\S]*<\/section>$/.test(inline.html)) {
      chunks.push(inline.html);
    } else {
      chunks.push(
        `<p style="margin:0 0 16px;font-size:15.5px;line-height:1.8;letter-spacing:0.02em;color:${t.text};text-align:left;">${inline.html}</p>`,
      );
    }
  }

  return chunks.join("");
}

/**
 * Render Markdown into WeChat Official Account compatible inline-styled HTML.
 * @param {string} markdown
 * @param {{
 *   theme?: WechatThemeId | string,
 *   footnoteLinks?: boolean,
 *   imageUrlMap?: Record<string, string> | Map<string, string>,
 *   visualMap?: Record<string, { src: string, width?: number, height?: number }> | Map<string, { src: string, width?: number, height?: number }>,
 *   citationLabels?: Map<string, string> | ((raw: string) => string),
 *   referencesHtml?: string[],
 *   referencesHeading?: string,
 *   title?: string,
 *   includeTitleHeading?: boolean,
 * }} [options]
 * @returns {{
 *   html: string,
 *   plainText: string,
 *   footnotes: Array<{ index: number, label: string, url: string }>,
 *   imageUrls: string[],
 *   theme: WechatThemeId,
 * }}
 */
export function renderWechatArticleHtml(markdown, options = {}) {
  const theme = resolveThemeTokens(options.theme);
  const body = stripLeadingFrontmatter(markdown);
  const lines = body.split("\n");

  /** @type {WechatRenderCtx} */
  const ctx = {
    theme,
    footnoteLinks: options.footnoteLinks !== false,
    imageUrlMap: options.imageUrlMap,
    visualMap: options.visualMap,
    citationLabels: options.citationLabels,
    footnotes: [],
    footnoteIndexByUrl: new Map(),
    imageUrls: [],
    plainParts: [],
  };

  let bodyHtml = "";
  if (options.includeTitleHeading && typeof options.title === "string" && options.title.trim()) {
    bodyHtml += renderHeadingHtml(1, escapeHtml(options.title.trim()), theme);
    ctx.plainParts.push(options.title.trim());
  }

  bodyHtml += renderBlocks(lines, ctx);

  if (Array.isArray(options.referencesHtml) && options.referencesHtml.length > 0) {
    const refHeading =
      typeof options.referencesHeading === "string" && options.referencesHeading.trim()
        ? options.referencesHeading.trim()
        : "参考文献";
    const items = options.referencesHtml
      .map(
        (entryHtml) =>
          `<p style="margin:6px 0;font-size:13px;line-height:1.65;color:${theme.muted};">${entryHtml}</p>`,
      )
      .join("");
    bodyHtml += `<section data-blog-studio-references="1" style="margin:28px 0 12px;padding-top:16px;border-top:1px solid ${theme.border};"><h3 style="margin:0 0 10px;font-size:14px;font-weight:700;color:${theme.text};">${escapeHtml(refHeading)}</h3>${items}</section>`;
  }

  if (ctx.footnotes.length > 0) {
    const footnoteItems = ctx.footnotes
      .map(
        (f) =>
          `<p style="margin:4px 0;font-size:12.5px;line-height:1.6;color:${theme.muted};word-break:break-all;"><span style="color:${theme.accent};font-weight:600;">[${f.index}]</span> ${escapeHtml(f.label)}: ${escapeHtml(f.url)}</p>`,
      )
      .join("");
    bodyHtml += `<section data-blog-studio-footnotes="1" style="margin:28px 0 8px;padding-top:14px;border-top:1px solid ${theme.border};"><h3 style="margin:0 0 8px;font-size:13.5px;font-weight:700;color:${theme.muted};">参考链接</h3>${footnoteItems}</section>`;
    for (const f of ctx.footnotes) {
      ctx.plainParts.push(`[${f.index}] ${f.label}: ${f.url}`);
    }
  }

  const rootStyle = [
    `font-family:-apple-system,BlinkMacSystemFont,'Helvetica Neue','PingFang SC','Hiragino Sans GB','Microsoft YaHei',Arial,sans-serif`,
    `font-size:15.5px`,
    `line-height:1.8`,
    `color:${theme.text}`,
    `word-break:break-word`,
    `padding:4px 2px`,
  ].join(";");

  const html = `<section data-blog-studio-theme="${theme.id}" style="${rootStyle}">${bodyHtml}</section>`;
  return {
    html,
    plainText: ctx.plainParts.join("\n\n").trim(),
    footnotes: ctx.footnotes,
    imageUrls: [...new Set(ctx.imageUrls)],
    theme: theme.id,
  };
}
