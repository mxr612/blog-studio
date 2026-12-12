import { describe, expect, it } from "vitest";
import {
  applySourceTabIndent,
  buildSelectionAnchorFromMarkdownOffset,
  extractMarkdownCitationClusters,
  extractMarkdownHeadingsWithOffsets,
  locateAnchorOffsetInMarkdown,
} from "../src/utils/markdown-source";

describe("markdown-source helpers", () => {
  it("extracts headings with exact LF & CRLF offsets while skipping fenced code blocks", () => {
    const lfDoc = [
      "# 引言 ###",
      "",
      "```markdown",
      "## 代码块里的伪标题",
      "```",
      "",
      "~~~ts",
      "# 波浪线代码块伪标题",
      "~~~",
      "",
      "## 核心方法",
      "### 实验细节 #",
    ].join("\n");

    const lfHeadings = extractMarkdownHeadingsWithOffsets(lfDoc);
    expect(lfHeadings.map((h) => ({ level: h.level, text: h.text, line: h.line }))).toEqual([
      { level: 1, text: "引言", line: 1 },
      { level: 2, text: "核心方法", line: 11 },
      { level: 3, text: "实验细节", line: 12 },
    ]);
    expect(lfDoc.slice(lfHeadings[1]!.startOffset, lfHeadings[1]!.endOffset)).toBe(
      "## 核心方法",
    );

    const crlfDoc = "# Title\r\n\r\n## Section Two\r\nBody text\r\n";
    const crlfHeadings = extractMarkdownHeadingsWithOffsets(crlfDoc);
    expect(crlfHeadings).toHaveLength(2);
    expect(
      crlfDoc.slice(crlfHeadings[1]!.startOffset, crlfHeadings[1]!.endOffset),
    ).toBe("## Section Two");
    expect(crlfHeadings[1]!.line).toBe(3);
  });

  it("extracts citation clusters while ignoring fenced code, inline code, links, and plain brackets", () => {
    const md = [
      "研究表明 Transformer 有效 [@vaswani2017]。",
      "",
      "详见多文献引用 [see @doe2021, p. 12; -@zhang2022]。",
      "",
      "行内代码 `[@ignored_inline]` 与双反引号 ``示例 [@ignored_double]`` 不应计入。",
      "",
      "链接 [讨论 @not_a_cite](https://example.com) 与普通括号 [备注内容] 和脚注 [^fn1] 与图片 ![@img](a.png) 均忽略。",
      "",
      "```bib",
      "[@ignored_fenced]",
      "```",
    ].join("\n");

    expect(extractMarkdownCitationClusters(md)).toEqual([
      "@vaswani2017",
      "see @doe2021, p. 12; -@zhang2022",
    ]);
  });

  it("builds selection anchors from Markdown offsets and resolves exact & collapsed anchors", () => {
    const md = [
      "# 第一章",
      "",
      "前置说明段落内容在这里。",
      "",
      "目标句子包含重复短语，需要精确锚定。",
      "",
      "另一处目标句子包含重复短语，位于后文。",
      "",
      "收尾段落在这里。",
    ].join("\n");

    const target = "目标句子包含重复短语";
    const secondStart = md.lastIndexOf(target);
    const secondEnd = secondStart + target.length;

    const anchor = buildSelectionAnchorFromMarkdownOffset(md, secondStart, secondEnd);
    expect(anchor).not.toBeNull();
    expect(anchor?.exact).toBe(target);
    expect(anchor?.headingPath).toEqual(["第一章"]);
    expect(anchor?.approxCharOffset).toBe(secondStart);
    expect(anchor?.blockBefore).toBe("目标句子包含重复短语，需要精确锚定。");
    expect(anchor?.blockAfter).toBe("收尾段落在这里。");
    expect(anchor?.docRatio).toBeGreaterThan(0);

    // Disambiguates duplicate occurrences to the second one using prefix/suffix
    expect(locateAnchorOffsetInMarkdown(md, anchor)).toEqual({
      start: secondStart,
      end: secondEnd,
    });

    // Whitespace-only selection returns null
    expect(
      buildSelectionAnchorFromMarkdownOffset(md, 0, 7)?.exact,
    ).toBe("# 第一章\n\n");
    const blankStart = md.indexOf("\n\n");
    expect(
      buildSelectionAnchorFromMarkdownOffset(md, blankStart, blankStart + 2),
    ).toBeNull();

    // Collapsed point anchor resolves via surrounding context
    const junction = md.indexOf("包含重复短语，位于后文");
    const collapsed = {
      exact: "",
      prefix: md.slice(Math.max(0, junction - 24), junction),
      suffix: md.slice(junction, junction + 24),
      headingPath: ["第一章"],
      approxCharOffset: junction,
    };
    expect(locateAnchorOffsetInMarkdown(md, collapsed)).toEqual({
      start: junction,
      end: junction,
    });

    // Missing anchor returns null
    expect(
      locateAnchorOffsetInMarkdown(md, {
        exact: "完全不存在于源码中的片段",
        prefix: "",
        suffix: "",
        headingPath: [],
        approxCharOffset: 0,
      }),
    ).toBeNull();
  });

  it("handles 2-space Tab indent and Shift+Tab outdent accurately across single and multi-line selections", () => {
    // 1. Caret insertion
    const caret = applySourceTabIndent("- item", 2, 2, false);
    expect(caret).toEqual({
      value: "-   item",
      selectionStart: 4,
      selectionEnd: 4,
    });

    // 2. Multi-line indent (trailing newline at end of selection stays clean)
    const src = "first line\nsecond line\nthird line";
    const multiIndent = applySourceTabIndent(src, 2, "first line\nsecond line\n".length, false);
    expect(multiIndent.value).toBe("  first line\n  second line\nthird line");
    expect(multiIndent.selectionStart).toBe(4);
    expect(multiIndent.selectionEnd).toBe("  first line\n  second line\n".length);

    // 3. Multi-line outdent across 2 spaces, 1 space, and tab
    const indented = "  line one\n line two\n\tline three";
    const outdent = applySourceTabIndent(indented, 3, indented.length, true);
    expect(outdent.value).toBe("line one\nline two\nline three");
    expect(outdent.selectionStart).toBe(1);
    expect(outdent.selectionEnd).toBe("line one\nline two\nline three".length);

    // 4. Outdent on unindented line leaves string intact
    const noopOutdent = applySourceTabIndent("plain", 2, 2, true);
    expect(noopOutdent).toEqual({
      value: "plain",
      selectionStart: 2,
      selectionEnd: 2,
    });
  });
});
