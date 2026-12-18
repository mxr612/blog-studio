# Documentation Map

This page defines where each kind of documentation lives and which file owns each fact, so prose, package metadata, and runtime code stay aligned.

## Single Source of Truth (SSOT)

| Fact | Authoritative File | Synced Consumers |
| --- | --- | --- |
| Package version, `protocolVersion`, `minCliVersion`, capabilities | [`packages/cli/core/version.json`](../packages/cli/core/version.json) | All package manifests, `packages/cli/core/version.mjs`, `packages/sdk/src/protocol/headers.ts`, `packages/sdk/src/server/cli-bundle.ts`, `sdks/php/src/BlogHelper.php` |
| HTTP wire contract & compatibility headers | [`docs/protocol.md`](./protocol.md) | `@mxr612/blog-sdk/server`, `mxr612/blog-php-sdk`, `@mxr612/blog-cli`, `apps/studio` |
| Brand tokens, header prefixes & legacy aliases | [`packages/cli/core/brand.mjs`](../packages/cli/core/brand.mjs) | CLI, Studio, [`docs/rebranding-checklist.md`](./rebranding-checklist.md) |
| CLI commands, flags, exit codes & HTTP schema | [`packages/cli/core/cli.mjs`](../packages/cli/core/cli.mjs) (`CLI_SCHEMA`) | `blog-studio schema`, [`packages/cli/skill/SKILL.md`](../packages/cli/skill/SKILL.md), [`packages/cli/README.md`](../packages/cli/README.md) |

## Repository Docs & Boundaries

| Document | Audience & Scope | Avoid Duplicating |
| --- | --- | --- |
| [`README.md`](../README.md) | English landing page: overview, features, install, quick links | Do not copy endpoint tables or hardcode patch release tags |
| [`README.zh-CN.md`](../README.zh-CN.md) | Simplified Chinese mirror of `README.md` | Keep links and feature claims aligned with `README.md` |
| [`docs/protocol.md`](./protocol.md) | Normative Protocol v3 wire specification (version-agnostic filename) | Single place for routes, auth, headers, and error shapes |
| [`docs/rebranding-checklist.md`](./rebranding-checklist.md) | Exact files and constants to update when rebranding | Reference actual exported constants only |
| [`packages/cli/README.md`](../packages/cli/README.md) | `@mxr612/blog-cli` install and programmatic entry points | Link to `docs/protocol.md` and `SKILL.md` for full contracts |
| [`packages/cli/skill/SKILL.md`](../packages/cli/skill/SKILL.md) | Bundled AI agent skill installed by `blog-studio skill install` | Keep command examples aligned with `CLI_SCHEMA` and flag parser |
| [`packages/sdk/README.md`](../packages/sdk/README.md) | `@mxr612/blog-sdk` install, entry points, and quickstart | Link to `docs/protocol.md` instead of restating endpoints |
| [`sdks/php/README.md`](../sdks/php/README.md) | `mxr612/blog-php-sdk` install, classes, and quickstart | Link to `docs/protocol.md` instead of restating endpoints |

## Anti-Drift Rules

1. **Keep the protocol filename version-agnostic**: always edit [`docs/protocol.md`](./protocol.md) rather than creating `protocol-vN.md` copies that break links on major bumps.
2. **Avoid volatile release versions in prose**: use `v<version>` or `3.x.y` in docs and examples instead of pinning patch releases that go stale on every tag.
3. **Link instead of restating**: SDK READMEs cover installation and API quickstarts and link to [`docs/protocol.md`](./protocol.md) for wire-level behavior.
4. **Update localized copies together**: edit `README.md` and `README.zh-CN.md` in the same change, and run `blog-studio skill install` when updating [`packages/cli/skill/SKILL.md`](../packages/cli/skill/SKILL.md).
5. **Run the automated drift guard**: [`tests/docs-drift.test.ts`](../tests/docs-drift.test.ts) runs as part of `pnpm test` (and in CI & Release workflows) to check version/capability sync, protocol version references, relative links, checklist paths/constants, SDK README contracts, `CLI_SCHEMA` options, and bilingual README link parity.
