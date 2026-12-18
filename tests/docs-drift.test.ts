import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as brandExports from "../packages/cli/core/brand.mjs";
import { CLI_SCHEMA } from "../packages/cli/core/cli.mjs";
import { FALLBACK_VERSION_INFO } from "../packages/cli/core/version.mjs";
import { PROTOCOL_VERSION } from "../packages/sdk/src/protocol/headers.ts";
import { DEFAULT_CLI_VERSION_META } from "../packages/sdk/src/server/cli-bundle.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

const TRACKED_DOCS = [
  "README.md",
  "README.zh-CN.md",
  "docs/README.md",
  "docs/protocol.md",
  "docs/rebranding-checklist.md",
  "packages/cli/README.md",
  "packages/cli/skill/SKILL.md",
  "packages/sdk/README.md",
  "sdks/php/README.md",
] as const;

const MANIFEST_PATHS = [
  "apps/studio/package.json",
  "packages/cli/package.json",
  "packages/sdk/package.json",
  "sdks/php/package.json",
  "sdks/php/composer.json",
] as const;

function repoPath(...segments: string[]): string {
  return path.join(REPO_ROOT, ...segments);
}

async function readText(relPath: string): Promise<string> {
  return readFile(repoPath(relPath), "utf8");
}

async function readJson<T = Record<string, unknown>>(relPath: string): Promise<T> {
  return JSON.parse(await readText(relPath)) as T;
}

function stripFencedCodeBlocks(markdown: string): string {
  return markdown.replace(/```[\s\S]*?```/g, "");
}

function extractRelativeLinks(markdown: string): string[] {
  const withoutCode = stripFencedCodeBlocks(markdown);
  const links: string[] = [];
  const patterns = [
    /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
    /\b(?:href|src)="([^"]+)"/g,
  ];
  for (const pattern of patterns) {
    for (const match of withoutCode.matchAll(pattern)) {
      const raw = (match[1] ?? "").trim();
      if (!raw || raw.startsWith("#")) continue;
      if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(raw)) continue;
      const clean = raw.split(/[?#]/, 1)[0] ?? "";
      if (clean) links.push(clean);
    }
  }
  return links;
}

function parsePhpBlogHelperConstants(phpSource: string): {
  cliVersion: string;
  minCliVersion: string;
  protocolVersion: number;
  defaultCapabilities: string[];
} {
  const cliVersion = /public const CLI_VERSION = '([^']+)';/.exec(phpSource)?.[1];
  const minCliVersion = /public const MIN_CLI_VERSION = '([^']+)';/.exec(phpSource)?.[1];
  const protocolVersionRaw = /public const PROTOCOL_VERSION = (\d+);/.exec(phpSource)?.[1];
  const capsBlock = /public const DEFAULT_CAPABILITIES = \[([\s\S]*?)\];/.exec(phpSource)?.[1];
  if (!cliVersion || !minCliVersion || !protocolVersionRaw || !capsBlock) {
    throw new Error("Failed to parse BlogHelper constants from sdks/php/src/BlogHelper.php");
  }
  const defaultCapabilities = [...capsBlock.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
  return {
    cliVersion,
    minCliVersion,
    protocolVersion: Number(protocolVersionRaw),
    defaultCapabilities,
  };
}

describe("Documentation & protocol version anti-drift checks", () => {
  it("keeps version, protocolVersion, minCliVersion, and core capabilities synchronized across stacks", async () => {
    const versionJson = await readJson<{
      version: string;
      protocolVersion: number;
      minCliVersion: string;
      capabilities: string[];
    }>("packages/cli/core/version.json");

    for (const pkgPath of [
      "apps/studio/package.json",
      "packages/cli/package.json",
      "packages/sdk/package.json",
      "sdks/php/package.json",
    ]) {
      const pkg = await readJson<{ version: string }>(pkgPath);
      expect(pkg.version, pkgPath).toBe(versionJson.version);
    }

    expect(FALLBACK_VERSION_INFO.version).toBe(versionJson.version);
    expect(FALLBACK_VERSION_INFO.protocolVersion).toBe(versionJson.protocolVersion);
    expect(FALLBACK_VERSION_INFO.minCliVersion).toBe(versionJson.minCliVersion);

    expect(CLI_SCHEMA.version).toBe(versionJson.version);
    expect(CLI_SCHEMA.protocolVersion).toBe(versionJson.protocolVersion);
    expect(CLI_SCHEMA.minCliVersion).toBe(versionJson.minCliVersion);

    expect(PROTOCOL_VERSION).toBe(versionJson.protocolVersion);
    expect(DEFAULT_CLI_VERSION_META.version).toBe(versionJson.version);
    expect(DEFAULT_CLI_VERSION_META.protocolVersion).toBe(versionJson.protocolVersion);
    expect(DEFAULT_CLI_VERSION_META.minCliVersion).toBe(versionJson.minCliVersion);

    const phpHelper = parsePhpBlogHelperConstants(
      await readText("sdks/php/src/BlogHelper.php"),
    );
    expect(phpHelper.cliVersion).toBe(versionJson.version);
    expect(phpHelper.minCliVersion).toBe(versionJson.minCliVersion);
    expect(phpHelper.protocolVersion).toBe(versionJson.protocolVersion);

    expect(DEFAULT_CLI_VERSION_META.capabilities).toEqual(phpHelper.defaultCapabilities);
    for (const cap of DEFAULT_CLI_VERSION_META.capabilities) {
      expect(versionJson.capabilities, `version.json missing ${cap}`).toContain(cap);
    }
  });

  it("keeps protocol spec filename version-agnostic and removes stale Protocol v2 / PHP AI claims", async () => {
    const versionJson = await readJson<{
      protocolVersion: number;
      minCliVersion: string;
    }>("packages/cli/core/version.json");
    const expectedProto = String(versionJson.protocolVersion);

    expect(existsSync(repoPath("docs/protocol.md"))).toBe(true);
    const docsEntries = await readdir(repoPath("docs"));
    expect(docsEntries.filter((name) => /^protocol-v\d+\.md$/i.test(name))).toEqual([]);

    const protocolPattern = /\bprotocol[\s_-]?v(\d+)\b/gi;
    for (const relPath of [...TRACKED_DOCS, ...MANIFEST_PATHS]) {
      const content = await readText(relPath);
      const matches = [...content.matchAll(protocolPattern)];
      for (const match of matches) {
        expect(match[1], `stale protocol mention "${match[0]}" in ${relPath}`).toBe(
          expectedProto,
        );
      }
    }

    for (const match of CLI_SCHEMA.description.matchAll(protocolPattern)) {
      expect(match[1], `stale protocol mention "${match[0]}" in CLI_SCHEMA.description`).toBe(
        expectedProto,
      );
    }

    for (const pkgPath of ["packages/sdk/package.json", "sdks/php/package.json"]) {
      const pkg = await readJson<{ keywords?: string[] }>(pkgPath);
      expect(pkg.keywords, pkgPath).toContain(`protocol-v${expectedProto}`);
    }

    const composerJson = await readJson<{
      description?: string;
      suggest?: Record<string, string>;
    }>("sdks/php/composer.json");
    const phpPkgJson = await readJson<{ description?: string }>("sdks/php/package.json");
    expect(composerJson.description ?? "").not.toMatch(/AI enrichment/i);
    expect(phpPkgJson.description ?? "").not.toMatch(/AI enrichment/i);
    expect(composerJson.suggest?.["ext-curl"]).toBeUndefined();

    const protocolSpec = await readText("docs/protocol.md");
    expect(protocolSpec).toContain(`\`X-Blog-Studio-Protocol-Version\` (\`${expectedProto}\`)`);
    expect(protocolSpec).toContain(
      `\`X-Blog-Studio-Min-Cli-Version\` (\`${versionJson.minCliVersion}\`)`,
    );
  });

  it("keeps relative links valid across docs and rebranding checklist paths/constants accurate", async () => {
    for (const relPath of TRACKED_DOCS) {
      const content = await readText(relPath);
      const docDir = path.dirname(repoPath(relPath));
      for (const target of extractRelativeLinks(content)) {
        const resolved = path.resolve(docDir, target);
        expect(existsSync(resolved), `broken link "${target}" in ${relPath}`).toBe(true);
      }
    }

    const checklist = await readText("docs/rebranding-checklist.md");
    const pathMatches = checklist.matchAll(/`((?:apps|packages|sdks|docs|tests)\/[^`*\s]+)`/g);
    for (const match of pathMatches) {
      const raw = match[1]!;
      const candidate = raw.split("#", 1)[0]!;
      expect(
        existsSync(repoPath(candidate)),
        `missing checklist path "${raw}" in docs/rebranding-checklist.md`,
      ).toBe(true);
    }

    const brandSection = /`packages\/cli\/core\/brand\.mjs`[\s\S]*?(?=\n2\.\s)/.exec(
      checklist,
    )?.[0];
    expect(brandSection, "brand.mjs section missing in docs/rebranding-checklist.md").toBeTruthy();
    const exportedNames = new Set(Object.keys(brandExports));
    for (const match of brandSection!.matchAll(/`([A-Z][A-Z0-9_]+)`/g)) {
      const symbol = match[1]!;
      expect(
        exportedNames.has(symbol),
        `brand.mjs constant "${symbol}" listed in docs/rebranding-checklist.md is not exported`,
      ).toBe(true);
    }
  });

  it("keeps SDK README, CLI README, and CLI_SCHEMA aligned with code contracts", async () => {
    const sdkPkg = await readJson<{ engines?: { node?: string } }>("packages/sdk/package.json");
    const sdkReadme = await readText("packages/sdk/README.md");
    const nodeMatch = /Node\s*>=\s*([0-9]+\.[0-9]+\.[0-9]+)/.exec(sdkReadme);
    expect(nodeMatch?.[1], "Node engine version missing in packages/sdk/README.md").toBeTruthy();
    expect(`>=${nodeMatch![1]}`).toBe(sdkPkg.engines?.node);

    const quickstart = sdkReadme.split("## Quickstart")[1] ?? "";
    expect(quickstart).not.toMatch(/\badminUsername\b/);
    expect(quickstart).not.toMatch(/\badminPassword\b/);
    expect(quickstart).toContain("username:");
    expect(quickstart).toContain("password:");

    const cliPkg = await readJson<{ exports?: Record<string, unknown> }>("packages/cli/package.json");
    const cliReadme = await readText("packages/cli/README.md");
    const exportKeys = new Set(Object.keys(cliPkg.exports ?? {}));
    for (const match of cliReadme.matchAll(/@mxr612\/blog-cli\/([A-Za-z0-9._/-]+)/g)) {
      const subpath = `./${match[1]!}`;
      expect(
        exportKeys.has(subpath),
        `subpath "${subpath}" referenced in packages/cli/README.md is missing from packages/cli/package.json#exports`,
      ).toBe(true);
    }

    const cliSource = await readText("packages/cli/core/cli.mjs");
    const extractFlagSet = (name: string): Set<string> => {
      const block = new RegExp(`const ${name} = new Set\\(\\[([\\s\\S]*?)\\]\\);`).exec(
        cliSource,
      )?.[1];
      if (!block) throw new Error(`Failed to find ${name} in packages/cli/core/cli.mjs`);
      return new Set([...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]!));
    };
    const boolFlags = extractFlagSet("BOOLEAN_FLAGS");
    const valueFlags = extractFlagSet("VALUE_FLAGS");

    for (const [cmd, def] of Object.entries(CLI_SCHEMA.commands)) {
      for (const opt of def.options ?? []) {
        const name = opt.replace(/^--?/, "");
        const supported = boolFlags.has(name) || valueFlags.has(name) || name === "body";
        expect(supported, `CLI_SCHEMA option "${opt}" on "${cmd}" is not in flag sets`).toBe(true);
      }
    }

    for (const cmd of ["create", "update", "publish", "push"] as const) {
      const options = CLI_SCHEMA.commands[cmd].options ?? [];
      for (const flag of ["--author", "--theme", "--cover", "--source-url"]) {
        expect(options, `CLI_SCHEMA.commands.${cmd}.options missing ${flag}`).toContain(flag);
      }
    }

    const endpointPaths = CLI_SCHEMA.httpApi.endpoints.map((entry) => entry.path);
    expect(endpointPaths).toContain("/api/admin/posts/:id/translations");
    expect(endpointPaths).not.toContain("/api/admin/posts/:id/summary");
    expect(endpointPaths).not.toContain("/api/admin/posts/:id/translate");
  });

  it("keeps relative repo link parity between README.md and README.zh-CN.md", async () => {
    const normalize = (links: string[]): string[] =>
      [
        ...new Set(
          links
            .filter((link) => link !== "./README.md" && link !== "./README.zh-CN.md")
            .map((link) => link.replace(/-zh\.png$/, ".png")),
        ),
      ].sort();

    const enLinks = normalize(extractRelativeLinks(await readText("README.md")));
    const zhLinks = normalize(extractRelativeLinks(await readText("README.zh-CN.md")));
    expect(zhLinks).toEqual(enLinks);
  });
});
