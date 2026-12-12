import { Schema } from "@milkdown/kit/prose/model";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createWritingAgentCoordinator } from "../electron/agent/coordinator.mjs";
import { openAgentDatabase } from "../electron/agent/db.mjs";
import {
  computeTextDiffHunks,
  extractBlockContextAt,
  rebaseAnchorForMarkdownEdit,
  resolveAnchorInMarkdown,
} from "../electron/agent/document-utils.mjs";
import {
  buildCollapsedAnchorFromDoc,
  buildSelectionAnchorFromDoc,
  resolveCommentRangeInDoc,
} from "../src/editor/comment-anchor-feature";

const tempDirs: string[] = [];
const cleanups: Array<() => void> = [];

afterEach(async () => {
  while (cleanups.length > 0) cleanups.pop()?.();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("writing-agent whole-paragraph anchor resilience & fallbacks", () => {
  it("computes multi-hunk fine-grained diffs without smearing untouched middle sentences or paragraphs", () => {
    const oldPara =
      "旧的开头引入部分非常冗长。中间这句核心实验数据应当完整保持原样。旧的结尾收束也不够紧凑。";
    const newPara =
      "全新的开篇背景引入更加精准。中间这句核心实验数据应当完整保持原样。新的总结紧凑有力。";

    const hunks = computeTextDiffHunks(oldPara, newPara);
    expect(hunks.length).toBeGreaterThanOrEqual(2);
    // No hunk touches the untouched middle sentence
    const middleStart = oldPara.indexOf("中间这句");
    const middleEnd = middleStart + "中间这句核心实验数据应当完整保持原样。".length;
    for (const h of hunks) {
      expect(
        h.oldEnd <= middleStart || h.oldStart >= middleEnd,
      ).toBe(true);
    }

    // Multiple pure insertions separated by a short token do NOT get coalesced into one big replace
    const oldCite = "方法 A 与方法 B 都很强。";
    const newCite = "方法 A [@alpha2024] 与方法 B [@beta2025] 都很强。";
    const citeHunks = computeTextDiffHunks(oldCite, newCite);
    expect(citeHunks).toHaveLength(2);
    expect(citeHunks[0]?.oldStart).toBe(citeHunks[0]?.oldEnd);
    expect(citeHunks[1]?.oldStart).toBe(citeHunks[1]?.oldEnd);

    // Completely rewritten short phrase coalesces spurious 1-char coincidence ("的")
    const rewriteHunks = computeTextDiffHunks(
      "旧的表述确实十分冗长",
      "全新的写法更加精炼",
    );
    expect(rewriteHunks).toHaveLength(1);
    expect(rewriteHunks[0]?.replacement).toBe("全新的写法更加精炼");
  });

  it("rebases anchors accurately across whole/multi-paragraph rewrites, Milkdown serialization skew, Bridge edits, moves, and bloat tightening", () => {
    // 1. Whole-paragraph replacement modifying head & tail keeps comment on untouched middle sentence exact
    const prevWhole =
      "前文铺垫段落。\n\n旧开头废话较多。中间这句核心结论完全没有改动。旧结尾也改得简短些。\n\n后文结尾段落。";
    const nextWhole =
      "前文铺垫段落。\n\n简洁引入。中间这句核心结论完全没有改动。新结尾收束有力。\n\n后文结尾段落。";
    const midSentence = "中间这句核心结论完全没有改动。";
    const midAnchor = {
      exact: midSentence,
      prefix: "旧开头废话较多。",
      suffix: "旧结尾也改得简短些。",
      headingPath: [],
      approxCharOffset: prevWhole.indexOf(midSentence),
      ...extractBlockContextAt(
        prevWhole,
        prevWhole.indexOf(midSentence),
        prevWhole.indexOf(midSentence) + midSentence.length,
      ),
    };
    const paraStart = prevWhole.indexOf("旧开头");
    const paraEnd = prevWhole.indexOf("\n\n后文结尾段落。");
    const wholeRebase = rebaseAnchorForMarkdownEdit(
      prevWhole,
      nextWhole,
      {
        startOffset: paraStart,
        endOffset: paraEnd,
        replacement: "简洁引入。中间这句核心结论完全没有改动。新结尾收束有力。",
      },
      midAnchor,
    );
    expect(wholeRebase.status).toBe("attached");
    expect(wholeRebase.anchor?.exact).toBe(midSentence);

    // 2. Multi-paragraph replacement changing Para 1 and Para 3 leaves Para 2 comment exact
    const prevMulti =
      "# 实验分析\n\n第一段旧内容待扩写。\n\n第二段关键对照结论保持不动。\n\n第三段旧结尾。";
    const nextMulti =
      "# 实验分析\n\n第一段改写成详细背景与指标介绍。\n\n第二段关键对照结论保持不动。\n\n第三段重构后的总结陈词。";
    const p2Anchor = {
      exact: "第二段关键对照结论保持不动。",
      prefix: "第一段旧内容待扩写。\n\n",
      suffix: "\n\n第三段旧结尾。",
      headingPath: ["实验分析"],
      approxCharOffset: prevMulti.indexOf("第二段"),
    };
    const multiRebase = rebaseAnchorForMarkdownEdit(
      prevMulti,
      nextMulti,
      {
        startOffset: prevMulti.indexOf("第一段"),
        endOffset: prevMulti.length,
        replacement:
          "第一段改写成详细背景与指标介绍。\n\n第二段关键对照结论保持不动。\n\n第三段重构后的总结陈词。",
      },
      p2Anchor,
    );
    expect(multiRebase.status).toBe("attached");
    expect(multiRebase.anchor?.exact).toBe("第二段关键对照结论保持不动。");
    expect(
      resolveAnchorInMarkdown(nextMulti, multiRebase.anchor).matchedText,
    ).toBe("第二段关键对照结论保持不动。");

    // 3. Milkdown round-trip normalization shifts offsets earlier in finalBody -> raw startOffset would have sliced garbage without exactSplice check
    const rawTargetOffset = prevMulti.indexOf("第二段");
    const milkdownNormalizedNext =
      "# 实验分析\n\n- 归一化列表项一与额外前导空白补充。\n- 列表项二继续增加偏移。\n\n第二段关键对照结论保持不动。\n\n第三段旧结尾。";
    const skewRebase = rebaseAnchorForMarkdownEdit(
      prevMulti,
      milkdownNormalizedNext,
      {
        startOffset: rawTargetOffset,
        endOffset: rawTargetOffset + 2,
        replacement: "第二",
      },
      p2Anchor,
    );
    expect(skewRebase.status).toBe("attached");
    expect(skewRebase.anchor?.exact).toBe("第二段关键对照结论保持不动。");

    // 4. Bridge/CLI edit without startOffset/endOffset still rebases cleanly
    const bridgeRebase = rebaseAnchorForMarkdownEdit(
      prevMulti,
      nextMulti,
      undefined,
      p2Anchor,
    );
    expect(bridgeRebase.status).toBe("attached");
    expect(bridgeRebase.anchor?.exact).toBe("第二段关键对照结论保持不动。");

    // 5. Move recovery when an anchored sentence is relocated past an untouched block
    const prevMove =
      "背景引入。\n\n需要着重强调的核心风险提醒在这里。\n\n保留的中间过渡段落。\n\n结语。";
    const nextMove =
      "背景引入。\n\n保留的中间过渡段落。\n\n补充说明：需要着重强调的核心风险提醒在这里。\n\n结语。";
    const movedSentence = "需要着重强调的核心风险提醒在这里。";
    const moveAnchor = {
      exact: movedSentence,
      prefix: "背景引入。\n\n",
      suffix: "\n\n保留的中间过渡段落。",
      headingPath: [],
      approxCharOffset: prevMove.indexOf(movedSentence),
    };
    const moveRebase = rebaseAnchorForMarkdownEdit(
      prevMove,
      nextMove,
      {
        startOffset: prevMove.indexOf("需要着重"),
        endOffset: prevMove.indexOf("\n\n结语。"),
        replacement:
          "保留的中间过渡段落。\n\n补充说明：需要着重强调的核心风险提醒在这里。",
      },
      moveAnchor,
    );
    expect(moveRebase.status).toBe("attached");
    expect(moveRebase.anchor?.exact).toBe(movedSentence);

    // 6. Bloat tightening: short anchor inside a huge rewrite hunk narrows onto the surviving tweaked quote
    const prevBloat =
      "前导。\n\n本方案在大规模并发压测下延迟稳定小于 12ms；另外附带一批很长的旧日背景日志说明需要彻底换掉。";
    const nextBloat =
      "前导。\n\n第一部分重新补写完整背景故事与系统演进脉络，随后进一步说明本方案在高并发压测下延迟稳定低于 12ms，最后加上大量新的架构展望与路线规划说明。";
    const shortQuote = "本方案在大规模并发压测下延迟稳定小于 12ms";
    const bloatRebase = rebaseAnchorForMarkdownEdit(
      prevBloat,
      nextBloat,
      {
        startOffset: prevBloat.indexOf("本方案"),
        endOffset: prevBloat.length,
        replacement: nextBloat.slice(nextBloat.indexOf("第一部分")),
      },
      {
        exact: shortQuote,
        prefix: "前导。\n\n",
        suffix: "；",
        headingPath: [],
        approxCharOffset: prevBloat.indexOf(shortQuote),
      },
    );
    expect(bloatRebase.status).toBe("attached");
    expect(bloatRebase.anchor?.exact.length).toBeLessThan(60);
    expect(bloatRebase.anchor?.exact).toContain("压测下延迟稳定");
  });

  it("serializes inline citation atoms symmetrically and resolves fuzzy + block-context fallbacks in both ProseMirror & Markdown", () => {
    const schema = new Schema({
      nodes: {
        doc: { content: "block+" },
        paragraph: { group: "block", content: "inline*" },
        citation: {
          group: "inline",
          inline: true,
          atom: true,
          attrs: { raw: { default: "" } },
        },
        text: { group: "inline" },
      },
    });

    const pBefore = schema.node("paragraph", null, [
      schema.text("前导段落阐述动机与目标。"),
    ]);
    const pTarget = schema.node("paragraph", null, [
      schema.text("Transformer 架构最早由 Attention 机制提出 "),
      schema.node("citation", { raw: "@vaswani2017" }),
      schema.text("，并广泛影响后续大模型 "),
      schema.node("citation", { raw: "@a; @b, p. 12" }),
      schema.text("。"),
    ]);
    const pAfter = schema.node("paragraph", null, [
      schema.text("后续实验部分展示吞吐量结果。"),
    ]);
    const doc = schema.node("doc", null, [pBefore, pTarget, pAfter]);

    const pTargetPos = pBefore.nodeSize;
    const anchor = buildSelectionAnchorFromDoc(
      doc,
      pTargetPos + 1,
      pTargetPos + pTarget.nodeSize - 1,
    );
    expect(anchor).not.toBeNull();
    expect(anchor?.exact).toBe(
      "Transformer 架构最早由 Attention 机制提出 [@vaswani2017]，并广泛影响后续大模型 [@a; @b, p. 12]。",
    );
    expect(anchor?.blockBefore).toBe("前导段落阐述动机与目标。");
    expect(anchor?.blockAfter).toBe("后续实验部分展示吞吐量结果。");
    expect(anchor?.docRatio).toBeGreaterThan(0);

    // Exact citation round-trip in ProseMirror and Markdown
    expect(resolveCommentRangeInDoc(doc, anchor!)).toEqual({
      from: pTargetPos + 1,
      to: pTargetPos + pTarget.nodeSize - 1,
    });
    const mdExact = [
      "前导段落阐述动机与目标。",
      "",
      "Transformer 架构最早由 Attention 机制提出 [@vaswani2017]，并广泛影响后续大模型 [@a; @b, p. 12]。",
      "",
      "后续实验部分展示吞吐量结果。",
    ].join("\n");
    expect(resolveAnchorInMarkdown(mdExact, anchor!).status).toBe("attached");

    // Collapsed anchor also captures blockBefore/blockAfter
    const collapsed = buildCollapsedAnchorFromDoc(doc, pTargetPos + 5);
    expect(collapsed.blockBefore).toBe("前导段落阐述动机与目标。");
    expect(collapsed.blockAfter).toBe("后续实验部分展示吞吐量结果。");

    // Tier 6 Fuzzy match in both Markdown & ProseMirror when quote wording is slightly tweaked
    const tweakedSentence =
      "Transformer 架构由自注意力机制首次提出 [@vaswani2017]，并深刻影响了后续所有大模型 [@a; @b, p. 12]。";
    const docTweaked = schema.node("doc", null, [
      pBefore,
      schema.node("paragraph", null, [schema.text(tweakedSentence)]),
      pAfter,
    ]);
    const mdTweaked = [
      "前导段落阐述动机与目标。",
      "",
      tweakedSentence,
      "",
      "后续实验部分展示吞吐量结果。",
    ].join("\n");
    const fuzzyMdRes = resolveAnchorInMarkdown(mdTweaked, anchor!);
    expect(fuzzyMdRes.status).toBe("attached");
    expect(fuzzyMdRes.matchedText).toBe(tweakedSentence);
    const fuzzyPmRange = resolveCommentRangeInDoc(docTweaked, anchor!);
    expect(fuzzyPmRange).not.toBeNull();
    expect(docTweaked.textBetween(fuzzyPmRange!.from, fuzzyPmRange!.to)).toBe(
      tweakedSentence,
    );

    // Tier 7 Block-context soft fallback when the entire middle paragraph was replaced with unrelated prose
    const completelyRewritten =
      "这段内容已经改成一套完全不同的实验假设、评估口径与全新数据解读方法。";
    const docRewritten = schema.node("doc", null, [
      pBefore,
      schema.node("paragraph", null, [schema.text(completelyRewritten)]),
      pAfter,
    ]);
    const mdRewritten = [
      "前导段落阐述动机与目标。",
      "",
      completelyRewritten,
      "",
      "后续实验部分展示吞吐量结果。",
    ].join("\n");
    const softMdRes = resolveAnchorInMarkdown(mdRewritten, anchor!);
    expect(softMdRes.status).toBe("attached");
    expect(softMdRes.matchedText).toBe(completelyRewritten);
    const softPmRange = resolveCommentRangeInDoc(docRewritten, anchor!);
    expect(softPmRange).not.toBeNull();
    expect(
      docRewritten.textBetween(softPmRange!.from, softPmRange!.to),
    ).toBe(completelyRewritten);

    // Deleting the middle paragraph completely (leaving neighbors directly adjacent) does NOT false-attach
    const mdDeletedMiddle =
      "前导段落阐述动机与目标。\n\n后续实验部分展示吞吐量结果。";
    expect(resolveAnchorInMarkdown(mdDeletedMiddle, anchor!).status).toBe(
      "detached",
    );

    // Negative check: unrelated quote without block context remains detached / null
    expect(
      resolveAnchorInMarkdown(mdRewritten, {
        exact: "完全风马牛不相及的另一段原文引述",
      }).status,
    ).toBe("detached");
    expect(
      resolveCommentRangeInDoc(docRewritten, {
        exact: "完全风马牛不相及的另一段原文引述",
        prefix: "",
        suffix: "",
        headingPath: [],
        approxCharOffset: 0,
      }),
    ).toBeNull();
  });

  it("coordinator.rebaseDocAnchors updates open comments & active inline notes for Bridge/CLI edits and emits comments_changed", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "bs-bridge-rebase-"));
    tempDirs.push(dir);
    const db = openAgentDatabase(":memory:");
    const events: any[] = [];

    const coordinator = createWritingAgentCoordinator({
      db,
      settingsPath: path.join(dir, "agent-settings.json"),
      onEvent: (ev) => events.push(ev),
    });
    cleanups.push(() => {
      coordinator.close();
      db.close();
    });

    const prevBody = [
      "# 引言",
      "",
      "第一段待外部 CLI 改写。",
      "",
      "第二段有评论的关键句子保持不变。",
    ].join("\n");
    const nextBody = [
      "# 引言",
      "",
      "第一段已经由外部 CLI 扩写成非常长的新内容，导致后续全部字符偏移发生明显变化。",
      "",
      "第二段有评论的关键句子保持不变。",
    ].join("\n");

    const anchorText = "第二段有评论的关键句子保持不变。";
    const initialAnchor = {
      exact: anchorText,
      prefix: "第一段待外部 CLI 改写。\n\n",
      suffix: "",
      headingPath: ["引言"],
      approxCharOffset: prevBody.indexOf(anchorText),
      ...extractBlockContextAt(
        prevBody,
        prevBody.indexOf(anchorText),
        prevBody.indexOf(anchorText) + anchorText.length,
      ),
    };

    const thread = db.createThread("s1", "doc:bridge", {
      scopeType: "selection",
      anchor: initialAnchor,
      title: "评论线程",
      lastSeenDocRevision: 1,
      lastSeenBody: prevBody,
    });
    const note = db.upsertNote("s1", "doc:bridge", {
      sectionHeading: "引言",
      anchor: initialAnchor,
      text: "保留该结论",
      source: "agent",
    });

    const res = coordinator.rebaseDocAnchors("s1", "doc:bridge", {
      prevBody,
      nextBody,
    });
    expect(res).toEqual({ ok: true, updatedCount: 1 });
    expect(events.some((e) => e.type === "comments_changed")).toBe(true);

    const refreshed = coordinator.getComment(
      "s1",
      "doc:bridge",
      thread.id,
      nextBody,
    );
    expect(refreshed?.anchorStatus).toBe("attached");
    expect(refreshed?.anchor?.exact).toBe(anchorText);
    expect(refreshed?.anchor?.approxCharOffset).toBe(nextBody.indexOf(anchorText));
    expect(refreshed?.anchor?.blockBefore).toContain("第一段已经由外部 CLI 扩写");

    const notesAfter = db.resolveActiveNotesForMarkdown(
      "s1",
      "doc:bridge",
      nextBody,
    );
    expect(notesAfter).toHaveLength(1);
    expect(notesAfter[0]?.note.id).toBe(note.id);
    expect(notesAfter[0]?.note.anchor?.approxCharOffset).toBe(
      nextBody.indexOf(anchorText),
    );
  });

  it("resolves 1,100+ character edited CJK anchors, detached long CJK anchors, and punctuation-free mid-sentence CJK edits quickly without stalling", () => {
    const schema = new Schema({
      nodes: {
        doc: { content: "block+" },
        paragraph: { group: "block", content: "inline*" },
        text: { group: "inline" },
      },
    });

    const segments = Array.from({ length: 28 }, (_, idx) => {
      const code = (idx + 1).toString().padStart(2, "0");
      return `第${code}节讨论社区组织者在公共议题与政治避险之间的张力机制与话语结构分析，涵盖参与者动机、边界界定、媒介反馈与集体行动逻辑。`;
    });
    const originalLong = segments.join("");
    expect(originalLong.length).toBeGreaterThan(1100);

    const editedSegments = [...segments];
    editedSegments[13] =
      "第14节补充探讨社区组织者在公共表达与政治避险之间的策略权衡与结构约束，涵盖动员动机、组织边界、媒介传播反馈与行动协同逻辑。";
    editedSegments[26] =
      "第27节修订总结长期观察中显现的话语沉默效应与组织动员边界变化，纳入田野访谈记录、文本对照证据与结构推演。";
    const editedLong = editedSegments.join("");

    const longMd = ["前导介绍段落。", "", editedLong, "", "后文总结段落。"].join(
      "\n",
    );
    const longDoc = schema.node("doc", null, [
      schema.node("paragraph", null, [schema.text("前导介绍段落。")]),
      schema.node("paragraph", null, [schema.text(editedLong)]),
      schema.node("paragraph", null, [schema.text("后文总结段落。")]),
    ]);

    const longAnchor = {
      exact: originalLong,
      prefix: "前导介绍段落。\n\n",
      suffix: "\n\n后文总结段落。",
      headingPath: [],
      approxCharOffset: 9,
    };

    const t0 = performance.now();
    const mdLongRes = resolveAnchorInMarkdown(longMd, longAnchor);
    const pmLongRange = resolveCommentRangeInDoc(longDoc, longAnchor);

    // Detached 1,100+ CJK anchor in an unrelated document must terminate fast
    const unrelatedMd =
      "前导介绍。\n\n这是一篇讨论分布式存储引擎、事务日志压缩与故障恢复协议的技术备忘录。\n\n结语。";
    const unrelatedDoc = schema.node("doc", null, [
      schema.node("paragraph", null, [
        schema.text(
          "这是一篇讨论分布式存储引擎、事务日志压缩与故障恢复协议的技术备忘录。",
        ),
      ]),
    ]);
    const mdDetached = resolveAnchorInMarkdown(unrelatedMd, longAnchor);
    const pmDetached = resolveCommentRangeInDoc(unrelatedDoc, longAnchor);

    // Mid-sentence Chinese phrase without surrounding punctuation whose inner wording changed
    const phraseOriginal = "自注意力机制与多尺度位置编码在长文本推理阶段保持稳定";
    const phraseEdited = "自注意力机制与动态旋转位置编码在长文本推理阶段保持稳定";
    const phraseMd = `前言铺垫部分说明模型基础配置之后进一步指出${phraseEdited}并且能够降低显存占用。`;
    const phraseDoc = schema.node("doc", null, [
      schema.node("paragraph", null, [schema.text(phraseMd)]),
    ]);
    const phraseAnchor = {
      exact: phraseOriginal,
      prefix: "前言铺垫部分说明模型基础配置之后进一步指出",
      suffix: "并且能够降低显存占用。",
      headingPath: [],
      approxCharOffset: 22,
    };
    const mdPhraseRes = resolveAnchorInMarkdown(phraseMd, phraseAnchor);
    const pmPhraseRange = resolveCommentRangeInDoc(phraseDoc, phraseAnchor);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(500);
    expect(mdLongRes.status).toBe("attached");
    expect(mdLongRes.matchedText).toBe(editedLong);
    expect(pmLongRange).not.toBeNull();
    expect(
      longDoc.textBetween(pmLongRange!.from, pmLongRange!.to),
    ).toBe(editedLong);

    expect(mdDetached.status).toBe("detached");
    expect(pmDetached).toBeNull();

    expect(mdPhraseRes.status).toBe("attached");
    expect(mdPhraseRes.matchedText).toBe(phraseEdited);
    expect(pmPhraseRange).not.toBeNull();
    expect(
      phraseDoc.textBetween(pmPhraseRange!.from, pmPhraseRange!.to),
    ).toBe(phraseEdited);
  });
});
