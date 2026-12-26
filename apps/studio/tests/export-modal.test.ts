// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ExportModal from "../src/components/ExportModal.vue";
import { localePreference } from "../src/i18n";

describe("ExportModal", () => {
  const exportSaveFile = vi.fn();
  const exportRenderLongImage = vi.fn();
  const exportRenderCards = vi.fn();
  const exportRenderPdf = vi.fn();
  const exportFetchImageDataUrl = vi.fn();
  const exportRevealPath = vi.fn();
  const writeText = vi.fn();

  beforeEach(() => {
    localePreference.value = "zh";
    vi.clearAllMocks();
    exportSaveFile.mockResolvedValue({
      ok: true,
      filePath: "/tmp/demo-post.out",
    });
    exportRenderLongImage.mockImplementation(async (payload: { mode: string }) =>
      payload.mode === "clipboard"
        ? { ok: true }
        : { ok: true, filePath: "/tmp/demo-post.png" },
    );
    exportRenderCards.mockResolvedValue({
      ok: true,
      dirPath: "/tmp/demo-cards",
      count: 2,
    });
    exportRenderPdf.mockResolvedValue({
      ok: true,
      filePath: "/tmp/demo-post.pdf",
    });
    exportFetchImageDataUrl.mockResolvedValue({ ok: false });
    exportRevealPath.mockResolvedValue({ ok: true });
    writeText.mockResolvedValue(undefined);

    Object.defineProperty(window, "studio", {
      configurable: true,
      value: {
        exportSaveFile,
        exportRenderLongImage,
        exportRenderCards,
        exportRenderPdf,
        exportFetchImageDataUrl,
        exportRevealPath,
      },
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
  });

  function mountModal() {
    return mount(ExportModal, {
      props: {
        open: true,
        title: "Demo Post",
        summary: "A short summary",
        body: "Hello **export** world.\n\nSecond paragraph.",
        tags: ["guide"],
        status: "published",
        slug: "demo-post",
        publishedAt: "2026-10-20T00:00:00.000Z",
        baseUrl: "https://example.test",
      },
      global: {
        stubs: { teleport: true },
      },
    });
  }

  async function selectFormat(
    wrapper: ReturnType<typeof mountModal>,
    label: string,
  ) {
    const btn = wrapper
      .findAll(".export-format-btn")
      .find((b) => b.text().trim() === label);
    expect(btn).toBeDefined();
    await btn!.trigger("click");
    await flushPromises();
  }

  it("switches across all 6 formats, exports via IPC/clipboard, and reveals saved path", async () => {
    const wrapper = mountModal();
    await flushPromises();

    // 1. Long image: defaults to mobile 420px width, save + copy image; actions docked in right column without redundant hint
    expect(wrapper.find(".export-settings-panel .export-modal-footer").exists()).toBe(true);
    expect(wrapper.text()).not.toContain("全部渲染均在本地完成");
    expect(wrapper.text()).toContain("手机 420");
    await wrapper.find(".export-footer-right .btn-primary").trigger("click");
    await flushPromises();
    expect(exportRenderLongImage).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "save",
        width: 420,
        defaultFilename: "Demo-Post.png",
      }),
    );
    expect(wrapper.text()).toContain("在访达中显示");

    await wrapper.find(".export-footer-left button").trigger("click");
    expect(exportRevealPath).toHaveBeenCalledWith("/tmp/demo-post.png");

    await wrapper.find(".export-footer-right .btn:not(.btn-primary)").trigger("click");
    await flushPromises();
    expect(exportRenderLongImage).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "clipboard" }),
    );

    // 2. Social cards
    await selectFormat(wrapper, "分页卡片");
    await wrapper.find(".export-footer-right .btn-primary").trigger("click");
    await flushPromises();
    expect(exportRenderCards).toHaveBeenCalledWith(
      expect.objectContaining({
        baseName: "Demo-Post",
        cardWidth: 540,
        scale: 2,
      }),
    );

    // 3. PDF
    await selectFormat(wrapper, "PDF");
    await wrapper.find(".export-footer-right .btn-primary").trigger("click");
    await flushPromises();
    expect(exportRenderPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultFilename: "Demo-Post.pdf",
        pageSize: "A4",
      }),
    );

    // 4. Standalone HTML
    await selectFormat(wrapper, "单文件 HTML");
    await wrapper.find(".export-footer-right .btn-primary").trigger("click");
    await flushPromises();
    expect(exportSaveFile).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultFilename: "Demo-Post.html",
        encoding: "utf8",
      }),
    );

    // 5. Markdown live preview + copy + save
    await selectFormat(wrapper, "Markdown");
    expect(wrapper.find(".export-markdown-preview").text()).toContain(
      "# Demo Post",
    );
    await wrapper.find(".export-footer-right .btn:not(.btn-primary)").trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalled();
    await wrapper.find(".export-footer-right .btn-primary").trigger("click");
    await flushPromises();
    expect(exportSaveFile).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultFilename: "Demo-Post.md",
        encoding: "utf8",
      }),
    );

    // 6. Word (.docx) — lazy-loads `docx`, wait for dynamic import + ZIP packing
    await selectFormat(wrapper, "Word 文档");
    await wrapper.find(".export-footer-right .btn-primary").trigger("click");
    await vi.waitFor(() => {
      expect(exportSaveFile).toHaveBeenCalledWith(
        expect.objectContaining({
          defaultFilename: "Demo-Post.docx",
          encoding: "base64",
        }),
      );
    });
  });

  it("shows References toggle when bibliography exists and removes references section when unchecked", async () => {
    const bib = `@book{caillois1961,
      title = {Man, Play and Games},
      author = {Caillois, Roger},
      publisher = {Free Press},
      year = {1961}
    }`;
    const wrapper = mount(ExportModal, {
      props: {
        open: true,
        title: "Cited Post",
        body: "引用测试 [@caillois1961]。",
        bibliography: bib,
        citationStyle: "ieee",
        status: "published",
        slug: "cited-post",
      },
      global: {
        stubs: { teleport: true },
      },
    });
    await flushPromises();

    const refLabel = wrapper
      .findAll(".export-check-list label")
      .find((el) => el.text().trim() === "参考文献");
    expect(refLabel).toBeDefined();
    const refCheckbox = refLabel!.find<HTMLInputElement>('input[type="checkbox"]');
    expect(refCheckbox.element.checked).toBe(true);

    // Checked: exported HTML includes references section
    await selectFormat(wrapper, "单文件 HTML");
    await wrapper.find(".export-footer-right .btn-primary").trigger("click");
    await flushPromises();
    const firstHtml = (exportSaveFile.mock.calls[0]?.[0] as { data: string }).data;
    expect(firstHtml).toContain('data-blog-studio-references="1"');
    expect(firstHtml).toContain("Man, Play and Games");

    // Unchecked: exported HTML omits references section but retains inline [1]
    await refCheckbox.setValue(false);
    await flushPromises();
    await wrapper.find(".export-footer-right .btn-primary").trigger("click");
    await flushPromises();
    const secondHtml = (exportSaveFile.mock.calls[1]?.[0] as { data: string }).data;
    expect(secondHtml).not.toContain('data-blog-studio-references="1"');
    expect(secondHtml).not.toContain("Man, Play and Games");
    expect(secondHtml).toContain("[1]");
  });
});
