import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  createBlogServer,
  MemoryBlogStore,
  resolveNuxtBlogOptions,
  toH3BlogHandler,
} from "../src/nuxt/index.js";

function runMockH3(
  handler: ReturnType<typeof toH3BlogHandler>,
  opts: {
    method?: string;
    url: string;
    headers?: Record<string, string>;
    body?: Buffer | string;
    remoteAddress?: string;
  },
): Promise<{
  statusCode: number;
  headers: Record<string, string | string[]>;
  body: Buffer;
}> {
  return new Promise((resolve, reject) => {
    const reqStream = Readable.from(
      opts.body ? [Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(opts.body)] : [],
    ) as unknown as IncomingMessage;
    reqStream.method = opts.method ?? "GET";
    reqStream.url = opts.url;
    reqStream.headers = { host: "example.com", ...(opts.headers ?? {}) };
    (reqStream as unknown as { socket: { remoteAddress: string } }).socket = {
      remoteAddress: opts.remoteAddress ?? "127.0.0.1",
    };

    const headers: Record<string, string | string[]> = {};
    const chunks: Buffer[] = [];
    const res = {
      statusCode: 200,
      setHeader(key: string, value: string | string[]) {
        headers[key.toLowerCase()] = value;
      },
      end(chunk?: Buffer | string) {
        if (chunk) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        resolve({
          statusCode: res.statusCode,
          headers,
          body: Buffer.concat(chunks),
        });
      },
    } as unknown as ServerResponse;

    handler({ node: { req: reqStream, res } }).catch(reject);
  });
}

describe("@mxr612/blog-sdk/nuxt", () => {
  it("maps Nuxt runtimeConfig to BlogServerOptions and serves H3 events", async () => {
    const store = new MemoryBlogStore();
    const opts = resolveNuxtBlogOptions(
      {
        adminUsername: "editor",
        adminPassword: "pw-123",
        sessionSecret: "0123456789abcdef0123456789abcdef",
        adminApiToken: "tok-nuxt",
        featureLinks: "false",
        aiApiKey: "sk-key",
        aiModel: "gpt-4o-mini",
        commentPowMaxNumber: "2500",
      },
      { store },
    );

    expect(opts.features).toEqual({
      posts: true,
      comments: true,
      links: false,
    });
    expect(opts.pow).toEqual({ maxNumber: 2500, ttlMs: undefined });
    expect(opts.ai?.model).toBe("gpt-4o-mini");

    const server = createBlogServer(opts);
    const handler = toH3BlogHandler(server);

    const loginRes = await runMockH3(handler, {
      method: "POST",
      url: "/api/admin/login",
      body: JSON.stringify({ username: "editor", password: "pw-123" }),
      headers: { "content-type": "application/json" },
    });
    expect(loginRes.statusCode).toBe(200);
    expect(String(loginRes.headers["set-cookie"])).toContain("admin_session=");

    const disabledLinks = await runMockH3(handler, {
      method: "GET",
      url: "/api/admin/links",
      headers: { authorization: "Bearer tok-nuxt" },
    });
    expect(disabledLinks.statusCode).toBe(404);
    expect(JSON.parse(disabledLinks.body.toString("utf8")).data.code).toBe(
      "FEATURE_DISABLED",
    );
  });
});
