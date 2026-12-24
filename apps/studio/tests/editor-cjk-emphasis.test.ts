// @vitest-environment happy-dom
import {
  Editor,
  parserCtx,
  rootCtx,
  serializerCtx,
} from "@milkdown/kit/core";
import { commonmark } from "@milkdown/kit/preset/commonmark";
import { gfm } from "@milkdown/kit/preset/gfm";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  citationNodeId,
  createCitationFeature,
} from "../src/editor/citation-feature";
import { createCjkEmphasisFeature } from "../src/editor/cjk-emphasis-feature";

interface TextRun {
  text: string;
  marks: string[];
}

function collectTextRuns(doc: ProseNode): TextRun[] {
  const runs: TextRun[] = [];
  doc.descendants((node) => {
    if (node.isText && node.text) {
      runs.push({
        text: node.text,
        marks: node.marks.map((mark) => mark.type.name).sort(),
      });
    }
  });
  return runs;
}

function collectNodeTypes(doc: ProseNode): string[] {
  const types: string[] = [];
  doc.descendants((node) => {
    types.push(node.type.name);
  });
  return types;
}

describe("editor CJK emphasis and strikethrough", () => {
  let editor: Editor;
  let root: HTMLDivElement;

  const parseAndSerialize = (markdown: string) =>
    editor.action((ctx) => {
      const parse = ctx.get(parserCtx);
      const serialize = ctx.get(serializerCtx);
      const doc = parse(markdown);
      const output = serialize(doc);
      return { doc, output, runs: collectTextRuns(doc) };
    });

  beforeAll(async () => {
    root = document.createElement("div");
    document.body.appendChild(root);

    const instance = Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, root);
      })
      .use(commonmark)
      .use(gfm);
    createCjkEmphasisFeature()(instance);
    createCitationFeature({
      computePresentations: (raws) =>
        raws.map((raw) => ({
          label: `[${raw}]`,
          tooltip: raw,
          resolved: true,
        })),
      onEditStateChange: () => {},
      onAutocompleteChange: () => {},
      onAutocompleteKey: () => false,
      isAutocompleteOpen: () => false,
    })(instance);
    editor = await instance.create();
  });

  afterAll(async () => {
    await editor?.destroy();
    root?.remove();
  });

  it("parses and round-trips the reported CJK curly-quote bold case cleanly", () => {
    const input = "其实都在**“用 AI”**，远没有";
    const { output, runs } = parseAndSerialize(input);

    expect(runs).toContainEqual({ text: "“用 AI”", marks: ["strong"] });
    expect(runs.some((run) => run.text.includes("**"))).toBe(false);
    expect(output.trim()).toBe(input);
    expect(output).not.toContain("&#x5728;");
  });

  it.each([
    ["其实都在**“用 AI”**也远没有", "“用 AI”"],
    ["其实都在**（用 AI）**远没有", "（用 AI）"],
    ["其实都在**「用 AI」**远没有", "「用 AI」"],
    ["其实都在**《用 AI》**远没有", "《用 AI》"],
    ['其实都在**"用 AI"**远没有', '"用 AI"'],
    ["其实都在**(用 AI)**远没有", "(用 AI)"],
    ["中文**a：**中文", "a："],
  ])("parses and round-trips CJK bold punctuation case: %s", (input, boldText) => {
    const { output, runs } = parseAndSerialize(input);

    expect(runs).toContainEqual({ text: boldText, marks: ["strong"] });
    expect(runs.some((run) => run.text.includes("**"))).toBe(false);
    expect(output.trim()).toBe(input);
    expect(output).not.toMatch(/&#x[0-9a-fA-F]+;/);
  });

  it("parses and round-trips CJK italic and bold+italic", () => {
    const italicInput = "其实都在*“用 AI”*，远没有";
    const italicRes = parseAndSerialize(italicInput);
    expect(italicRes.runs).toContainEqual({
      text: "“用 AI”",
      marks: ["emphasis"],
    });
    expect(italicRes.output.trim()).toBe(italicInput);
    expect(italicRes.output).not.toMatch(/&#x[0-9a-fA-F]+;/);

    const boldItalicInput = "其实都在***“用 AI”***，远没有";
    const boldItalicRes = parseAndSerialize(boldItalicInput);
    expect(boldItalicRes.runs).toContainEqual({
      text: "“用 AI”",
      marks: ["emphasis", "strong"],
    });
    expect(boldItalicRes.output.trim()).toBe(boldItalicInput);
    expect(boldItalicRes.output).not.toMatch(/&#x[0-9a-fA-F]+;/);
  });

  it.each([
    "其实都在~~“用 AI”~~，远没有",
    "其实都在~~“用 AI”~~也远没有",
  ])("parses and round-trips GFM CJK strikethrough: %s", (input) => {
    const { output, runs } = parseAndSerialize(input);

    expect(runs).toContainEqual({
      text: "“用 AI”",
      marks: ["strike_through"],
    });
    expect(output).toContain("~~“用 AI”~~");
    expect(output.trim()).toBe(input);
    expect(output).not.toMatch(/&#x[0-9a-fA-F]+;/);
  });

  it("preserves strict CommonMark for non-CJK ASCII punctuation", () => {
    const { runs } = parseAndSerialize('a**"b"**c');

    expect(runs.some((run) => run.marks.includes("strong"))).toBe(false);
    expect(runs.map((run) => run.text).join("")).toBe('a**"b"**c');
  });

  it("works inside headings, lists, blockquotes, and GFM table cells", () => {
    const cases = [
      "## 其实都在**“用 AI”**",
      "- 其实都在**“用 AI”**",
      "> 其实都在**“用 AI”**",
      "| 列 |\n| --- |\n| 其实都在**“用 AI”** |",
    ];

    for (const input of cases) {
      const { output, runs } = parseAndSerialize(input);
      expect(runs).toContainEqual({ text: "“用 AI”", marks: ["strong"] });
      expect(output).toContain("**“用 AI”**");
      expect(output).not.toMatch(/&#x[0-9a-fA-F]+;/);
    }
  });

  it("coexists with citations and preserves underscore strong markers", () => {
    const citationInput = "其实都在**“用 AI”** [@vaswani2017]，远没有";
    const citationRes = parseAndSerialize(citationInput);
    expect(citationRes.runs).toContainEqual({
      text: "“用 AI”",
      marks: ["strong"],
    });
    expect(collectNodeTypes(citationRes.doc)).toContain(citationNodeId);
    expect(citationRes.output.trim()).toBe(citationInput);
    expect(citationRes.output).not.toMatch(/&#x[0-9a-fA-F]+;/);

    const underscoreInput = "__bold__";
    const underscoreRes = parseAndSerialize(underscoreInput);
    expect(underscoreRes.runs).toContainEqual({
      text: "bold",
      marks: ["strong"],
    });
    expect(underscoreRes.output.trim()).toBe(underscoreInput);
  });
});
