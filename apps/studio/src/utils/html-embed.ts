/**
 * Live preview for ```html-embed fences in the editor.
 *
 * The site renders these blocks through `server/utils/markdown.ts`; this mirrors
 * that filter in the DOM so the preview shows what the post will show. It runs
 * inside the Studio window, which holds the session and the preload bridge, so
 * it errs on the strict side: everything the server drops is dropped here too,
 * and frames are sandboxed so a player cannot navigate the window away.
 */

export const HTML_EMBED_LANGUAGE = "html-embed";

const droppedTags = new Set([
  "SCRIPT",
  "STYLE",
  "BASE",
  "META",
  "LINK",
  "TEMPLATE",
  "OBJECT",
  "EMBED",
  "FORM",
  "INPUT",
  "BUTTON",
  "SELECT",
  "TEXTAREA",
  "OPTION",
  "NOSCRIPT",
]);

const scriptScheme = /^(?:javascript|vbscript|file|blob):/i;
const rasterDataUri = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,/i;
const styleEscape = /expression\s*\(|javascript:/i;

const asBrowserReads = (value: string) =>
  [...value].filter((char) => char.charCodeAt(0) > 0x20).join("");

/**
 * Scripts and same-origin access are the player's own (its origin, not
 * Studio's); what the sandbox withholds is navigating the top window.
 */
const frameSandbox =
  "allow-scripts allow-same-origin allow-popups allow-presentation";

function cleanElement(el: Element) {
  for (const attr of [...el.attributes]) {
    const name = attr.name.toLowerCase();
    const value = attr.value;
    const compact = asBrowserReads(value);
    const drop =
      name.startsWith("on") ||
      name === "srcdoc" ||
      scriptScheme.test(compact) ||
      (/^data:/i.test(compact) && !rasterDataUri.test(compact)) ||
      (name === "style" && styleEscape.test(value)) ||
      (name === "encoding" && /html/i.test(value));
    if (drop) {
      el.removeAttribute(attr.name);
      continue;
    }
    if ((name === "src" || name === "href") && value.startsWith("//")) {
      el.setAttribute(attr.name, `https:${value}`);
    }
  }
  if (el.tagName === "IFRAME") {
    if (!el.hasAttribute("loading")) el.setAttribute("loading", "lazy");
    el.setAttribute("sandbox", frameSandbox);
    (el as HTMLElement).style.maxWidth = "100%";
    (el as HTMLElement).style.border = "0";
  }
  if (el.tagName === "A") {
    el.setAttribute("target", "_blank");
    el.setAttribute("rel", "noopener noreferrer");
  }
}

function walk(node: ParentNode) {
  for (const child of [...node.childNodes]) {
    if (child.nodeType === Node.TEXT_NODE) continue;
    if (child.nodeType !== Node.ELEMENT_NODE) {
      child.remove();
      continue;
    }
    const el = child as Element;
    if (droppedTags.has(el.tagName.toUpperCase())) {
      el.remove();
      continue;
    }
    cleanElement(el);
    walk(el);
  }
}

export function renderHtmlEmbedPreview(content: string): HTMLElement {
  const tpl = document.createElement("template");
  tpl.innerHTML = content;
  walk(tpl.content);
  const wrapper = document.createElement("div");
  wrapper.className = "html-embed";
  wrapper.style.maxWidth = "100%";
  wrapper.style.overflowX = "auto";
  wrapper.append(tpl.content);
  return wrapper;
}
