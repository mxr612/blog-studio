import { describe, expect, it } from "vitest";
import {
  normalizeExternalHttpUrl,
  WECHAT_DEV_PLATFORM_URL,
  WECHAT_MP_CONSOLE_URL,
} from "../src/utils/external-links";

describe("external-links", () => {
  it("exports expected official WeChat URLs", () => {
    expect(normalizeExternalHttpUrl(WECHAT_MP_CONSOLE_URL)).toBe(
      "https://mp.weixin.qq.com/",
    );
    expect(normalizeExternalHttpUrl(WECHAT_DEV_PLATFORM_URL)).toBe(
      "https://developers.weixin.qq.com/platform",
    );
  });

  it("normalizes and validates explicit HTTP(S) URLs", () => {
    expect(normalizeExternalHttpUrl("  https://relay.example.com/hook  ")).toBe(
      "https://relay.example.com/hook",
    );
    expect(normalizeExternalHttpUrl("http://127.0.0.1:3000/admin")).toBe(
      "http://127.0.0.1:3000/admin",
    );
    expect(normalizeExternalHttpUrl("https://blog.example.com")).toBe(
      "https://blog.example.com/",
    );
  });

  it("rejects non-HTTP(S) schemes, empty inputs, and internal whitespace", () => {
    expect(normalizeExternalHttpUrl("")).toBe("");
    expect(normalizeExternalHttpUrl("   ")).toBe("");
    expect(normalizeExternalHttpUrl("https://example.com/with space")).toBe("");
    expect(normalizeExternalHttpUrl("javascript:alert(1)")).toBe("");
    expect(normalizeExternalHttpUrl("file:///etc/passwd")).toBe("");
    expect(normalizeExternalHttpUrl("wechat://wx123456")).toBe("");
    expect(normalizeExternalHttpUrl("data:text/html,hi")).toBe("");
  });

  it("handles allowImplicitHttps for hostnames and localhost without accepting plain words", () => {
    expect(normalizeExternalHttpUrl("blog.example.com")).toBe("");
    expect(
      normalizeExternalHttpUrl("blog.example.com", {
        allowImplicitHttps: true,
      }),
    ).toBe("https://blog.example.com/");
    expect(
      normalizeExternalHttpUrl("localhost:3000", {
        allowImplicitHttps: true,
      }),
    ).toBe("https://localhost:3000/");
    expect(
      normalizeExternalHttpUrl("not-a-host", {
        allowImplicitHttps: true,
      }),
    ).toBe("");
    expect(
      normalizeExternalHttpUrl("javascript:alert(1)", {
        allowImplicitHttps: true,
      }),
    ).toBe("");
  });
});
