# Blog Studio

Open-source monorepo extracting a local-first **Desktop Studio + CLI + AI Agent Skill** and full-stack **Protocol v2 SDKs** for TypeScript/Vue/Nuxt and zero-Node PHP websites.

> **Placeholder Brand Notice**: This repository uses `Blog Studio` (`@blog-studio/*`, `blog-studio/php-sdk`, `BlogStudio\Blog`) as a neutral placeholder identity while preserving backward compatibility with legacy `X-Mxr612-*` headers and `NUXT_ADMIN_*` environment variables. See [`docs/rebranding-checklist.md`](./docs/rebranding-checklist.md) when adopting a final public brand name.

## Architecture

```text
+---------------------------------------------------------------+
|  apps/studio                                                  |
|  Electron + Vue 3 + Milkdown Crepe Desktop App                |
|  + CLI (`blog-studio`) + Agent Skill (`SKILL.md`)             |
+-------------------------------+-------------------------------+
                                |
                    Blog Studio Protocol v2
         (Bearer / Cookie Auth, Staged Drafts, Deferred Slugs,
          PoW Comments, Spam Rules, Links CRUD, Site Features)
                                |
        +-----------------------+-----------------------+
        v                                               v
+-------------------------------+       +-------------------------------+
|  JS / TS / Vue / Nuxt Stack   |       |  Zero-Node PHP Stack          |
|  - @blog-studio/protocol      |       |  - blog-studio/php-sdk        |
|  - @blog-studio/server        |       |    (BlogApiRouter, BlogStore, |
|    (SqliteBlogStore / Memory) |       |     Markdown + BibTeX + PoW,  |
|  - @blog-studio/vue           |       |     BlogViewHelper + JS)      |
|  - @blog-studio/nuxt          |       +-------------------------------+
+-------------------------------+
```

## Workspace Layout

| Package / App | Path | Purpose |
| --- | --- | --- |
| Studio App & CLI | [`apps/studio`](./apps/studio/package.json) | Electron writing studio, CLI (`bin/blog-studio.mjs`), loopback bridge, bundled `skill/SKILL.md` |
| Protocol Client | [`packages/protocol`](./packages/protocol/package.json) | Shared Protocol v2 types, Base58 ObjectId codec, SHA-256 PoW solver, typed public client |
| Server SDK | [`packages/server`](./packages/server/package.json) | Framework-agnostic Web Standard + Node HTTP router, `SqliteBlogStore` (`node:sqlite`), `MemoryBlogStore`, Markdown/BibTeX/KaTeX/sanitize, OpenAI-compatible AI enrichment, RSS |
| Vue 3 UI SDK | [`packages/vue`](./packages/vue/package.json) | Composables + `BlogArticleContent`, `BlogCommentSection` (with PoW solver), `BlogImageLightbox`, `BlogLocalDateTime`, Mermaid & prose CSS |
| Nuxt Adapter | [`packages/nuxt`](./packages/nuxt/package.json) | H3 event handler adapter + Nuxt config helpers |
| PHP SDK | [`sdks/php`](./sdks/php/composer.json) | Standalone PHP 8.2+ router, SQLite store, pure-PHP GFM/Math/Mermaid/BibTeX engine, PoW comments, friend links CRUD, view helpers & vanilla JS enhancement |
| Cross-Stack Suite | [`tests/conformance.test.ts`](./tests/conformance.test.ts) | Live interoperability tests driving Studio CLI client + public SDK against Node SQLite and live `php -S` backends |

## Quickstart

### Development & Tests (JS + PHP)

```bash
pnpm install
composer --working-dir=sdks/php install

pnpm build
pnpm typecheck
pnpm test
pnpm test:php
```

### Run Desktop Studio

```bash
pnpm studio:start
```

### Install CLI & Agent Skill Locally

```bash
pnpm --filter @blog-studio/studio setup
```

### Documentation

- [Blog Studio Protocol v2 Specification](./docs/protocol-v2.md)
- [Rebranding Checklist](./docs/rebranding-checklist.md)
- [PHP SDK Guide](./sdks/php/README.md)

## License

[MIT](./LICENSE)
