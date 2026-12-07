// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { defineComponent } from "vue";
import {
  createPublicBlogClient,
  sha256Hex,
  type PublicComment,
} from "@blog-studio/protocol";
import {
  BlogArticleContent,
  BlogCommentSection,
  BlogImageLightbox,
  BlogLocalDateTime,
  provideBlogClient,
  useBlogPost,
  useBlogPosts,
  ZH_COMMENT_LABELS,
} from "../src/index.js";

describe("@blog-studio/vue", () => {
  it("renders BlogLocalDateTime with ISO datetime attribute", () => {
    const wrapper = mount(BlogLocalDateTime, {
      props: { value: "2026-12-05T14:30:00.000Z", locale: "en-US" },
    });
    const time = wrapper.find("time");
    expect(time.attributes("datetime")).toBe("2026-12-05T14:30:00.000Z");
    expect(time.text()).toContain("2026");
  });

  it("opens and closes BlogImageLightbox when clicking a markdown image", async () => {
    const Host = defineComponent({
      components: { BlogImageLightbox },
      template: `
        <div>
          <div class="markdown"><img src="https://example.com/pic.png" alt="Demo pic" /></div>
          <BlogImageLightbox />
        </div>
      `,
    });
    const wrapper = mount(Host, { attachTo: document.body });
    const img = wrapper.find(".markdown img");
    await img.trigger("click");
    const modalImg = document.body.querySelector(".image-lightbox-img");
    expect(modalImg).not.toBeNull();
    expect(modalImg?.getAttribute("src")).toBe("https://example.com/pic.png");

    await wrapper.find(".markdown").trigger("keydown", { key: "Escape" });
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flushPromises();
    expect(document.body.querySelector(".image-lightbox-img")).toBeNull();
    wrapper.unmount();
  });

  it("shows citation popover on hover and highlights reference on click", async () => {
    const html = `
      <p>Claim <span class="citation" id="cite-1" data-cite-keys="smith2024"><a class="citation-link" href="#ref-smith2024" data-cite-key="smith2024">(Smith, 2024)</a></span>.</p>
      <section class="references">
        <ol class="references-list">
          <li id="ref-smith2024" class="reference-item" data-cite-key="smith2024">
            <div class="reference-body">Smith, A. (2024). Agent Systems.</div>
          </li>
        </ol>
      </section>
    `;
    const wrapper = mount(BlogArticleContent, {
      props: { html, lightbox: false },
      attachTo: document.body,
    });
    const link = wrapper.find("a.citation-link");
    await link.trigger("mouseover");
    await flushPromises();
    expect(wrapper.find(".citation-popover").exists()).toBe(true);
    expect(wrapper.find(".citation-popover-body").text()).toContain(
      "Agent Systems",
    );

    await link.trigger("click");
    expect(
      wrapper.find("#ref-smith2024").classes("is-citation-target"),
    ).toBe(true);
    wrapper.unmount();
  });

  it("renders threaded comments and submits PoW-verified comments", async () => {
    const storedComments: PublicComment[] = [
      {
        id: "c1",
        author: "Alice",
        url: "https://alice.dev",
        body: "First!",
        createdAt: "2026-12-01T10:00:00.000Z",
        parentId: null,
      },
      {
        id: "c2",
        author: "Admin",
        url: null,
        body: "Welcome!",
        createdAt: "2026-12-01T11:00:00.000Z",
        parentId: "c1",
      },
    ];

    const salt = "feedface12345678";
    const secretNum = 11;
    const challengeHash = sha256Hex(`${salt}:${secretNum}`);

    const client = createPublicBlogClient({
      baseUrl: "https://blog.example.com",
      fetch: vi.fn(async (input, init) => {
        const url = new URL(String(input));
        if (
          url.pathname === "/api/posts/demo-post/comments" &&
          (!init?.method || init.method === "GET")
        ) {
          return new Response(JSON.stringify(storedComments), { status: 200 });
        }
        if (url.pathname === "/api/comments/challenge") {
          return new Response(
            JSON.stringify({
              algorithm: "SHA-256",
              challenge: challengeHash,
              salt,
              maxNumber: 100,
              expiresAt: Date.now() + 60_000,
              signature: "a".repeat(64),
            }),
            { status: 200 },
          );
        }
        if (
          url.pathname === "/api/posts/demo-post/comments" &&
          init?.method === "POST"
        ) {
          const payload = JSON.parse(String(init.body));
          expect(payload.pow.number).toBe(secretNum);
          storedComments.push({
            id: "c3",
            author: payload.author,
            url: payload.url ?? null,
            body: payload.body,
            createdAt: "2026-12-02T00:00:00.000Z",
            parentId: null,
          });
          return new Response(
            JSON.stringify({ ok: true, status: "pending" }),
            { status: 200 },
          );
        }
        return new Response("{}", { status: 404 });
      }),
    });

    const wrapper = mount(BlogCommentSection, {
      props: {
        slug: "demo-post",
        client,
        labels: ZH_COMMENT_LABELS,
      },
    });
    await flushPromises();
    expect(wrapper.findAll(".blog-comment")).toHaveLength(1);
    expect(wrapper.findAll(".blog-comment-reply")).toHaveLength(1);
    expect(wrapper.find(".blog-comments-count").text()).toBe("2");

    await wrapper.find('input[name="author"]').setValue("Bob");
    await wrapper.find('textarea[name="body"]').setValue("Nice post!");
    await wrapper.find("form.blog-comment-form").trigger("submit");
    await flushPromises();

    expect(wrapper.emitted("submitted")).toHaveLength(1);
    expect(wrapper.find(".blog-comments-count").text()).toBe("3");
    expect(wrapper.find(".blog-comment-status").text()).toBe(
      ZH_COMMENT_LABELS.submitted,
    );
  });

  it("provides useBlogPosts and useBlogPost composables via provideBlogClient", async () => {
    const id = "6753f0a1b2c3d4e5f6071829";
    const client = createPublicBlogClient({
      baseUrl: "https://blog.example.com",
      fetch: async (input) => {
        const url = new URL(String(input));
        if (url.pathname === "/api/posts") {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id,
                  slug: "hello-123",
                  title: "Hello",
                  summary: "Sum",
                  body: "Raw",
                  status: "published",
                  tags: ["vue"],
                  publishedAt: "2026-12-01T00:00:00.000Z",
                  updatedAt: "2026-12-01T00:00:00.000Z",
                },
              ],
              page: 1,
              pageSize: 10,
              pageCount: 1,
              label: "26/12",
              pages: [{ page: 1, label: "26/12" }],
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            id,
            slug: "hello-123",
            title: "Hello",
            summary: "Sum",
            body: "<p>Rendered</p>",
            status: "hidden",
            tags: ["vue"],
            publishedAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
          }),
          { status: 200 },
        );
      },
    });

    let postsState!: ReturnType<typeof useBlogPosts>;
    let postState!: ReturnType<typeof useBlogPost>;

    const Child = defineComponent({
      setup() {
        postsState = useBlogPosts({ page: 1, locale: "en" });
        postState = useBlogPost("hello-123");
        return () => null;
      },
    });
    const Parent = defineComponent({
      components: { Child },
      setup() {
        provideBlogClient(client);
      },
      template: "<Child />",
    });

    mount(Parent);
    await flushPromises();
    expect(postsState.items.value).toHaveLength(1);
    expect(postState.post.value?.title).toBe("Hello");
    expect(postState.isNoindex.value).toBe(true);
    expect(postState.isCanonical.value).toBe(false);
  });
});
