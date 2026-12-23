// @vitest-environment happy-dom
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  normalizeLocalePreference as normalizeConfigLocale,
  readStudioPreferences,
  writeStudioPreferences,
} from "../../../packages/cli/core/config.mjs";
import { mainT, resolveMainUiLocale } from "../electron/i18n.mjs";
import EditorFindBar from "../src/components/EditorFindBar.vue";
import PublishModal from "../src/components/PublishModal.vue";
import RailAccountMenu from "../src/components/RailAccountMenu.vue";
import {
  applyLocalePreference,
  normalizeLocalePreference,
  resetLocaleState,
  resolveUiLocale,
} from "../src/i18n";
import { en } from "../src/i18n/messages.en";
import { zh } from "../src/i18n/messages.zh";

function extractPlaceholders(text: string): string[] {
  const matches = text.match(/\{[a-zA-Z0-9_]+\}/g) ?? [];
  return [...new Set(matches)].sort();
}

const CJK_RE = /[\u3400-\u9fff]/;

describe("studio i18n dictionaries & helpers", () => {
  afterEach(() => {
    resetLocaleState();
    delete (window as unknown as { studio?: unknown }).studio;
    vi.clearAllMocks();
  });

  it("keeps exact key and placeholder parity between zh and en with zero stray CJK in en", () => {
    const zhKeys = Object.keys(zh).sort();
    const enKeys = Object.keys(en).sort();
    expect(enKeys).toEqual(zhKeys);

    for (const key of zhKeys as Array<keyof typeof zh>) {
      expect(extractPlaceholders(en[key]), `placeholders for ${key}`).toEqual(
        extractPlaceholders(zh[key]),
      );
      if (key === "rail.languageZh") {
        expect(en[key]).toBe("中文");
      } else {
        expect(CJK_RE.test(en[key]), `unexpected CJK in en[${key}]: ${en[key]}`).toBe(
          false,
        );
      }
    }
  });

  it("normalizes and resolves renderer and main-process locales consistently", () => {
    for (const fn of [normalizeLocalePreference, normalizeConfigLocale]) {
      expect(fn("zh")).toBe("zh");
      expect(fn("zh-CN")).toBe("zh");
      expect(fn("zh_Hans")).toBe("zh");
      expect(fn("en")).toBe("en");
      expect(fn("en-GB")).toBe("en");
      expect(fn("fr-FR")).toBe("system");
      expect(fn(undefined)).toBe("system");
    }

    expect(resolveUiLocale("zh", "en-US")).toBe("zh");
    expect(resolveUiLocale("en", "zh-CN")).toBe("en");
    expect(resolveUiLocale("system", "zh-CN")).toBe("zh");
    expect(resolveUiLocale("system", "en-US")).toBe("en");
    expect(resolveUiLocale("system", "fr-FR")).toBe("en");

    expect(resolveMainUiLocale("system", "zh-TW")).toBe("zh");
    expect(resolveMainUiLocale("system", "en-GB")).toBe("en");
    expect(resolveMainUiLocale("en", "zh-CN")).toBe("en");
    expect(resolveMainUiLocale("zh", "en-US")).toBe("zh");

    expect(mainT("zh", "menu.settings")).toBe("设置…");
    expect(mainT("en", "menu.settings")).toBe("Settings...");
    expect(mainT("en", "title.sites", { appName: "Blog Studio", count: 2, unit: "sites" })).toBe(
      "Blog Studio — 2 sites",
    );
  });

  it("persists studio locale preferences while keeping legacy files backward compatible", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "bs-i18n-prefs-"));
    try {
      const prefsPath = path.join(dir, "studio-preferences.json");
      await writeFile(prefsPath, JSON.stringify({ theme: "system" }), "utf8");
      expect(await readStudioPreferences(prefsPath)).toEqual({ theme: "system" });

      await writeStudioPreferences(prefsPath, { locale: "en" });
      expect(await readStudioPreferences(prefsPath)).toEqual({
        theme: "system",
        locale: "en",
      });

      await writeStudioPreferences(prefsPath, { locale: "zh" });
      expect(await readStudioPreferences(prefsPath)).toEqual({
        theme: "system",
        locale: "zh",
      });

      await writeFile(
        prefsPath,
        JSON.stringify({ theme: "dark", locale: "invalid-value" }),
        "utf8",
      );
      expect(await readStudioPreferences(prefsPath)).toEqual({
        theme: "dark",
        locale: "system",
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reactively switches RailAccountMenu, EditorFindBar, and PublishModal between English and Chinese", async () => {
    (window as unknown as { studio: Record<string, unknown> }).studio = {
      getInstallStatus: vi.fn().mockResolvedValue({
        version: "3.3.1",
        cli: {
          installed: true,
          isSymlink: true,
          pointsToBundled: true,
          isNewerThanBundled: false,
        },
        skill: { targets: [] },
      }),
      getAppInfo: vi.fn().mockResolvedValue({ version: "3.3.1", platform: "darwin" }),
      verifySite: vi.fn().mockResolvedValue({ ok: true, postCount: 3 }),
    };

    applyLocalePreference("en");

    const rail = mount(RailAccountMenu, {
      props: {
        config: {
          version: 1,
          activeSiteUrl: null,
          workspaceDir: "/tmp/ws",
          sites: [],
        },
        theme: "system",
        locale: "en",
        pinned: true,
        agentSettings: null,
      },
    });
    const findBar = mount(EditorFindBar, {
      props: {
        modelValue: "resnet",
        caseSensitive: false,
        total: 0,
        activeIndex: -1,
      },
    });
    const publishModal = mount(PublishModal, {
      props: {
        open: true,
        postTitle: "ResNet Notes",
        sites: [],
        selectedSiteUrls: [],
        siteBindings: [],
        currentStatus: "draft",
        currentPublishedAt: null,
        hasUnpublishedDraft: false,
        submitting: false,
        results: null,
      },
    });
    await flushPromises();

    expect(rail.text()).toContain("Language");
    expect(rail.text()).toContain("System");
    expect(rail.text()).toContain("中文");
    expect(rail.text()).toContain("English");
    expect(findBar.text()).toContain("No results");
    expect(publishModal.text()).toContain("Publish Settings");

    const zhBtn = rail
      .findAll("button")
      .find((b) => b.text().trim() === "中文");
    expect(zhBtn).toBeTruthy();
    await zhBtn!.trigger("click");
    expect(rail.emitted("set-locale")?.[0]).toEqual(["zh"]);

    applyLocalePreference("zh");
    await flushPromises();

    expect(rail.text()).toContain("界面语言");
    expect(rail.text()).toContain("跟随系统");
    expect(findBar.text()).toContain("无结果");
    expect(publishModal.text()).toContain("发布设置");

    rail.unmount();
    findBar.unmount();
    publishModal.unmount();
  });
});
