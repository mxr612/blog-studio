# Blog Studio

Open-source monorepo extracting a local-first **Desktop Studio + CLI + AI Agent Skill** and storage-agnostic, renderer-agnostic **Protocol v2 SDKs** for TypeScript and zero-Node PHP websites.

> **Package Distribution**: Published under the `@mxr612/*` npm scope (`@mxr612/blog-sdk`, `@mxr612/blog-cli`, `@mxr612/blog-php-sdk`) and Composer (`mxr612/blog-php-sdk`), while keeping `Blog Studio` / `BlogStudio\Blog` branding and backward compatibility with legacy `X-Mxr612-*` headers and `NUXT_ADMIN_*` environment variables. See [`docs/rebranding-checklist.md`](./docs/rebranding-checklist.md) for customizing brand strings.

## Architecture

```text
+---------------------------------------------------------------+
|  apps/studio (Desktop)  +  packages/cli (@mxr612/blog-cli)    |
|  Electron + Vue 3 + Milkdown Crepe Desktop App                |
|  + zero-dependency CLI (`blog-studio`) + Agent Skill (`SKILL.md`) |
+-------------------------------+-------------------------------+
                                |
                    Blog Studio Protocol v2
         (Bearer / Cookie Auth, Staged Drafts, Deferred Slugs,
          Frontmatter Citations, Spam Rules, Links CRUD)
                                |
        +-----------------------+-----------------------+
        v                                               v
+-------------------------------+       +-------------------------------+
|  TypeScript / Node SDK        |       |  Zero-Node PHP SDK            |
|  - @mxr612/blog-sdk           |       |  - mxr612/blog-php-sdk        |
|    (., ./protocol, ./citations|       |    (BlogApiRouter, Storage/   |
|     ./server)                 |       |     Upload Interfaces, AI,    |
|                               |       |     BibtexCitations,          |
|                               |       |     assets/citations.js)      |
+-------------------------------+       +-------------------------------+
```

## Workspace Layout

| Package / App | Path | Purpose |
| --- | --- | --- |
| Desktop Studio App | [`apps/studio`](./apps/studio/package.json) | Electron + Vue 3 + Milkdown writing studio |
| CLI & Agent Skill | [`packages/cli`](./packages/cli/package.json) | Zero-dependency `@mxr612/blog-cli` (`bin/blog-studio.mjs`, `core/*`, loopback bridge, `skill/SKILL.md`) |
| TypeScript SDK | [`packages/sdk`](./packages/sdk/package.json) | `@mxr612/blog-sdk`: `.`/`./protocol` (Protocol v2 types, citation frontmatter codec, ObjectId URLs, public client, draft compare), `./citations` (BibTeX/CSL codec & renderer with host `renderMarkdown` callback), `./server` (storage-agnostic Web/Node router `createBlogServer`, AI enrichment, spam/moderation, CLI bundle helper) |
| PHP SDK | [`sdks/php`](./sdks/php/composer.json) | `mxr612/blog-php-sdk` / `@mxr612/blog-php-sdk` (Composer & npm): standalone PHP 8.2+ storage-agnostic router, `BlogStorageInterface` & `BlogUploadStorageInterface`/`BlogUploadReaderInterface`, citation frontmatter codec & BibTeX/CSL engine (taking host `renderMarkdown`), AI enrichment & `assets/citations.js` |
| Cross-Stack Suite | [`tests/conformance.test.ts`](./tests/conformance.test.ts) | Live interoperability tests driving `@mxr612/blog-cli` + `@mxr612/blog-sdk` against Node in-memory fixtures and live zero-PDO `php -S` backends |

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
pnpm --filter @mxr612/blog-studio setup
# or directly via npx / global npm install:
npx -p @mxr612/blog-cli blog-studio skill install
```

### Release & Publishing (CI/CD)

Pushing a version tag matching `v<version>` (or triggering the **Release** workflow manually via GitHub Actions) runs full JS/TS/PHP checks and then:

1. **Publishes npm packages** (`@mxr612/blog-sdk`, `@mxr612/blog-cli`, `@mxr612/blog-php-sdk`) with provenance using npm Trusted Publishing OIDC (or `NPM_TOKEN` repository secret if configured), skipping versions already live on npmjs.org.
2. **Builds cross-platform Desktop Studio installers** via `electron-builder` on `macos-15` (`arm64` + `x64` `.dmg`/`.zip`), `windows-latest` (`x64` NSIS + portable `.exe`), and `ubuntu-latest` (`x64` + `arm64` `.AppImage`/`.deb`). When `CSC_LINK` / `CSC_KEY_PASSWORD` secrets are not set, unsigned macOS builds are ad-hoc signed via [`apps/studio/scripts/after-pack.mjs`](./apps/studio/scripts/after-pack.mjs) (`codesign --verify --deep --strict`).
3. **Publishes GitHub Release assets** with `SHA256SUMS.txt` attached to tag `v<version>`.

> **macOS note for unsigned builds**: Because GitHub Releases without Apple Developer ID certificates are not notarized by Apple, macOS Gatekeeper may quarantine browser-downloaded `.dmg`/`.zip` files. After dragging **Blog Studio.app** to `/Applications`, clear the quarantine attribute once with:
>
> ```bash
> xattr -cr "/Applications/Blog Studio.app"
> ```

```bash
git tag v2.0.0
git push origin v2.0.0
```

### Documentation

- [Blog Studio Protocol v2 Specification](./docs/protocol-v2.md)
- [Rebranding Checklist](./docs/rebranding-checklist.md)
- [PHP SDK Guide](./sdks/php/README.md)

## License

[MIT](./LICENSE)
