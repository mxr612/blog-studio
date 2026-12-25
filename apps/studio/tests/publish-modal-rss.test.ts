// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import PublishModal from "../src/components/PublishModal.vue";
import { localePreference } from "../src/i18n";
import type { StudioSiteEntry } from "../src/types/studio";

const blogSite: StudioSiteEntry = {
  url: "https://example.com",
  alias: "main",
  provider: "blog-studio",
  authType: "bearer",
  username: "admin",
  updatedAt: "2026-12-01T00:00:00.000Z",
  features: { posts: true, comments: true, links: true },
  detectedFeatures: { posts: true, comments: true, links: true },
};

describe("PublishModal excludeFromRss toggle", () => {
  it("shows checkbox only for public publishing and emits excludeFromRss accurately", async () => {
    localePreference.value = "zh";
    const wrapper = mount(PublishModal, {
      props: {
        open: true,
        postTitle: "Test Post",
        sites: [blogSite],
        selectedSiteUrls: [blogSite.url],
        siteBindings: [],
        currentStatus: "published",
        currentExcludeFromRss: true,
        currentPublishedAt: null,
        hasUnpublishedDraft: false,
        submitting: false,
        results: null,
      },
    });

    const rssCheckbox = wrapper.find<HTMLInputElement>(
      '.publish-rss-check input[type="checkbox"]',
    );
    expect(rssCheckbox.exists()).toBe(true);
    expect(rssCheckbox.element.checked).toBe(true);
    expect(wrapper.text()).toContain("不会推送到 RSS 订阅源");

    await wrapper.find("form").trigger("submit");
    const firstSubmit = wrapper.emitted("submit")?.[0]?.[0] as {
      status: string;
      excludeFromRss: boolean;
    };
    expect(firstSubmit).toMatchObject({
      status: "published",
      excludeFromRss: true,
    });

    // Switch to unlisted (hidden): checkbox hides and submit emits excludeFromRss: false
    const hiddenBtn = wrapper
      .findAll(".segmented button")
      .find((b) => b.text().trim() === "隐藏发布");
    expect(hiddenBtn).toBeDefined();
    await hiddenBtn!.trigger("click");
    expect(wrapper.find(".publish-rss-check").exists()).toBe(false);

    await wrapper.find("form").trigger("submit");
    const secondSubmit = wrapper.emitted("submit")?.[1]?.[0] as {
      status: string;
      excludeFromRss: boolean;
    };
    expect(secondSubmit).toMatchObject({
      status: "hidden",
      excludeFromRss: false,
    });
  });
});
