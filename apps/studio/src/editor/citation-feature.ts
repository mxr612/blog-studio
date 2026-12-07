import {
  editorViewCtx,
  remarkStringifyOptionsCtx,
  type Editor,
} from "@milkdown/kit/core";
import { InputRule } from "@milkdown/kit/prose/inputrules";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import {
  NodeSelection,
  Plugin,
  PluginKey,
  TextSelection,
} from "@milkdown/kit/prose/state";
import type { EditorView, NodeView } from "@milkdown/kit/prose/view";
import {
  $inputRule,
  $nodeSchema,
  $prose,
  $remark,
} from "@milkdown/kit/utils";
import {
  applyInlineCitationAutocomplete,
  matchInlineCitationAutocomplete,
  parseCitationCluster,
  resolveInlineCitationCommit,
} from "../utils/citations";

export interface CitationAutocompleteState {
  from: number;
  to: number;
  query: string;
  coords: { left: number; right: number; top: number; bottom: number };
  /**
   * Set when the `@` sits directly after an existing citation chip: picking an
   * entry then extends that chip into a multi-reference cluster
   * (`[@a; @b]`) instead of inserting a separate citation.
   */
  mergeInto?: { pos: number; raw: string };
  /**
   * Set when the `@` is typed inside an expanded inline citation editor.
   */
  inlineEdit?: { startOffset: number; endOffset: number };
}

export interface CitationChipPresentation {
  label: string;
  tooltip: string;
  resolved: boolean;
}

export interface CitationChipEditPayload {
  pos: number;
  originalRaw: string;
  liveRaw: string;
  rect: DOMRect;
}

export interface CitationFeatureActions {
  refresh: () => void;
  flushActiveEdit: () => void;
  cancelActiveEdit: () => void;
  applyInlineAutocomplete: (key: string) => boolean;
  isEditing: () => boolean;
}

export interface CitationEditorController {
  computePresentations: (raws: string[]) => CitationChipPresentation[];
  onEditStateChange: (payload: CitationChipEditPayload | null) => void;
  onAutocompleteChange: (state: CitationAutocompleteState | null) => void;
  onAutocompleteKey: (
    key: "ArrowDown" | "ArrowUp" | "Enter" | "Tab" | "Escape",
  ) => boolean;
  isAutocompleteOpen: () => boolean;
  setActionsCallback?: (actions: CitationFeatureActions) => void;
}

interface MdastNode {
  type: string;
  value?: string;
  children?: MdastNode[];
}

const SKIP_MDAST_TYPES = new Set([
  "code",
  "inlineCode",
  "math",
  "inlineMath",
  "link",
  "linkReference",
  "definition",
  "html",
  "image",
  "citation",
]);

// `\ufffc` is the leaf placeholder used for inline atoms (citation chips), so
// an `@` typed right after a chip also opens the picker.
const AT_TRIGGER_RE =
  /(?:^|[\s([{\u3000-\u303F\uFF00-\uFFEF\u4e00-\u9fff\ufffc])@([A-Za-z0-9_.:/\-\u4e00-\u9fff]*)$/;

function splitTextNodeForCitations(value: string): MdastNode[] | null {
  if (!value.includes("[") || !value.includes("@")) return null;

  const out: MdastNode[] = [];
  let lastEmit = 0;
  let i = 0;
  let changed = false;

  while (i < value.length) {
    const ch = value[i];
    if (ch === "\\" && i + 1 < value.length) {
      i += 2;
      continue;
    }
    if (ch === "!" && value[i + 1] === "[") {
      i += 2;
      continue;
    }
    if (ch === "[") {
      let close = i + 1;
      let validEnd = -1;
      while (close < value.length) {
        const c = value[close];
        if (c === "\\") {
          close += 2;
          continue;
        }
        if (c === "[") break;
        if (c === "]") {
          validEnd = close;
          break;
        }
        close += 1;
      }
      if (validEnd > i + 1) {
        const nextChar = value[validEnd + 1];
        // Link definitions never reach text nodes, so `[@key]: ...` here is
        // a citation followed by a colon.
        if (nextChar !== "(" && nextChar !== "[") {
          const inner = value.slice(i + 1, validEnd);
          if (parseCitationCluster(inner)) {
            if (i > lastEmit) {
              out.push({ type: "text", value: value.slice(lastEmit, i) });
            }
            out.push({ type: "citation", value: inner });
            changed = true;
            lastEmit = validEnd + 1;
            i = validEnd + 1;
            continue;
          }
        }
      }
    }
    i += 1;
  }

  if (!changed) return null;
  if (lastEmit < value.length) {
    out.push({ type: "text", value: value.slice(lastEmit) });
  }
  return out;
}

function visitMdastChildren(node: MdastNode) {
  if (!Array.isArray(node.children) || SKIP_MDAST_TYPES.has(node.type)) {
    return;
  }
  const nextChildren: MdastNode[] = [];
  let replaced = false;
  for (const child of node.children) {
    if (child.type === "text" && typeof child.value === "string") {
      const split = splitTextNodeForCitations(child.value);
      if (split) {
        nextChildren.push(...split);
        replaced = true;
        continue;
      }
    }
    visitMdastChildren(child);
    nextChildren.push(child);
  }
  if (replaced) {
    node.children = nextChildren;
  }
}

const remarkCitationsPlugin = $remark("remarkCitations", () => () => {
  return (ast: MdastNode) => {
    visitMdastChildren(ast);
  };
});

function inlineCitationStringifyConfig(ctx: Parameters<Parameters<Editor["config"]>[0]>[0]) {
  ctx.update(remarkStringifyOptionsCtx, (prev) => ({
    ...prev,
    handlers: {
      ...(prev.handlers ?? {}),
      citation: (node: { value?: string }) => `[${String(node.value ?? "")}]`,
    },
  }));
}

export const citationNodeId = "citation";

export const citationSchema = $nodeSchema(citationNodeId, () => ({
  group: "inline",
  inline: true,
  atom: true,
  draggable: true,
  selectable: true,
  attrs: {
    raw: {
      default: "",
    },
  },
  parseDOM: [
    {
      tag: `span[data-type="${citationNodeId}"]`,
      getAttrs: (dom) => ({
        raw: (dom as HTMLElement).dataset.raw ?? "",
      }),
    },
  ],
  toDOM: (node) => [
    "span",
    {
      class: "studio-citation-chip",
      "data-type": citationNodeId,
      "data-raw": String(node.attrs.raw ?? ""),
    },
    `[${String(node.attrs.raw ?? "")}]`,
  ],
  parseMarkdown: {
    match: (node) => node.type === citationNodeId,
    runner: (state, node, type) => {
      state.addNode(type, { raw: String(node.value ?? "") });
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === citationNodeId,
    runner: (state, node) => {
      const raw = String(node.attrs.raw ?? "").trim();
      if (raw) {
        state.addNode(citationNodeId, undefined, raw);
      }
    },
  },
}));

const citationInputRule = $inputRule((ctx) => {
  return new InputRule(/\[([^\[\]\n]+)\]$/, (state, match, start, end) => {
    const raw = match[1]?.trim();
    if (!raw || !parseCitationCluster(raw)) return null;

    const $start = state.doc.resolve(start);
    if ($start.parent.type.spec.code) return null;
    if (
      $start
        .marks()
        .some((m) => m.type.name.includes("code") || m.type.name === "link")
    ) {
      return null;
    }
    if ($start.parentOffset >= start - $start.start()) {
      const prevChar =
        start > $start.start()
          ? state.doc.textBetween(start - 1, start)
          : "";
      if (prevChar === "!") return null;
    }

    const type = citationSchema.type(ctx);
    return state.tr.replaceWith(start, end, type.create({ raw }));
  });
});

const citationPluginKey = new PluginKey("studioCitationPlugin");

function getCaretStateInElement(el: HTMLElement): {
  inside: boolean;
  collapsed: boolean;
  offset: number;
} {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) {
    return {
      inside: false,
      collapsed: true,
      offset: (el.textContent ?? "").length,
    };
  }
  const range = sel.getRangeAt(0);
  if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) {
    return {
      inside: false,
      collapsed: true,
      offset: (el.textContent ?? "").length,
    };
  }
  const preRange = document.createRange();
  preRange.selectNodeContents(el);
  preRange.setEnd(range.endContainer, range.endOffset);
  return {
    inside: true,
    collapsed: range.collapsed,
    offset: preRange.toString().length,
  };
}

function setCaretOffsetInElement(el: HTMLElement, targetOffset: number) {
  el.focus();
  const sel = window.getSelection();
  if (!sel) return;
  const totalLen = (el.textContent ?? "").length;
  const clamped = Math.max(0, Math.min(targetOffset, totalLen));
  const range = document.createRange();

  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let remaining = clamped;
  let placed = false;
  let current = walker.nextNode();
  while (current) {
    const len = current.textContent?.length ?? 0;
    if (remaining <= len) {
      range.setStart(current, remaining);
      range.collapse(true);
      placed = true;
      break;
    }
    remaining -= len;
    current = walker.nextNode();
  }
  if (!placed) {
    range.selectNodeContents(el);
    range.collapse(false);
  }
  sel.removeAllRanges();
  sel.addRange(range);
}

function getCaretCoordsInElement(el: HTMLElement): {
  left: number;
  right: number;
  top: number;
  bottom: number;
} {
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0) {
    const range = sel.getRangeAt(0).cloneRange();
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0 || rect.top > 0 || rect.left > 0) {
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
      };
    }
  }
  const fallback = el.getBoundingClientRect();
  return {
    left: fallback.left,
    right: fallback.right,
    top: fallback.top,
    bottom: fallback.bottom,
  };
}

export function createCitationFeature(controller: CitationEditorController) {
  const citationProsePlugin = $prose((_ctx) => {
    interface MountedChip {
      node: ProseNode;
      dom: HTMLElement;
      getPos: () => number | undefined;
      isEditing: boolean;
      originalRaw: string;
      liveRaw: string;
      inputEl: HTMLSpanElement | null;
      enterEdit: (caret?: "start" | "end") => void;
      commit: (options?: {
        focusEditor?: boolean;
        placeCursor?: "before" | "after";
      }) => void;
      cancel: (options?: { focusEditor?: boolean }) => void;
    }

    const mounted = new Set<MountedChip>();
    let activeView: EditorView | null = null;
    let activeEditor: MountedChip | null = null;
    let refreshQueued = false;

    const findMountedAtPos = (pos: number): MountedChip | null => {
      for (const chip of mounted) {
        if (chip.getPos() === pos) return chip;
      }
      return null;
    };

    const refreshChips = (view: EditorView | null) => {
      if (!view) return;
      const ordered: Array<{ pos: number; raw: string }> = [];
      view.state.doc.descendants((node, pos) => {
        if (node.type.name === citationNodeId) {
          ordered.push({ pos, raw: String(node.attrs.raw ?? "") });
        }
      });

      const presentations = controller.computePresentations(
        ordered.map((item) => item.raw),
      );
      const byPos = new Map<number, CitationChipPresentation>();
      ordered.forEach((item, idx) => {
        const pres = presentations[idx];
        if (pres) byPos.set(item.pos, pres);
      });

      for (const chip of mounted) {
        if (chip.isEditing) continue;
        const pos = chip.getPos();
        const pres =
          typeof pos === "number" ? byPos.get(pos) : undefined;
        const fallback = `[${String(chip.node.attrs.raw ?? "")}]`;
        chip.dom.textContent = pres?.label ?? fallback;
        chip.dom.title = pres?.tooltip ?? fallback;
        chip.dom.classList.toggle("is-missing", pres ? !pres.resolved : true);
      }
    };

    const scheduleRefresh = (view: EditorView) => {
      if (refreshQueued) return;
      refreshQueued = true;
      queueMicrotask(() => {
        refreshQueued = false;
        if (activeView === view) {
          refreshChips(view);
        }
      });
    };

    const emitInlineAutocomplete = (chip: MountedChip) => {
      if (!chip.isEditing || !chip.inputEl) {
        controller.onAutocompleteChange(null);
        return;
      }
      const pos = chip.getPos();
      if (typeof pos !== "number") {
        controller.onAutocompleteChange(null);
        return;
      }
      const caret = getCaretStateInElement(chip.inputEl);
      if (!caret.inside || !caret.collapsed) {
        controller.onAutocompleteChange(null);
        return;
      }
      const match = matchInlineCitationAutocomplete(chip.liveRaw, caret.offset);
      if (!match) {
        controller.onAutocompleteChange(null);
        return;
      }
      controller.onAutocompleteChange({
        from: pos,
        to: pos + 1,
        query: match.query,
        coords: getCaretCoordsInElement(chip.inputEl),
        inlineEdit: {
          startOffset: match.startOffset,
          endOffset: match.endOffset,
        },
      });
    };

    const emitAutocomplete = (view: EditorView) => {
      if (activeEditor) return;
      if (!view.editable || view.composing) {
        controller.onAutocompleteChange(null);
        return;
      }
      const { selection } = view.state;
      if (!selection.empty || !(selection instanceof TextSelection)) {
        controller.onAutocompleteChange(null);
        return;
      }
      const { $from } = selection;
      if (
        $from.parent.type.spec.code ||
        $from
          .marks()
          .some((m) => m.type.name.includes("code") || m.type.name === "link")
      ) {
        controller.onAutocompleteChange(null);
        return;
      }
      const textBefore = $from.parent.textBetween(
        0,
        $from.parentOffset,
        "\n",
        "\ufffc",
      );
      const match = AT_TRIGGER_RE.exec(textBefore);
      if (!match) {
        controller.onAutocompleteChange(null);
        return;
      }
      const query = match[1] ?? "";
      const from = $from.pos - (query.length + 1);
      const to = $from.pos;
      if (
        from < $from.start() ||
        view.state.doc.textBetween(from, to) !== `@${query}`
      ) {
        controller.onAutocompleteChange(null);
        return;
      }
      const before = view.state.doc.resolve(from).nodeBefore;
      const mergeInto =
        before?.type.name === citationNodeId
          ? { pos: from - before.nodeSize, raw: String(before.attrs.raw ?? "") }
          : undefined;
      try {
        const coords = view.coordsAtPos(to);
        controller.onAutocompleteChange({
          from,
          to,
          query,
          coords,
          ...(mergeInto ? { mergeInto } : {}),
        });
      } catch {
        controller.onAutocompleteChange(null);
      }
    };

    const actions: CitationFeatureActions = {
      refresh: () => {
        refreshChips(activeView);
      },
      flushActiveEdit: () => {
        activeEditor?.commit({ focusEditor: false });
      },
      cancelActiveEdit: () => {
        activeEditor?.cancel({ focusEditor: true });
      },
      applyInlineAutocomplete: (key: string) => {
        const chip = activeEditor;
        if (!chip || !chip.isEditing || !chip.inputEl) return false;
        const pos = chip.getPos();
        if (typeof pos !== "number") return false;
        const caret = getCaretStateInElement(chip.inputEl);
        const match = matchInlineCitationAutocomplete(chip.liveRaw, caret.offset);
        if (!match) return false;
        const { nextText, nextCaret } = applyInlineCitationAutocomplete(
          chip.liveRaw,
          match.startOffset,
          match.endOffset,
          key,
        );
        chip.liveRaw = nextText;
        chip.inputEl.textContent = nextText;
        setCaretOffsetInElement(chip.inputEl, nextCaret);
        controller.onAutocompleteChange(null);
        controller.onEditStateChange({
          pos,
          originalRaw: chip.originalRaw,
          liveRaw: chip.liveRaw,
          rect: chip.dom.getBoundingClientRect(),
        });
        return true;
      },
      isEditing: () => Boolean(activeEditor?.isEditing),
    };
    controller.setActionsCallback?.(actions);

    return new Plugin({
      key: citationPluginKey,
      props: {
        nodeViews: {
          [citationNodeId]: (node, view, getPos): NodeView => {
            const dom = document.createElement("span");
            dom.className = "studio-citation-chip";
            dom.dataset.type = citationNodeId;
            dom.dataset.raw = String(node.attrs.raw ?? "");
            dom.contentEditable = "false";
            dom.textContent = `[${String(node.attrs.raw ?? "")}]`;

            const renderCollapsed = () => {
              dom.classList.remove("is-editing");
              dom.textContent = `[${String(entry.node.attrs.raw ?? "")}]`;
              refreshChips(view);
            };

            const entry: MountedChip = {
              node,
              dom,
              getPos,
              isEditing: false,
              originalRaw: String(node.attrs.raw ?? ""),
              liveRaw: String(node.attrs.raw ?? ""),
              inputEl: null,
              enterEdit: (caret = "end") => {
                if (!view.editable || entry.isEditing) return;
                if (activeEditor && activeEditor !== entry) {
                  activeEditor.commit({ focusEditor: false });
                }
                const pos = entry.getPos();
                if (typeof pos !== "number") return;

                entry.isEditing = true;
                entry.originalRaw = String(entry.node.attrs.raw ?? "");
                entry.liveRaw = entry.originalRaw;
                activeEditor = entry;
                controller.onAutocompleteChange(null);

                dom.classList.remove("is-missing", "ProseMirror-selectednode");
                dom.classList.add("is-editing");
                dom.title = "";
                dom.textContent = "";

                const openBracket = document.createElement("span");
                openBracket.className = "studio-citation-bracket";
                openBracket.contentEditable = "false";
                openBracket.textContent = "[";

                const inputEl = document.createElement("span");
                inputEl.className = "studio-citation-input";
                inputEl.contentEditable = "plaintext-only";
                inputEl.spellcheck = false;
                inputEl.textContent = entry.originalRaw;
                entry.inputEl = inputEl;

                const closeBracket = document.createElement("span");
                closeBracket.className = "studio-citation-bracket";
                closeBracket.contentEditable = "false";
                closeBracket.textContent = "]";

                openBracket.addEventListener("mousedown", (ev) => {
                  ev.preventDefault();
                  setCaretOffsetInElement(inputEl, 0);
                  emitInlineAutocomplete(entry);
                });
                closeBracket.addEventListener("mousedown", (ev) => {
                  ev.preventDefault();
                  setCaretOffsetInElement(
                    inputEl,
                    (inputEl.textContent ?? "").length,
                  );
                  emitInlineAutocomplete(entry);
                });

                inputEl.addEventListener("input", () => {
                  if (!entry.isEditing) return;
                  const rawText = inputEl.textContent ?? "";
                  const caretState = getCaretStateInElement(inputEl);
                  const cleaned = rawText.replace(/\r?\n/g, " ");
                  if (cleaned !== rawText || inputEl.children.length > 0) {
                    const cleanBefore = rawText
                      .slice(0, caretState.offset)
                      .replace(/\r?\n/g, " ");
                    inputEl.textContent = cleaned;
                    setCaretOffsetInElement(inputEl, cleanBefore.length);
                  }
                  entry.liveRaw = cleaned;
                  const curPos = entry.getPos();
                  if (typeof curPos === "number") {
                    controller.onEditStateChange({
                      pos: curPos,
                      originalRaw: entry.originalRaw,
                      liveRaw: entry.liveRaw,
                      rect: dom.getBoundingClientRect(),
                    });
                  }
                  emitInlineAutocomplete(entry);
                });

                inputEl.addEventListener("keydown", (ev) => {
                  if (!entry.isEditing) return;
                  if (ev.isComposing) return;
                  if (
                    controller.isAutocompleteOpen() &&
                    (ev.key === "ArrowDown" ||
                      ev.key === "ArrowUp" ||
                      ev.key === "Enter" ||
                      ev.key === "Tab" ||
                      ev.key === "Escape")
                  ) {
                    const handled = controller.onAutocompleteKey(ev.key);
                    if (handled) {
                      ev.preventDefault();
                      ev.stopPropagation();
                      return;
                    }
                  }

                  const hasModifier =
                    ev.shiftKey || ev.altKey || ev.metaKey || ev.ctrlKey;
                  if (hasModifier) return;

                  if (ev.key === "Enter") {
                    ev.preventDefault();
                    ev.stopPropagation();
                    entry.commit({ focusEditor: true, placeCursor: "after" });
                    return;
                  }
                  if (ev.key === "Escape") {
                    ev.preventDefault();
                    ev.stopPropagation();
                    entry.cancel({ focusEditor: true });
                    return;
                  }
                  if (ev.key === "ArrowLeft") {
                    const caretState = getCaretStateInElement(inputEl);
                    if (caretState.collapsed && caretState.offset === 0) {
                      ev.preventDefault();
                      ev.stopPropagation();
                      entry.commit({
                        focusEditor: true,
                        placeCursor: "before",
                      });
                    }
                    return;
                  }
                  if (ev.key === "ArrowRight") {
                    const caretState = getCaretStateInElement(inputEl);
                    const len = (inputEl.textContent ?? "").length;
                    if (caretState.collapsed && caretState.offset >= len) {
                      ev.preventDefault();
                      ev.stopPropagation();
                      entry.commit({ focusEditor: true, placeCursor: "after" });
                    }
                  }
                });

                inputEl.addEventListener("mouseup", () => {
                  if (entry.isEditing) emitInlineAutocomplete(entry);
                });

                inputEl.addEventListener("blur", (ev) => {
                  if (!entry.isEditing) return;
                  const related = ev.relatedTarget;
                  if (
                    related instanceof Element &&
                    (related.closest(".citation-autocomplete") ||
                      related.closest(".citation-chip-popover"))
                  ) {
                    return;
                  }
                  entry.commit({ focusEditor: false });
                });

                dom.append(openBracket, inputEl, closeBracket);
                setCaretOffsetInElement(
                  inputEl,
                  caret === "start" ? 0 : entry.originalRaw.length,
                );
                controller.onEditStateChange({
                  pos,
                  originalRaw: entry.originalRaw,
                  liveRaw: entry.liveRaw,
                  rect: dom.getBoundingClientRect(),
                });
              },
              commit: (options = {}) => {
                if (!entry.isEditing) return;
                const { focusEditor = false, placeCursor = "after" } = options;
                const pos = entry.getPos();
                const rawText = entry.liveRaw;

                entry.isEditing = false;
                entry.inputEl = null;
                if (activeEditor === entry) activeEditor = null;
                controller.onAutocompleteChange(null);
                controller.onEditStateChange(null);

                const result = resolveInlineCitationCommit(rawText);
                const liveNode =
                  typeof pos === "number" ? view.state.doc.nodeAt(pos) : null;

                if (
                  typeof pos === "number" &&
                  liveNode &&
                  liveNode.type.name === citationNodeId
                ) {
                  let tr = view.state.tr;
                  let cursorPos =
                    placeCursor === "before"
                      ? pos
                      : pos + liveNode.nodeSize;

                  if (result.action === "delete") {
                    tr = tr.delete(pos, pos + liveNode.nodeSize);
                    cursorPos = pos;
                  } else if (result.action === "update") {
                    if (result.raw !== String(liveNode.attrs.raw ?? "")) {
                      tr = tr.setNodeAttribute(pos, "raw", result.raw);
                    }
                  } else {
                    tr = tr.replaceWith(
                      pos,
                      pos + liveNode.nodeSize,
                      view.state.schema.text(result.text),
                    );
                    cursorPos =
                      placeCursor === "before"
                        ? pos
                        : pos + result.text.length;
                  }

                  if (focusEditor) {
                    const safeCursor = Math.max(
                      0,
                      Math.min(cursorPos, tr.doc.content.size),
                    );
                    tr = tr.setSelection(
                      TextSelection.create(tr.doc, safeCursor),
                    );
                  }
                  if (tr.docChanged || focusEditor) {
                    view.dispatch(tr);
                  }
                  if (focusEditor) {
                    view.focus();
                  }
                }

                if (result.action === "update") {
                  renderCollapsed();
                }
              },
              cancel: (options = {}) => {
                if (!entry.isEditing) return;
                const { focusEditor = false } = options;
                const pos = entry.getPos();
                entry.isEditing = false;
                entry.inputEl = null;
                entry.liveRaw = entry.originalRaw;
                if (activeEditor === entry) activeEditor = null;
                controller.onAutocompleteChange(null);
                controller.onEditStateChange(null);
                renderCollapsed();

                if (focusEditor && typeof pos === "number") {
                  const liveNode = view.state.doc.nodeAt(pos);
                  const targetPos = Math.min(
                    pos + (liveNode?.nodeSize ?? 1),
                    view.state.doc.content.size,
                  );
                  view.dispatch(
                    view.state.tr.setSelection(
                      TextSelection.create(view.state.doc, targetPos),
                    ),
                  );
                  view.focus();
                }
              },
            };

            mounted.add(entry);
            scheduleRefresh(view);

            return {
              dom,
              update: (nextNode) => {
                if (nextNode.type.name !== citationNodeId) return false;
                const prevRaw = String(entry.node.attrs.raw ?? "");
                const nextRaw = String(nextNode.attrs.raw ?? "");
                entry.node = nextNode;
                dom.dataset.raw = nextRaw;
                mounted.add(entry);
                if (entry.isEditing && nextRaw !== entry.originalRaw) {
                  entry.isEditing = false;
                  entry.inputEl = null;
                  dom.classList.remove("is-editing");
                  if (activeEditor === entry) {
                    activeEditor = null;
                    controller.onAutocompleteChange(null);
                    controller.onEditStateChange(null);
                  }
                }
                if (!entry.isEditing) {
                  if (nextRaw !== prevRaw) {
                    dom.textContent = `[${nextRaw}]`;
                  }
                  scheduleRefresh(view);
                }
                return true;
              },
              stopEvent: () => entry.isEditing,
              ignoreMutation: () => true,
              selectNode: () => {
                if (!entry.isEditing) {
                  dom.classList.add("ProseMirror-selectednode");
                }
              },
              deselectNode: () => {
                dom.classList.remove("ProseMirror-selectednode");
              },
              destroy: () => {
                if (entry.isEditing) {
                  entry.isEditing = false;
                  entry.inputEl = null;
                  if (activeEditor === entry) {
                    activeEditor = null;
                    controller.onAutocompleteChange(null);
                    controller.onEditStateChange(null);
                  }
                }
                mounted.delete(entry);
              },
            };
          },
        },
        handleClickOn: (view, _pos, node, nodePos, event) => {
          if (node.type.name !== citationNodeId || !view.editable) return false;
          const chip = findMountedAtPos(nodePos);
          if (chip) {
            event.preventDefault();
            chip.enterEdit("end");
            return true;
          }
          return false;
        },
        handleKeyDown: (view, event) => {
          if (event.isComposing) return false;
          if (controller.isAutocompleteOpen()) {
            if (
              event.key === "ArrowDown" ||
              event.key === "ArrowUp" ||
              event.key === "Enter" ||
              event.key === "Tab" ||
              event.key === "Escape"
            ) {
              const handled = controller.onAutocompleteKey(event.key);
              if (handled) {
                event.preventDefault();
                return true;
              }
            }
          }

          if (
            activeEditor ||
            event.shiftKey ||
            event.altKey ||
            event.metaKey ||
            event.ctrlKey
          ) {
            return false;
          }

          const { selection, doc } = view.state;
          if (event.key === "ArrowRight") {
            if (
              selection.empty &&
              selection.$from.nodeAfter?.type.name === citationNodeId
            ) {
              const afterPos =
                selection.from + selection.$from.nodeAfter.nodeSize;
              view.dispatch(
                view.state.tr.setSelection(TextSelection.create(doc, afterPos)),
              );
              return true;
            }
            if (
              selection instanceof NodeSelection &&
              selection.node.type.name === citationNodeId
            ) {
              view.dispatch(
                view.state.tr.setSelection(
                  TextSelection.create(doc, selection.to),
                ),
              );
              return true;
            }
          }

          if (event.key === "ArrowLeft") {
            if (
              selection.empty &&
              selection.$from.nodeBefore?.type.name === citationNodeId
            ) {
              const beforePos =
                selection.from - selection.$from.nodeBefore.nodeSize;
              view.dispatch(
                view.state.tr.setSelection(
                  TextSelection.create(doc, beforePos),
                ),
              );
              return true;
            }
            if (
              selection instanceof NodeSelection &&
              selection.node.type.name === citationNodeId
            ) {
              view.dispatch(
                view.state.tr.setSelection(
                  TextSelection.create(doc, selection.from),
                ),
              );
              return true;
            }
          }

          if (
            event.key === "Enter" &&
            view.editable &&
            selection instanceof NodeSelection &&
            selection.node.type.name === citationNodeId
          ) {
            const chip = findMountedAtPos(selection.from);
            if (chip) {
              event.preventDefault();
              chip.enterEdit("end");
              return true;
            }
          }

          return false;
        },
      },
      view: (editorView) => {
        activeView = editorView;
        refreshChips(editorView);
        return {
          update: (view, prevState) => {
            activeView = view;
            if (activeEditor) {
              const activePos = activeEditor.getPos();
              if (
                typeof activePos !== "number" ||
                !mounted.has(activeEditor) ||
                view.state.doc.nodeAt(activePos)?.type.name !== citationNodeId
              ) {
                activeEditor.isEditing = false;
                activeEditor.inputEl = null;
                activeEditor = null;
                controller.onAutocompleteChange(null);
                controller.onEditStateChange(null);
              }
            }
            if (!prevState.doc.eq(view.state.doc)) {
              refreshChips(view);
            }
            emitAutocomplete(view);
          },
          destroy: () => {
            if (activeEditor) {
              activeEditor.isEditing = false;
              activeEditor.inputEl = null;
              activeEditor.dom.classList.remove("is-editing");
              activeEditor = null;
            }
            activeView = null;
            controller.onAutocompleteChange(null);
            controller.onEditStateChange(null);
          },
        };
      },
    });
  });

  return (editor: Editor) => {
    editor
      .config(inlineCitationStringifyConfig)
      .use(remarkCitationsPlugin)
      .use(citationSchema)
      .use(citationInputRule)
      .use(citationProsePlugin);
  };
}

export function replaceRangeWithCitation(
  editor: Editor,
  from: number,
  to: number,
  raw: string,
) {
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const type = view.state.schema.nodes[citationNodeId];
    if (!type) return;
    const node = type.create({ raw });
    let tr = view.state.tr.replaceWith(from, to, node);
    const afterPos = Math.min(from + 1, tr.doc.content.size);
    tr = tr.setSelection(TextSelection.create(tr.doc, afterPos));
    view.dispatch(tr);
    view.focus();
  });
}

/**
 * Remove the typed `@query` (from..to) and append `key` to the citation chip
 * at `nodePos`, turning it into (or extending) a multi-reference cluster.
 */
export function mergeRangeIntoCitation(
  editor: Editor,
  nodePos: number,
  from: number,
  to: number,
  key: string,
) {
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const node = view.state.doc.nodeAt(nodePos);
    if (!node || node.type.name !== citationNodeId) return;
    const existingRaw = String(node.attrs.raw ?? "").trim();
    const parsed = parseCitationCluster(existingRaw) ?? [];
    let tr = view.state.tr.delete(from, to);
    if (!parsed.some((item) => item.key === key)) {
      tr = tr.setNodeAttribute(
        nodePos,
        "raw",
        existingRaw ? `${existingRaw}; @${key}` : `@${key}`,
      );
    }
    const afterPos = Math.min(nodePos + node.nodeSize, tr.doc.content.size);
    tr = tr.setSelection(TextSelection.create(tr.doc, afterPos));
    view.dispatch(tr);
    view.focus();
  });
}

export function insertCitationAtSelection(editor: Editor, key: string) {
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const type = view.state.schema.nodes[citationNodeId];
    if (!type) return;
    const { selection } = view.state;
    if (
      selection instanceof NodeSelection &&
      selection.node.type.name === citationNodeId
    ) {
      const existingRaw = String(selection.node.attrs.raw ?? "").trim();
      const parsed = parseCitationCluster(existingRaw) ?? [];
      if (!parsed.some((item) => item.key === key)) {
        const nextRaw = existingRaw ? `${existingRaw}; @${key}` : `@${key}`;
        const tr = view.state.tr.setNodeMarkup(selection.from, undefined, {
          raw: nextRaw,
        });
        view.dispatch(tr);
        view.focus();
        return;
      }
    }
    const raw = `@${key}`;
    const node = type.create({ raw });
    const insertPos = selection.from;
    let tr = view.state.tr.replaceSelectionWith(node);
    const afterPos = Math.min(insertPos + 1, tr.doc.content.size);
    tr = tr.setSelection(TextSelection.create(tr.doc, afterPos));
    view.dispatch(tr);
    view.focus();
  });
}
