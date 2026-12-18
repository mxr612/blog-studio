// @vitest-environment happy-dom
import { Schema } from "@milkdown/kit/prose/model";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyLocalePreference, resetLocaleState } from "../src/i18n";
import EditorFindBar from "../src/components/EditorFindBar.vue";
import MarkdownSourceEditor from "../src/components/MarkdownSourceEditor.vue";
import {
  findTextMatchesInProseDoc,
  findTextMatchesInString,
  wrapMatchIndex,
} from "../src/utils/editor-find";

const testSchema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*" },
    hard_break: { inline: true, group: "inline", selectable: false },
    text: { group: "inline" },
  },
  marks: {
    strong: {},
    em: {},
  },
});

beforeEach(() => {
  applyLocalePreference("zh");
});

afterEach(() => {
  resetLocaleState();
});

describe("editor-find helpers", () => {
  it("finds non-overlapping matches in strings with optional case sensitivity and limit", () => {
    expect(findTextMatchesInString("Hello Welch, welch TEST", "welch")).toEqual([
      { start: 6, end: 11 },
      { start: 13, end: 18 },
    ]);
    expect(
      findTextMatchesInString("Hello Welch, welch TEST", "welch", {
        caseSensitive: true,
      }),
    ).toEqual([{ start: 13, end: 18 }]);
    expect(findTextMatchesInString("aaa", "aa")).toEqual([{ start: 0, end: 2 }]);
    expect(findTextMatchesInString("abc abc abc", "abc", { maxMatches: 2 })).toEqual([
      { start: 0, end: 3 },
      { start: 4, end: 7 },
    ]);
    expect(findTextMatchesInString("hello", "")).toEqual([]);
  });

  it("maps ProseMirror matches across inline marks without bridging inline leaf atoms", () => {
    const doc = testSchema.node("doc", null, [
      testSchema.node("paragraph", null, [
        testSchema.text("hello "),
        testSchema.text("world", [testSchema.marks.strong.create()]),
        testSchema.text("!"),
      ]),
      testSchema.node("paragraph", null, [
        testSchema.text("foo"),
        testSchema.node("hard_break"),
        testSchema.text("bar and FOOBAR"),
      ]),
    ]);

    const crossMark = findTextMatchesInProseDoc(doc, "lo wo");
    expect(crossMark).toHaveLength(1);
    expect(doc.textBetween(crossMark[0]!.from, crossMark[0]!.to)).toBe("lo wo");

    // Must not match "foobar" across a hard_break, only the continuous "FOOBAR"
    const noBridge = findTextMatchesInProseDoc(doc, "foobar");
    expect(noBridge).toHaveLength(1);
    expect(doc.textBetween(noBridge[0]!.from, noBridge[0]!.to)).toBe("FOOBAR");

    const caseStrict = findTextMatchesInProseDoc(doc, "foobar", {
      caseSensitive: true,
    });
    expect(caseStrict).toEqual([]);
  });

  it("wraps match indexes accurately forward, backward, and on empty results", () => {
    expect(wrapMatchIndex(0, 0, 1)).toBe(-1);
    expect(wrapMatchIndex(-1, 4, 1)).toBe(0);
    expect(wrapMatchIndex(-1, 4, -1)).toBe(3);
    expect(wrapMatchIndex(3, 4, 1)).toBe(0);
    expect(wrapMatchIndex(0, 4, -1)).toBe(3);
    expect(wrapMatchIndex(1, 4, 1)).toBe(2);
  });
});

describe("EditorFindBar & MarkdownSourceEditor find integration", () => {
  it("handles input, match counters, Enter/Shift+Enter, Cmd+G, Aa toggle, and Escape", async () => {
    const wrapper = mount(EditorFindBar, {
      props: {
        modelValue: "Welch",
        caseSensitive: false,
        total: 5,
        activeIndex: 1,
      },
    });
    expect(wrapper.find(".editor-find-count").text()).toBe("2 / 5");

    const input = wrapper.find("input.editor-find-input");
    await input.trigger("keydown", { key: "Enter" });
    await input.trigger("keydown", { key: "Enter", shiftKey: true });
    await input.trigger("keydown", { key: "g", metaKey: true });
    await input.trigger("keydown", { key: "g", metaKey: true, shiftKey: true });
    await input.trigger("keydown", { key: "Escape" });

    expect(wrapper.emitted("next")).toHaveLength(2);
    expect(wrapper.emitted("prev")).toHaveLength(2);
    expect(wrapper.emitted("close")).toHaveLength(1);

    await wrapper.find(".editor-find-case-btn").trigger("click");
    expect(wrapper.emitted("update:caseSensitive")).toEqual([[true]]);

    await wrapper.setProps({ modelValue: "missing", total: 0, activeIndex: -1 });
    expect(wrapper.find(".editor-find-count").text()).toBe("无结果");
    expect(
      (wrapper.find('button[aria-label="下一个匹配"]').element as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("navigates and selects matches inside MarkdownSourceEditor", async () => {
    const wrapper = mount(MarkdownSourceEditor, {
      props: {
        modelValue: "Alpha beta alpha ALPHA",
        docKey: "doc-1",
      },
    });
    await flushPromises();

    const vm = wrapper.vm as unknown as {
      setFindState: (p: {
        query: string;
        caseSensitive: boolean;
        activeIndex: number;
        scrollToActive?: boolean;
      }) => { total: number; activeIndex: number };
      getSelectedText: () => string;
    };

    const res1 = vm.setFindState({
      query: "alpha",
      caseSensitive: false,
      activeIndex: 1,
      scrollToActive: true,
    });
    expect(res1).toEqual({ total: 3, activeIndex: 1 });
    expect(vm.getSelectedText()).toBe("alpha");

    const res2 = vm.setFindState({
      query: "ALPHA",
      caseSensitive: true,
      activeIndex: 0,
      scrollToActive: true,
    });
    expect(res2).toEqual({ total: 1, activeIndex: 0 });
    expect(vm.getSelectedText()).toBe("ALPHA");
  });
});
