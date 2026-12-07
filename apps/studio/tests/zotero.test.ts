import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  clearPostZoteroBinding,
  dedupeBibtexEntries,
  discoverZoteroPort,
  exportZoteroCollectionBib,
  getPostZoteroBinding,
  listZoteroCollections,
  migratePostZoteroBinding,
  normalizeZoteroPort,
  readZoteroConfiguredPorts,
  setPostZoteroBinding,
  splitBibtexEntries,
} from "../electron/zotero.mjs";

const tempDirs: string[] = [];

async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mxr612-zotero-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function jsonResponse(data: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("Zotero local HTTP integration", () => {
  it("validates loopback ports strictly", () => {
    expect(normalizeZoteroPort(undefined)).toBe(23119);
    expect(normalizeZoteroPort("")).toBe(23119);
    expect(normalizeZoteroPort(23119)).toBe(23119);
    expect(normalizeZoteroPort("24119")).toBe(24119);
    expect(() => normalizeZoteroPort(0)).toThrow(/无效的 Zotero 端口/);
    expect(() => normalizeZoteroPort(70000)).toThrow(/无效的 Zotero 端口/);
    expect(() => normalizeZoteroPort("abc")).toThrow(/无效的 Zotero 端口/);
  });

  it("lists user & group hierarchical collections via Zotero 7 Local API and BBT", async () => {
    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/better-bibtex/json-rpc")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          method: string;
        };
        if (body.method === "api.ready") {
          return jsonResponse({ jsonrpc: "2.0", result: { zotero: "7.0" } });
        }
        if (body.method === "user.groups") {
          return jsonResponse({
            jsonrpc: "2.0",
            result: [
              { id: 1, name: "My Library", collections: [] },
              { id: 2, name: "HCI Lab", collections: [] },
            ],
          });
        }
      }
      if (url.includes("/api/users/0/collections?")) {
        return jsonResponse(
          [
            {
              key: "COL1",
              data: { key: "COL1", name: "HCI", parentCollection: false },
            },
            {
              key: "COL2",
              data: { key: "COL2", name: "Agents", parentCollection: "COL1" },
            },
          ],
          { "Total-Results": "2" },
        );
      }
      if (url.includes("/api/users/0/groups?")) {
        return jsonResponse([{ id: 99, data: { name: "HCI Lab" } }], {
          "Total-Results": "1",
        });
      }
      if (url.includes("/api/groups/99/collections?")) {
        return jsonResponse(
          [
            {
              key: "GCOL",
              data: { key: "GCOL", name: "Reading", parentCollection: false },
            },
          ],
          { "Total-Results": "1" },
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    const res = await listZoteroCollections({
      port: 23119,
      fetchImpl: fetchMock,
    });
    expect(res.ok).toBe(true);
    expect(res.hasBbt).toBe(true);
    expect(res.hasLocalApi).toBe(true);
    expect(res.collections.map((c) => c.path)).toEqual([
      "My Library（全部文献）",
      "My Library / HCI",
      "My Library / HCI / Agents",
      "HCI Lab（全部文献）",
      "HCI Lab / Reading",
    ]);
    expect(res.collections[1]?.bbtLibraryId).toBe(1);
    expect(res.collections[4]?.bbtLibraryId).toBe(2);
  });

  it("falls back to Better BibTeX user.groups when Local HTTP API is disabled", async () => {
    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/better-bibtex/json-rpc")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          method: string;
        };
        if (body.method === "api.ready") {
          return jsonResponse({ jsonrpc: "2.0", result: { bbt: "6.7" } });
        }
        if (body.method === "user.groups") {
          return jsonResponse({
            jsonrpc: "2.0",
            result: [
              {
                id: 1,
                name: "My Library",
                collections: [
                  {
                    key: "P1",
                    name: "Papers",
                    collections: [{ key: "C1", name: "2026" }],
                  },
                ],
              },
            ],
          });
        }
      }
      return new Response("Forbidden", { status: 403 });
    };

    const res = await listZoteroCollections({ fetchImpl: fetchMock });
    expect(res.ok).toBe(true);
    expect(res.hasBbt).toBe(true);
    expect(res.hasLocalApi).toBe(false);
    expect(res.collections.map((c) => c.path)).toEqual([
      "My Library（全部文献）",
      "My Library / Papers",
      "My Library / Papers / 2026",
    ]);
  });

  it("returns offline status quietly when Zotero is not running", async () => {
    const fetchMock: typeof fetch = async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:23119");
    };

    const emptyHome = await makeTempDir();
    const listRes = await listZoteroCollections({
      fetchImpl: fetchMock,
      homedir: emptyHome,
      platform: "darwin",
    });
    expect(listRes).toEqual({
      ok: false,
      reason: "offline",
      hasBbt: false,
      hasLocalApi: false,
      collections: [],
    });

    const exportRes = await exportZoteroCollectionBib({
      binding: {
        libraryType: "user",
        libraryId: "0",
        collectionKey: "COL1",
      },
      fetchImpl: fetchMock,
      homedir: emptyHome,
      platform: "darwin",
    });
    expect(exportRes).toEqual({ ok: false, reason: "offline" });
  });

  it("exports via BBT pull export first and falls back to paginated Zotero 7 Local API", async () => {
    const bbtFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/better-bibtex/export/collection?/1/COL1.bibtex")) {
        return new Response("@article{a2024, title={BBT}}\n", { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    };
    const bbtRes = await exportZoteroCollectionBib({
      binding: {
        libraryType: "user",
        libraryId: "0",
        collectionKey: "COL1",
        bbtLibraryId: 1,
      },
      fetchImpl: bbtFetch,
    });
    expect(bbtRes).toEqual({
      ok: true,
      port: 23119,
      bibtex: "@article{a2024, title={BBT}}\n",
      source: "bbt",
    });

    const apiFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/better-bibtex/")) {
        return new Response("<html>404</html>", { status: 404 });
      }
      if (
        url.includes(
          "/api/users/0/collections/COL1/items/top?format=bibtex&limit=100&start=0",
        )
      ) {
        return new Response("@article{first, title={One}}", {
          status: 200,
          headers: { "Total-Results": "101" },
        });
      }
      if (
        url.includes(
          "/api/users/0/collections/COL1/items/top?format=bibtex&limit=100&start=100",
        )
      ) {
        return new Response("@article{second, title={Two}}", {
          status: 200,
          headers: { "Total-Results": "101" },
        });
      }
      return new Response("Not Found", { status: 404 });
    };
    const apiRes = await exportZoteroCollectionBib({
      binding: {
        libraryType: "user",
        libraryId: "0",
        collectionKey: "COL1",
      },
      fetchImpl: apiFetch,
    });
    expect(apiRes).toEqual({
      ok: true,
      port: 23119,
      bibtex: "@article{first, title={One}}\n\n@article{second, title={Two}}",
      source: "zotero-api",
    });
  });

  it("splits and deduplicates BibTeX entries safely across nested braces and @ in fields", () => {
    const chunk1 = `
@string{acl = "ACL"}
@article{smith2024,
  title = {Email user@example.com and {Nested {Braces}}},
  author = "Smith, {Jane}",
  note = {Quotes \\"inside\\" braces}
}
`;
    const chunk2 = `
@string{acl = "ACL"}
@article{smith2024,
  title = {Duplicate should be dropped}
}
@inproceedings{lee2025,
  title = {Another Paper},
  year = {2025}
}
`;
    const parsed = splitBibtexEntries(chunk1);
    expect(parsed.declarations).toEqual(['@string{acl = "ACL"}']);
    expect(parsed.entries.map((e) => e.key)).toEqual(["smith2024"]);

    const merged = dedupeBibtexEntries([chunk1, chunk2]);
    expect(merged).toContain('@string{acl = "ACL"}');
    expect(merged).toContain("Email user@example.com");
    expect(merged).toContain("lee2025");
    expect(merged).not.toContain("Duplicate should be dropped");
  });

  it("exports items recursively from subcollections and deduplicates shared entries", async () => {
    const fetchMock: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/better-bibtex/")) {
        return new Response("Not Found", { status: 404 });
      }
      if (url.includes("/api/users/0/collections?")) {
        return jsonResponse(
          [
            {
              key: "PARENT",
              data: { key: "PARENT", name: "2023b", parentCollection: false },
              meta: { numItems: 0, numCollections: 2 },
            },
            {
              key: "CHILD_A",
              data: {
                key: "CHILD_A",
                name: "Course A",
                parentCollection: "PARENT",
              },
              meta: { numItems: 1, numCollections: 1 },
            },
            {
              key: "CHILD_EMPTY",
              data: {
                key: "CHILD_EMPTY",
                name: "Empty",
                parentCollection: "PARENT",
              },
              meta: { numItems: 0, numCollections: 0 },
            },
            {
              key: "GRAND",
              data: {
                key: "GRAND",
                name: "Week 1",
                parentCollection: "CHILD_A",
              },
              meta: { numItems: 2, numCollections: 0 },
            },
          ],
          { "Total-Results": "4" },
        );
      }
      if (url.includes("/collections/PARENT/items/top")) {
        return new Response("", {
          status: 200,
          headers: { "Total-Results": "0" },
        });
      }
      if (url.includes("/collections/CHILD_A/items/top")) {
        return new Response("@article{shared2023, title={Shared}}", {
          status: 200,
          headers: { "Total-Results": "1" },
        });
      }
      if (url.includes("/collections/GRAND/items/top")) {
        return new Response(
          "@article{shared2023, title={Shared}}\n\n@book{grand2023, title={Grand}}",
          { status: 200, headers: { "Total-Results": "2" } },
        );
      }
      if (url.includes("/collections/CHILD_EMPTY/items/top")) {
        throw new Error("Should skip empty child subcollection");
      }
      return new Response("Not Found", { status: 404 });
    };

    const res = await exportZoteroCollectionBib({
      binding: {
        libraryType: "user",
        libraryId: "0",
        collectionKey: "PARENT",
      },
      fetchImpl: fetchMock,
    });
    expect(res.ok).toBe(true);
    expect(res.source).toBe("zotero-api");
    expect(res.bibtex).toBe(
      "@article{shared2023, title={Shared}}\n\n@book{grand2023, title={Grand}}",
    );
  });

  it("reads configured Zotero port from profile prefs.js and auto-discovers live port", async () => {
    const home = await makeTempDir();
    const zoteroRoot = path.join(
      home,
      "Library",
      "Application Support",
      "Zotero",
    );
    const profileDir = path.join(zoteroRoot, "Profiles", "abc.default");
    await mkdir(profileDir, { recursive: true });
    await writeFile(
      path.join(zoteroRoot, "profiles.ini"),
      "[Profile0]\nName=default\nIsRelative=1\nPath=Profiles/abc.default\n",
      "utf8",
    );
    await writeFile(
      path.join(profileDir, "prefs.js"),
      'user_pref("extensions.zotero.httpServer.port", 24567);\n',
      "utf8",
    );

    const ports = await readZoteroConfiguredPorts({
      homedir: home,
      platform: "darwin",
    });
    expect(ports).toEqual([24567]);

    const fetchMock: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith("http://127.0.0.1:24567/")) {
        if (url.includes("/api/users/0/collections?")) {
          return jsonResponse(
            [
              {
                key: "C1",
                data: { key: "C1", name: "Found", parentCollection: false },
                meta: { numItems: 1, numCollections: 0 },
              },
            ],
            { "Total-Results": "1" },
          );
        }
        if (url.includes("/api/users/0/groups")) {
          return jsonResponse([], { "Total-Results": "0" });
        }
        if (url.includes("/collections/C1/items/top")) {
          return new Response("@article{k1, title={Discovered}}", {
            status: 200,
            headers: { "Total-Results": "1" },
          });
        }
      }
      throw new Error("ECONNREFUSED");
    };

    const discovered = await discoverZoteroPort({
      preferredPort: 23119,
      fetchImpl: fetchMock,
      homedir: home,
      platform: "darwin",
    });
    expect(discovered).toBe(24567);

    const listRes = await listZoteroCollections({
      port: 23119,
      fetchImpl: fetchMock,
      homedir: home,
      platform: "darwin",
    });
    expect(listRes.ok).toBe(true);
    expect(listRes.port).toBe(24567);
    expect(listRes.collections[1]?.itemCount).toBe(1);

    const exportRes = await exportZoteroCollectionBib({
      port: 23119,
      binding: {
        libraryType: "user",
        libraryId: "0",
        collectionKey: "C1",
      },
      fetchImpl: fetchMock,
      homedir: home,
      platform: "darwin",
    });
    expect(exportRes).toEqual({
      ok: true,
      port: 24567,
      bibtex: "@article{k1, title={Discovered}}",
      source: "zotero-api",
    });
  });

  it("persists, migrates, and clears per-post Zotero bindings with 0600 mode", async () => {
    const dir = await makeTempDir();
    const bindingsPath = path.join(dir, "zotero-bindings.json");
    const localFilePath = path.join(dir, "posts", "draft.md");
    const accountKey = "example.com_admin-123";
    const binding = {
      port: 23119,
      libraryType: "user" as const,
      libraryId: "0",
      libraryName: "My Library",
      collectionKey: "COL1",
      collectionPath: "My Library / HCI",
    };

    await setPostZoteroBinding({
      bindingsPath,
      accountKey,
      localFilePath,
      binding,
    });
    const st = await stat(bindingsPath);
    expect(st.mode & 0o777).toBe(0o600);

    expect(
      await getPostZoteroBinding({ bindingsPath, accountKey, localFilePath }),
    ).toEqual(binding);

    await migratePostZoteroBinding({
      bindingsPath,
      accountKey,
      fromLocalFilePath: localFilePath,
      toPostId: "68c2e1f4a0b1c2d3e4f50001",
    });

    expect(
      await getPostZoteroBinding({
        bindingsPath,
        accountKey,
        postId: "68c2e1f4a0b1c2d3e4f50001",
      }),
    ).toEqual(binding);
    expect(
      await getPostZoteroBinding({ bindingsPath, accountKey, localFilePath }),
    ).toBeNull();

    await clearPostZoteroBinding({
      bindingsPath,
      accountKey,
      postId: "68c2e1f4a0b1c2d3e4f50001",
    });
    expect(
      await getPostZoteroBinding({
        bindingsPath,
        accountKey,
        postId: "68c2e1f4a0b1c2d3e4f50001",
      }),
    ).toBeNull();
  });
});
