// @vitest-environment happy-dom
import { Schema } from "@milkdown/kit/prose/model";
import { history, undo } from "@milkdown/kit/prose/history";
import { EditorState, TextSelection } from "@milkdown/kit/prose/state";
import { EditorView } from "@milkdown/kit/prose/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearInternalCopyStore,
  createClipboardFeature,
} from "../src/editor/clipboard-feature";
import {
  COMMENT_ANCHOR_KEY,
  type CommentAnchorUpdate,
  buildBlockAnchorFromDoc,
  buildSelectionAnchorFromDoc,
  createCommentAnchorProsePlugin,
} from "../src/editor/comment-anchor-feature";
import { STUDIO_CLIPBOARD_MIME } from "../src/utils/clipboard-serializer";
import {
  applyMinimalDocPatch,
  computeMinimalProseMirrorDiff,
} from "../src/editor/patch-doc";

const testSchema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: {
      group: "block",
      content: "inline*",
      toDOM: () => ["p", 0],
    },
    heading: {
      group: "block",
      content: "inline*",
      attrs: { level: { default: 1 } },
      toDOM: (node) => [`h${node.attrs.level}`, 0],
    },
    citation: {
      group: "inline",
      inline: true,
      atom: true,
      attrs: { raw: { default: "" } },
      parseDOM: [
        {
          tag: 'span[data-type="citation"]',
          getAttrs: (dom) => ({
            raw: (dom as HTMLElement).getAttribute("data-raw") ?? "",
          }),
        },
      ],
      toDOM: (node) => [
        "span",
        { "data-type": "citation", "data-raw": String(node.attrs.raw ?? "") },
        `[${String(node.attrs.raw ?? "")}]`,
      ],
    },
    "image-block": {
      group: "block",
      atom: true,
      selectable: true,
      attrs: {
        src: { default: "" },
        alt: { default: null },
        caption: { default: "" },
        ratio: { default: 1 },
      },
      parseDOM: [
        {
          tag: 'div[data-type="image-block"]',
          getAttrs: (dom) => {
            const el = dom as HTMLElement;
            return {
              src: el.getAttribute("data-src") ?? "",
              alt: el.getAttribute("data-alt"),
              caption: el.getAttribute("data-caption") ?? "",
              ratio: Number(el.getAttribute("data-ratio") ?? 1) || 1,
            };
          },
        },
      ],
      toDOM: (node) => [
        "div",
        {
          "data-type": "image-block",
          "data-src": String(node.attrs.src ?? ""),
          ...(node.attrs.alt !== null
            ? { "data-alt": String(node.attrs.alt) }
            : {}),
          "data-caption": String(node.attrs.caption ?? ""),
          "data-ratio": String(node.attrs.ratio ?? 1),
        },
      ],
    },
    text: { group: "inline" },
  },
});

const cleanupViews: EditorView[] = [];

afterEach(() => {
  while (cleanupViews.length > 0) {
    cleanupViews.pop()?.destroy();
  }
});

describe("ProseMirror minimal in-place doc patching", () => {
  it("preserves cursor position in untouched paragraphs and preserves undo history", () => {
    const initialDoc = testSchema.node("doc", null, [
      testSchema.node("paragraph", null, [
        testSchema.text("First paragraph mentions transformers."),
      ]),
      testSchema.node("paragraph", null, [
        testSchema.text("Second paragraph edited by the user right now."),
      ]),
    ]);

    const host = document.createElement("div");
    document.body.appendChild(host);
    const view = new EditorView(host, {
      state: EditorState.create({
        schema: testSchema,
        doc: initialDoc,
        plugins: [history()],
      }),
    });
    cleanupViews.push(view);

    // Place user's cursor inside second paragraph (after "Second ")
    const secondParaStart = 1 + initialDoc.child(0).nodeSize;
    const cursorPos = secondParaStart + 7;
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, cursorPos)),
    );
    expect(view.state.doc.textBetween(cursorPos, cursorPos + 9)).toBe("paragraph");

    // Patch first paragraph to add a citation atom without touching second paragraph
    const nextDoc = testSchema.node("doc", null, [
      testSchema.node("paragraph", null, [
        testSchema.text("First paragraph mentions transformers "),
        testSchema.node("citation", { raw: "@vaswani2017" }),
        testSchema.text("."),
      ]),
      testSchema.node("paragraph", null, [
        testSchema.text("Second paragraph edited by the user right now."),
      ]),
    ]);

    const ok = applyMinimalDocPatch(view, nextDoc);
    expect(ok).toBe(true);
    expect(view.state.doc.eq(nextDoc)).toBe(true);

    // Cursor remains right before "paragraph" in the second paragraph!
    const selFrom = view.state.selection.from;
    expect(view.state.doc.textBetween(selFrom, selFrom + 9)).toBe("paragraph");

    // Undo reverts cleanly to initialDoc
    const undone = undo(view.state, (tr) => view.dispatch(tr));
    expect(undone).toBe(true);
    expect(view.state.doc.eq(initialDoc)).toBe(true);
  });

  it("clamps overlapping repeated-character diffs and guarantees doc equality", () => {
    const oldDoc = testSchema.node("doc", null, [
      testSchema.node("paragraph", null, [testSchema.text("ababa")]),
    ]);
    const nextDoc = testSchema.node("doc", null, [
      testSchema.node("paragraph", null, [testSchema.text("aba")]),
    ]);

    const diff = computeMinimalProseMirrorDiff(oldDoc, nextDoc);
    expect(diff).not.toBeNull();
    expect(diff!.from).toBeLessThanOrEqual(diff!.oldTo);
    expect(diff!.from).toBeLessThanOrEqual(diff!.newTo);

    const host = document.createElement("div");
    document.body.appendChild(host);
    const view = new EditorView(host, {
      state: EditorState.create({ schema: testSchema, doc: oldDoc }),
    });
    cleanupViews.push(view);

    expect(applyMinimalDocPatch(view, nextDoc)).toBe(true);
    expect(view.state.doc.eq(nextDoc)).toBe(true);
  });

  it("keeps Para 2 cursor & comment range untouched across multi-paragraph edits modifying Para 1 and Para 3, with single-step undo", () => {
    const initialDoc = testSchema.node("doc", null, [
      testSchema.node("paragraph", null, [
        testSchema.text("First paragraph before edit."),
      ]),
      testSchema.node("paragraph", null, [
        testSchema.text("Middle untouched sentence stays anchored."),
      ]),
      testSchema.node("paragraph", null, [
        testSchema.text("Third paragraph original text."),
      ]),
    ]);

    const p2Start = 1 + initialDoc.child(0).nodeSize;
    const midFrom = p2Start + "Middle ".length;
    const midTo = p2Start + "Middle untouched sentence".length;
    const midAnchor = buildSelectionAnchorFromDoc(initialDoc, midFrom, midTo)!;

    const host = document.createElement("div");
    document.body.appendChild(host);
    const plugin = createCommentAnchorProsePlugin({
      isReadonly: () => false,
      onSelectComment: () => {},
      onAnchorsChanged: () => {},
      onCreateBlockComment: () => {},
      onSelectionChange: () => {},
    });
    const view = new EditorView(host, {
      state: EditorState.create({
        schema: testSchema,
        doc: initialDoc,
        plugins: [history(), plugin],
      }),
    });
    cleanupViews.push(view);

    view.dispatch(
      view.state.tr
        .setMeta(COMMENT_ANCHOR_KEY, {
          comments: [{ id: "cmt_mid", status: "open", anchor: midAnchor }],
          activeCommentId: "cmt_mid",
        })
        .setSelection(TextSelection.create(view.state.doc, p2Start + 7)),
    );

    const nextDoc = testSchema.node("doc", null, [
      testSchema.node("paragraph", null, [
        testSchema.text("Rewritten first paragraph with much longer wording!"),
      ]),
      testSchema.node("paragraph", null, [
        testSchema.text("Middle untouched sentence stays anchored."),
      ]),
      testSchema.node("paragraph", null, [
        testSchema.text("Third paragraph updated ending."),
      ]),
    ]);

    const p2NodePos = initialDoc.child(0).nodeSize;
    const p2NodeEnd = p2NodePos + initialDoc.child(1).nodeSize;
    const dispatchedTransactions: Array<{
      steps: Array<{ from: number; to: number }>;
    }> = [];
    const origDispatch = view.dispatch.bind(view);
    view.dispatch = (tr) => {
      dispatchedTransactions.push({
        steps: tr.steps.map((s) => ({
          from: (s as unknown as { from: number }).from,
          to: (s as unknown as { to: number }).to,
        })),
      });
      origDispatch(tr);
    };

    expect(applyMinimalDocPatch(view, nextDoc)).toBe(true);
    expect(view.state.doc.eq(nextDoc)).toBe(true);
    // Applied as one single undoable transaction and NO step overlaps Para 2
    expect(dispatchedTransactions).toHaveLength(1);
    const steps = dispatchedTransactions[0]?.steps ?? [];
    expect(steps.length).toBeGreaterThanOrEqual(2);
    for (const step of steps) {
      expect(step.to <= p2NodePos || step.from >= p2NodeEnd).toBe(true);
    }

    const selPos = view.state.selection.from;
    expect(view.state.doc.textBetween(selPos, selPos + 9)).toBe("untouched");
    const mappedRange =
      COMMENT_ANCHOR_KEY.getState(view.state)?.rangeByCommentId.get("cmt_mid");
    expect(mappedRange).toBeDefined();
    expect(
      view.state.doc.textBetween(mappedRange!.from, mappedRange!.to),
    ).toBe("untouched sentence");

    // Restore original dispatch before undo
    view.dispatch = origDispatch;
    expect(undo(view.state, (tr) => view.dispatch(tr))).toBe(true);
    expect(view.state.doc.eq(initialDoc)).toBe(true);
  });

  it("refines intra-paragraph multi-hunk edits (head + citation atom + tail) while keeping the middle comment exact", () => {
    const initialDoc = testSchema.node("doc", null, [
      testSchema.node("paragraph", null, [
        testSchema.text("Old lead-in, key untouched middle claim here, and old tail."),
      ]),
    ]);
    const targetText = "key untouched middle claim here";
    const midFrom = 1 + "Old lead-in, ".length;
    const midTo = midFrom + targetText.length;
    const midAnchor = buildSelectionAnchorFromDoc(initialDoc, midFrom, midTo)!;

    const host = document.createElement("div");
    document.body.appendChild(host);
    const plugin = createCommentAnchorProsePlugin({
      isReadonly: () => false,
      onSelectComment: () => {},
      onAnchorsChanged: () => {},
      onCreateBlockComment: () => {},
      onSelectionChange: () => {},
    });
    const view = new EditorView(host, {
      state: EditorState.create({
        schema: testSchema,
        doc: initialDoc,
        plugins: [history(), plugin],
      }),
    });
    cleanupViews.push(view);

    view.dispatch(
      view.state.tr.setMeta(COMMENT_ANCHOR_KEY, {
        comments: [{ id: "cmt_intra", status: "open", anchor: midAnchor }],
        activeCommentId: "cmt_intra",
      }),
    );

    const nextDoc = testSchema.node("doc", null, [
      testSchema.node("paragraph", null, [
        testSchema.text("New expanded intro "),
        testSchema.node("citation", { raw: "@vaswani2017" }),
        testSchema.text(", key untouched middle claim here, and concise closing."),
      ]),
    ]);

    expect(applyMinimalDocPatch(view, nextDoc)).toBe(true);
    expect(view.state.doc.eq(nextDoc)).toBe(true);

    const mappedRange =
      COMMENT_ANCHOR_KEY.getState(view.state)?.rangeByCommentId.get("cmt_intra");
    expect(mappedRange).toBeDefined();
    expect(
      view.state.doc.textBetween(mappedRange!.from, mappedRange!.to),
    ).toBe(targetText);

    expect(undo(view.state, (tr) => view.dispatch(tr))).toBe(true);
    expect(view.state.doc.eq(initialDoc)).toBe(true);
  });
});

async function extractClipboardPlugin() {
  let capturedPlugin: any = null;
  const mockEditor = {
    use: (plugin: any) => {
      capturedPlugin = plugin;
      return mockEditor;
    },
  };
  createClipboardFeature({
    getBibliography: () => "",
    getCitationStyle: () => "apa",
    getBaseUrl: () => "",
    resolveLocalImageUrl: (u) => u,
  })(mockEditor as any);
  const mockCtx = {
    wait: async () => {},
    update: () => {},
  };
  await capturedPlugin(mockCtx)();
  return capturedPlugin.plugin();
}

function createMockClipboardData(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    get types() {
      return [...store.keys()];
    },
    clearData: () => store.clear(),
    setData: (mime: string, value: string) => {
      store.set(mime, value);
    },
    getData: (mime: string) => store.get(mime) ?? "",
  };
}

describe("Comment anchor relocation across Cut->Paste, Copy->Paste, and Drag-and-Drop", () => {
  afterEach(() => {
    clearInternalCopyStore();
  });

  it("moves contained, duplicate-phrase, citation, and image-block anchors on Cut->Paste while leaving 2nd paste & partial cuts isolated", async () => {
    const clipPlugin = await extractClipboardPlugin();
    const initialDoc = testSchema.node("doc", null, [
      testSchema.node("paragraph", null, [
        testSchema.text("Para1: Alpha note. Alpha note with "),
        testSchema.node("citation", { raw: "@vaswani2017" }),
        testSchema.text("."),
      ]),
      testSchema.node("image-block", {
        src: "assets/arch.png",
        alt: "Arch",
        caption: "Diagram",
        ratio: 0.75,
      }),
      testSchema.node("paragraph", null, [testSchema.text("After image.")]),
      testSchema.node("paragraph", null, [
        testSchema.text("Para2 partial-cut-target stays behind."),
      ]),
      testSchema.node("paragraph", null, [
        testSchema.text("Para3 destination area REMOVE_ME here."),
      ]),
    ]);

    const p1From = 1;
    const p1Node = initialDoc.child(0);
    const p1End = p1From + p1Node.content.size;
    const firstAlphaStart = p1From + "Para1: ".length;
    const firstAlphaEnd = firstAlphaStart + "Alpha note.".length;
    const secondAlphaStart = p1From + "Para1: Alpha note. ".length;
    const secondAlphaEnd = p1End;

    const imgPos = initialDoc.child(0).nodeSize;
    const imgNode = initialDoc.child(1);

    const pGapPos = initialDoc.child(0).nodeSize + imgNode.nodeSize;
    const pGapNode = initialDoc.child(2);
    const pGapEnd = pGapPos + 1 + pGapNode.content.size;

    const p2Pos = pGapPos + pGapNode.nodeSize;
    const partialTargetFrom = p2Pos + 1 + "Para2 ".length;
    const partialTargetTo = partialTargetFrom + "partial-cut-target".length;

    const anchorDup1 = buildSelectionAnchorFromDoc(
      initialDoc,
      firstAlphaStart,
      firstAlphaEnd,
    )!;
    const anchorDup2 = buildSelectionAnchorFromDoc(
      initialDoc,
      secondAlphaStart,
      secondAlphaEnd,
    )!;
    const anchorImg = buildBlockAnchorFromDoc(initialDoc, imgPos, imgNode)!;
    const anchorPartial = buildSelectionAnchorFromDoc(
      initialDoc,
      partialTargetFrom,
      partialTargetTo,
    )!;

    const emittedUpdates: CommentAnchorUpdate[][] = [];
    const anchorPlugin = createCommentAnchorProsePlugin({
      isReadonly: () => false,
      onSelectComment: () => {},
      onAnchorsChanged: (u) => emittedUpdates.push(u),
      onCreateBlockComment: () => {},
      onSelectionChange: () => {},
    });

    const host = document.createElement("div");
    document.body.appendChild(host);
    const view = new EditorView(host, {
      state: EditorState.create({
        schema: testSchema,
        doc: initialDoc,
        plugins: [history(), anchorPlugin, clipPlugin],
      }),
    });
    cleanupViews.push(view);

    view.dispatch(
      view.state.tr.setMeta(COMMENT_ANCHOR_KEY, {
        comments: [
          { id: "c_dup1", status: "open", anchor: anchorDup1 },
          { id: "c_dup2", status: "open", anchor: anchorDup2 },
          { id: "c_img", status: "open", anchor: anchorImg },
          { id: "c_part", status: "open", anchor: anchorPartial },
        ],
        activeCommentId: "c_dup1",
      }),
    );

    // 1. Cut Para1 + ImageBlock + ParaGap together (covering c_dup1, c_dup2, c_img)
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, p1From, pGapEnd),
      ),
    );
    const cutData = createMockClipboardData();
    const cutEvent = {
      target: view.dom,
      clipboardData: cutData,
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent;
    expect(clipPlugin.spec.props.handleDOMEvents.cut(view, cutEvent)).toBe(true);

    // Collapsed during cut
    const afterCutState = COMMENT_ANCHOR_KEY.getState(view.state)!;
    expect(afterCutState.pendingCutMovesById.has("c_dup1")).toBe(true);
    expect(afterCutState.pendingCutMovesById.has("c_dup2")).toBe(true);
    expect(afterCutState.pendingCutMovesById.has("c_img")).toBe(true);

    // Simulate Vue setMeta(COMMENT_ANCHOR_KEY) sync round-trip between Cut and Paste
    view.dispatch(
      view.state.tr.setMeta(COMMENT_ANCHOR_KEY, {
        comments: afterCutState.comments,
        activeCommentId: afterCutState.activeCommentId,
      }),
    );
    const afterVueSync = COMMENT_ANCHOR_KEY.getState(view.state)!;
    expect(afterVueSync.pendingCutMovesById.has("c_dup1")).toBe(true);

    // 2. Overwrite-selection Paste onto "REMOVE_ME" in Para3
    const p3Idx = view.state.doc.textBetween(0, view.state.doc.content.size, "\n");
    expect(p3Idx).toContain("REMOVE_ME");
    let removePos = -1;
    view.state.doc.descendants((node, pos) => {
      if (node.isText && node.text?.includes("REMOVE_ME")) {
        removePos = pos + node.text.indexOf("REMOVE_ME");
        return false;
      }
      return true;
    });
    expect(removePos).toBeGreaterThan(0);
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(
          view.state.doc,
          removePos,
          removePos + "REMOVE_ME".length,
        ),
      ),
    );

    const pasteData = createMockClipboardData({
      "text/html": cutData.getData("text/html"),
      [STUDIO_CLIPBOARD_MIME]: cutData.getData(STUDIO_CLIPBOARD_MIME),
    });
    const pasteEvent = {
      target: view.dom,
      clipboardData: pasteData,
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent;
    expect(clipPlugin.spec.props.handleDOMEvents.paste(view, pasteEvent)).toBe(
      true,
    );

    const afterPasteState = COMMENT_ANCHOR_KEY.getState(view.state)!;
    const movedDup1 = afterPasteState.rangeByCommentId.get("c_dup1")!;
    const movedDup2 = afterPasteState.rangeByCommentId.get("c_dup2")!;
    const movedImg = afterPasteState.rangeByCommentId.get("c_img")!;

    expect(
      view.state.doc.textBetween(movedDup1.from, movedDup1.to),
    ).toBe("Alpha note.");
    expect(
      view.state.doc.textBetween(
        movedDup2.from,
        movedDup2.to,
        "\n",
        (l) => (l.type.name === "citation" ? `[${l.attrs.raw}]` : " "),
      ),
    ).toBe("Alpha note with [@vaswani2017].");
    expect(movedDup1.to).toBeLessThan(movedDup2.from);
    expect(view.state.doc.nodeAt(movedImg.from)?.type.name).toBe("image-block");
    expect(afterPasteState.pendingCutMovesById.size).toBe(0);
    expect(
      emittedUpdates.some((batch) =>
        batch.some(
          (u) =>
            u.commentId === "c_dup1" &&
            u.anchorStatus === "attached" &&
            u.anchor.exact === "Alpha note." &&
            u.anchor.blockBefore?.includes("Para2"),
        ),
      ),
    ).toBe(true);

    // 3. Second paste of the same cut buffer must NOT hijack any comment away
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, view.state.doc.content.size - 1),
      ),
    );
    expect(clipPlugin.spec.props.handleDOMEvents.paste(view, pasteEvent)).toBe(
      true,
    );
    const afterSecondPaste = COMMENT_ANCHOR_KEY.getState(view.state)!;
    expect(afterSecondPaste.rangeByCommentId.get("c_dup1")).toEqual(movedDup1);
    expect(afterSecondPaste.rangeByCommentId.get("c_dup2")).toEqual(movedDup2);

    // 4. Undo second paste -> Undo overwrite-paste -> snaps comments back to cut point and re-arms!
    expect(undo(view.state, (tr) => view.dispatch(tr))).toBe(true);
    expect(undo(view.state, (tr) => view.dispatch(tr))).toBe(true);
    const afterUndoPaste = COMMENT_ANCHOR_KEY.getState(view.state)!;
    expect(afterUndoPaste.rangeByCommentId.get("c_dup1")?.from).toBe(
      afterUndoPaste.rangeByCommentId.get("c_dup1")?.to,
    );
    expect(afterUndoPaste.pendingCutMovesById.has("c_dup1")).toBe(true);

    // Pasting again after Undoing the first paste moves comments cleanly to the new paste site, and Undo #1+#2 still restore Para 1
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, view.state.doc.content.size - 1),
      ),
    );
    expect(clipPlugin.spec.props.handleDOMEvents.paste(view, pasteEvent)).toBe(
      true,
    );
    expect(
      view.state.doc.textBetween(
        COMMENT_ANCHOR_KEY.getState(view.state)!.rangeByCommentId.get("c_dup1")!
          .from,
        COMMENT_ANCHOR_KEY.getState(view.state)!.rangeByCommentId.get("c_dup1")!
          .to,
      ),
    ).toBe("Alpha note.");
    expect(undo(view.state, (tr) => view.dispatch(tr))).toBe(true);

    // Undo Cut -> restores exact original pre-cut spans!
    expect(undo(view.state, (tr) => view.dispatch(tr))).toBe(true);
    expect(view.state.doc.eq(initialDoc)).toBe(true);
    const afterUndoCut = COMMENT_ANCHOR_KEY.getState(view.state)!;
    expect(afterUndoCut.rangeByCommentId.get("c_dup1")).toEqual({
      from: firstAlphaStart,
      to: firstAlphaEnd,
    });
    expect(afterUndoCut.rangeByCommentId.get("c_img")).toEqual({
      from: imgPos,
      to: imgPos + 1,
    });

    // 5. Partial cut of c_part leaves remaining half in place and pasting does NOT move it
    let partialCutFrom = -1;
    view.state.doc.descendants((node, pos) => {
      if (node.isText && node.text?.includes("partial-cut-target")) {
        partialCutFrom = pos + node.text.indexOf("partial-cut-target");
        return false;
      }
      return true;
    });
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(
          view.state.doc,
          partialCutFrom,
          partialCutFrom + "partial-".length,
        ),
      ),
    );
    const partialCutData = createMockClipboardData();
    clipPlugin.spec.props.handleDOMEvents.cut(view, {
      target: view.dom,
      clipboardData: partialCutData,
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent);
    expect(
      COMMENT_ANCHOR_KEY.getState(view.state)!.pendingCutMovesById.has(
        "c_part",
      ),
    ).toBe(false);
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, view.state.doc.content.size - 1),
      ),
    );
    clipPlugin.spec.props.handleDOMEvents.paste(view, {
      target: view.dom,
      clipboardData: createMockClipboardData({
        "text/html": partialCutData.getData("text/html"),
        [STUDIO_CLIPBOARD_MIME]: partialCutData.getData(STUDIO_CLIPBOARD_MIME),
      }),
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent);
    const finalPartialRange =
      COMMENT_ANCHOR_KEY.getState(view.state)!.rangeByCommentId.get("c_part")!;
    expect(
      view.state.doc.textBetween(finalPartialRange.from, finalPartialRange.to),
    ).toBe("cut-target");
  });

  it("never moves anchors on Copy->Paste (even after an earlier Cut with identical text), and tracks same-doc Drag-and-Drop + Undo", async () => {
    const clipPlugin = await extractClipboardPlugin();
    const initialDoc = testSchema.node("doc", null, [
      testSchema.node("paragraph", null, [
        testSchema.text("Identical quote for move test."),
      ]),
      testSchema.node("paragraph", null, [
        testSchema.text("Identical quote for move test."),
      ]),
      testSchema.node("paragraph", null, [
        testSchema.text("Target drop landing zone."),
      ]),
    ]);

    const p1From = 1;
    const p1To = 1 + "Identical quote for move test.".length;
    const p2Start = initialDoc.child(0).nodeSize + 1;
    const p2End = p2Start + "Identical quote for move test.".length;

    const anchorCut = buildSelectionAnchorFromDoc(initialDoc, p1From, p1To)!;
    const anchorCopy = buildSelectionAnchorFromDoc(initialDoc, p2Start, p2End)!;

    const anchorPlugin = createCommentAnchorProsePlugin({
      isReadonly: () => false,
      onSelectComment: () => {},
      onAnchorsChanged: () => {},
      onCreateBlockComment: () => {},
      onSelectionChange: () => {},
    });

    const host = document.createElement("div");
    document.body.appendChild(host);
    const view = new EditorView(host, {
      state: EditorState.create({
        schema: testSchema,
        doc: initialDoc,
        plugins: [history(), anchorPlugin, clipPlugin],
      }),
    });
    cleanupViews.push(view);

    view.dispatch(
      view.state.tr.setMeta(COMMENT_ANCHOR_KEY, {
        comments: [
          { id: "c_cut", status: "open", anchor: anchorCut },
          { id: "c_copy", status: "open", anchor: anchorCopy },
        ],
        activeCommentId: null,
      }),
    );

    // Cut c_cut first
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, p1From, p1To)),
    );
    const cutData = createMockClipboardData();
    clipPlugin.spec.props.handleDOMEvents.cut(view, {
      target: view.dom,
      clipboardData: cutData,
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent);

    // Then COPY c_copy (which has IDENTICAL text!), and paste at the end -> neither c_cut nor c_copy should move!
    const p2Live = COMMENT_ANCHOR_KEY.getState(view.state)!.rangeByCommentId.get(
      "c_copy",
    )!;
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, p2Live.from, p2Live.to),
      ),
    );
    const copyData = createMockClipboardData();
    clipPlugin.spec.props.handleDOMEvents.copy(view, {
      target: view.dom,
      clipboardData: copyData,
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent);

    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, view.state.doc.content.size - 1),
      ),
    );
    clipPlugin.spec.props.handleDOMEvents.paste(view, {
      target: view.dom,
      clipboardData: createMockClipboardData({
        "text/html": copyData.getData("text/html"),
        [STUDIO_CLIPBOARD_MIME]: copyData.getData(STUDIO_CLIPBOARD_MIME),
      }),
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent);

    const stateAfterCopyPaste = COMMENT_ANCHOR_KEY.getState(view.state)!;
    // c_cut stayed collapsed at original Para 1
    expect(stateAfterCopyPaste.rangeByCommentId.get("c_cut")).toEqual({
      from: 1,
      to: 1,
    });
    // c_copy stayed in Para 2
    expect(stateAfterCopyPaste.rangeByCommentId.get("c_copy")).toEqual(p2Live);

    // Drag-and-drop move (single uiEvent: "drop" transaction) of c_copy from Para 2 to Para 3 + Undo
    const dragSlice = view.state.doc.slice(p2Live.from, p2Live.to);
    const dropDest =
      stateAfterCopyPaste.rangeByCommentId.get("c_copy")!.to + 2;
    const dropTr = view.state.tr
      .delete(p2Live.from, p2Live.to)
      .insert(dropDest - (p2Live.to - p2Live.from), dragSlice.content)
      .setMeta("uiEvent", "drop");
    view.dispatch(dropTr);

    const stateAfterDrop = COMMENT_ANCHOR_KEY.getState(view.state)!;
    const droppedRange = stateAfterDrop.rangeByCommentId.get("c_copy")!;
    expect(droppedRange.from).toBeGreaterThan(p2Live.from);
    expect(
      view.state.doc.textBetween(droppedRange.from, droppedRange.to),
    ).toBe("Identical quote for move test.");

    // Undo Drop -> snaps c_copy back directly to Para 2!
    expect(undo(view.state, (tr) => view.dispatch(tr))).toBe(true);
    expect(COMMENT_ANCHOR_KEY.getState(view.state)!.rangeByCommentId.get("c_copy")).toEqual(
      p2Live,
    );
  });
});
