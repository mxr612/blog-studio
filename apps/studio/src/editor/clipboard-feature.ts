import type { Editor } from "@milkdown/kit/core";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import type { CitationStyle } from "../types/studio";
import {
  embedCopyMarker,
  extractCopyMarker,
  serializeSliceForExternalClipboard,
  STUDIO_CLIPBOARD_MIME,
} from "../utils/clipboard-serializer";
import {
  getCachedVisual,
  inlineLocalImageToDataUrl,
  rasterizeBlockLatexToPng,
  rasterizeMermaidToPng,
  type RasterizedVisual,
} from "../utils/clipboard-visuals";

const MAX_INTERNAL_COPIES = 16;
const internalCopyStore = new Map<string, string>();
let copyIdCounter = 0;
let copyGeneration = 0;

export function recordInternalCopy(internalHtml: string): string {
  const id = `${Date.now().toString(36)}-${(++copyIdCounter).toString(36)}`;
  if (internalCopyStore.size >= MAX_INTERNAL_COPIES) {
    const oldest = internalCopyStore.keys().next().value;
    if (oldest !== undefined) internalCopyStore.delete(oldest);
  }
  internalCopyStore.set(id, internalHtml);
  return id;
}

export function lookupInternalCopy(copyId: string): string | null {
  const value = internalCopyStore.get(copyId);
  if (value === undefined) return null;
  internalCopyStore.delete(copyId);
  internalCopyStore.set(copyId, value);
  return value;
}

export function clearInternalCopyStore() {
  internalCopyStore.clear();
  copyIdCounter = 0;
  copyGeneration = 0;
}

export interface ClipboardRichWritePayload {
  html: string;
  text: string;
  expectedPlainText?: string;
  pngBase64?: string | null;
}

export interface ClipboardFeatureController {
  getBibliography: () => string;
  getCitationStyle: () => CitationStyle;
  getBaseUrl: () => string;
  getReferencesHeading?: () => string | undefined;
  resolveLocalImageUrl: (url: string) => string;
  writeRichClipboard?: (
    payload: ClipboardRichWritePayload,
  ) => Promise<{ ok: boolean; skipped?: boolean }>;
}

const STUDIO_CLIPBOARD_KEY = new PluginKey("STUDIO_CLIPBOARD_FEATURE");

function isIgnoredClipboardTarget(target: EventTarget | null): boolean {
  if (typeof Element === "undefined" || !(target instanceof Element)) {
    return false;
  }
  return Boolean(
    target.closest(
      ".cm-editor, .studio-citation-chip.is-editing, input, textarea",
    ),
  );
}

function isShiftPaste(view: EditorView): boolean {
  const input = (
    view as unknown as {
      input?: { shiftKey?: boolean; lastKeyCode?: number };
    }
  ).input;
  return Boolean(input?.shiftKey && input?.lastKeyCode !== 45);
}

export function createClipboardFeature(controller: ClipboardFeatureController) {
  const performCopy = (view: EditorView, event: ClipboardEvent): boolean => {
    const { selection } = view.state;
    if (selection.empty) return false;
    if (isIgnoredClipboardTarget(event.target)) return false;
    const data = event.clipboardData;
    if (!data) return false;

    const slice = selection.content();
    const { dom: internalDom } = view.serializeForClipboard(slice);
    const internalHtml = internalDom.innerHTML;

    const snapshotOptions = {
      bibliography: controller.getBibliography(),
      citationStyle: controller.getCitationStyle(),
      baseUrl: controller.getBaseUrl(),
      referencesHeading: controller.getReferencesHeading?.(),
      resolveLocalImageUrl: controller.resolveLocalImageUrl,
    };

    const external = serializeSliceForExternalClipboard(slice, snapshotOptions);
    const copyId = recordInternalCopy(internalHtml);
    const markedHtml = embedCopyMarker(external.html, copyId);

    event.preventDefault();
    data.clearData();
    data.setData("text/html", markedHtml);
    data.setData("text/plain", external.plainText);
    try {
      data.setData(STUDIO_CLIPBOARD_MIME, internalHtml);
    } catch {
      // Some environments restrict custom MIME types on DataTransfer
    }

    const currentGen = ++copyGeneration;
    const needsVisuals = external.pendingVisuals.length > 0;
    const needsLocalImages = external.pendingLocalImages.length > 0;
    const needsSinglePng =
      external.singleVisual !== null && Boolean(controller.writeRichClipboard);

    if (
      (needsVisuals || needsLocalImages || needsSinglePng) &&
      controller.writeRichClipboard
    ) {
      void (async () => {
        try {
          const visualMap = new Map<string, RasterizedVisual>();
          await Promise.all(
            external.pendingVisuals.map(async (item) => {
              const rendered =
                item.kind === "latex"
                  ? await rasterizeBlockLatexToPng(item.source)
                  : await rasterizeMermaidToPng(item.source);
              if (rendered) {
                visualMap.set(item.key, rendered);
              }
            }),
          );

          let singleRendered: RasterizedVisual | null = null;
          if (external.singleVisual) {
            singleRendered =
              visualMap.get(external.singleVisual.key) ??
              getCachedVisual(
                external.singleVisual.kind,
                external.singleVisual.source,
              );
            if (!singleRendered) {
              singleRendered =
                external.singleVisual.kind === "latex"
                  ? await rasterizeBlockLatexToPng(external.singleVisual.source)
                  : await rasterizeMermaidToPng(external.singleVisual.source);
              if (singleRendered) {
                visualMap.set(external.singleVisual.key, singleRendered);
              }
            }
          }

          const localImageMap = new Map<string, string>();
          await Promise.all(
            external.pendingLocalImages.map(async (item) => {
              const dataUrl = await inlineLocalImageToDataUrl(item.assetUrl);
              if (dataUrl) {
                localImageMap.set(item.assetUrl, dataUrl);
              }
            }),
          );

          if (currentGen !== copyGeneration) return;
          if (
            visualMap.size === 0 &&
            localImageMap.size === 0 &&
            !singleRendered?.pngBase64
          ) {
            return;
          }

          const upgraded = serializeSliceForExternalClipboard(slice, {
            ...snapshotOptions,
            visualImages: visualMap,
            localImages: localImageMap,
          });
          if (currentGen !== copyGeneration) return;

          await controller.writeRichClipboard?.({
            html: embedCopyMarker(upgraded.html, copyId),
            text: upgraded.plainText,
            expectedPlainText: external.plainText,
            pngBase64: singleRendered?.pngBase64 ?? null,
          });
        } catch {
          // Best-effort upgrade; synchronous clipboard contents remain intact
        }
      })();
    }

    return true;
  };

  const clipboardProsePlugin = $prose(() => {
    return new Plugin({
      key: STUDIO_CLIPBOARD_KEY,
      props: {
        handleDOMEvents: {
          copy: (view, event) => {
            return performCopy(view, event);
          },
          cut: (view, event) => {
            if (!view.editable) return false;
            if (!performCopy(view, event)) return false;
            view.dispatch(
              view.state.tr
                .deleteSelection()
                .scrollIntoView()
                .setMeta("uiEvent", "cut"),
            );
            return true;
          },
          paste: (view, event) => {
            if (!view.editable) return false;
            if (isIgnoredClipboardTarget(event.target)) return false;
            if (view.state.selection.$from.node().type.spec.code) return false;
            if (isShiftPaste(view)) return false;

            const data = event.clipboardData;
            if (!data) return false;

            let internalHtml = "";
            try {
              internalHtml = data.getData(STUDIO_CLIPBOARD_MIME) || "";
            } catch {
              internalHtml = "";
            }

            if (!internalHtml) {
              const html = data.getData("text/html") || "";
              const copyId = html ? extractCopyMarker(html) : null;
              if (copyId) {
                internalHtml = lookupInternalCopy(copyId) ?? "";
              }
            }

            if (!internalHtml) return false;

            event.preventDefault();
            view.pasteHTML(internalHtml);
            return true;
          },
        },
      },
    });
  });

  return (editor: Editor) => {
    editor.use(clipboardProsePlugin);
  };
}
