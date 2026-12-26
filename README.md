<div align="center">
  <img src="./apps/studio/build/icon.png" alt="Blog Studio icon" width="72" height="72" />
  <h1>Blog Studio</h1>
  <p><strong>Write in the same draft as your AI agent — and publish to your own blogs and WeChat Official Accounts from one local-first desktop app.</strong></p>
  <p>
    <a href="https://github.com/mxr612/blog-studio/releases/latest">Download Desktop App</a> ·
    <a href="https://www.mxr612.io/en/works/blog-studio">Showcase</a> ·
    <a href="https://www.npmjs.com/package/@mxr612/blog-cli">CLI on npm</a> ·
    <a href="./docs/protocol.md">Protocol v3 Spec</a>
  </p>
  <p><strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a></p>
  <p><a href="./LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License: MITNC-1.0" /></a></p>
</div>

![Blog Studio workspace with Milkdown WYSIWYG editor, KaTeX math, BibTeX citations, and anchored margin AI agent proposal](./docs/images/studio-workspace.png)

## Who It's For

Blog Studio is built for independent bloggers, technical writers, and researchers who draft in Markdown alongside AI agents and want a calm desktop editor instead of browser CMS forms. It fits writers who run their own sites (TypeScript/Node or PHP) or publish to WeChat Official Accounts, and who want plain local files, clean citations, and control over what goes live.

## What You Can Do With It

### Write alongside your AI agent in the same open draft

Blog Studio gives you two ways to work with an agent on the exact draft you have open:

- **Built-in margin agent** — Select a passage (or open a document-wide thread) in the right margin, pick a model and thinking level (Anthropic, OpenAI, Google, DeepSeek, OpenAI-compatible endpoints, or your local Pi config), attach images or files, and accept or reject inline edit and BibTeX proposals right beside your prose.
- **External CLI agents via Studio Bridge** — Any agent that can run shell commands (Claude Code, Codex, OpenCode, Pi, and similar tools) can install `@mxr612/blog-cli` and its bundled `SKILL.md`, inspect your active draft, and patch it in place through minimal ProseMirror updates without overwriting edits you just typed:

```bash
blog-studio studio patch \
  --target "The main bottleneck is not overfitting, and we still need a tighter explanation here." \
  --replacement "Instead, it is degradation: extra layers struggle to approximate an identity mapping, while residual shortcuts make optimization far easier [@he2016]." \
  --bib-file ./he2016.bib --bib-upsert --json
```

### Academic & technical Markdown without lock-in

- Write in a Milkdown Crepe WYSIWYG editor with an instant Markdown source toggle, document outline, and `Cmd+F` find bar.
- Render KaTeX math, Mermaid diagrams, and copy selections as rich HTML with rendered formulas, diagrams, and citations preserved.
- Cite with Pandoc syntax (`[@he2016]`, `[@a; @b, p. 12]`, `[-@key]`) formatted in APA, IEEE, GB/T 7714, or Chicago, and sync collections directly from local Zotero.
- Tree-shaken BibTeX entries travel inside each post's YAML frontmatter, so references stay with the Markdown file wherever you move it.

### Publish to multiple blogs and WeChat Official Accounts

- Manage several independent sites in one workspace, each with its own local Markdown mirror and fast-forward remote sync.
- Stage drafts on already-published posts so readers keep seeing the live version until you promote your edits; schedule future publish dates, keep published posts out of RSS feeds (`excludeFromRss`), or keep unlisted (`hidden`) link-only posts.
- **WeChat Official Accounts** — Connect via QR-code web login (works for uncertified personal subscription accounts as well as enterprise accounts) or Official OpenAPI (with an optional HTTPS IP-whitelist relay). Preview inside a two-column phone frame across five themes (`classic`, `lapis`, `warm`, `minimal`, `academic`) with rendered KaTeX formulas, Mermaid diagrams, and citations, then auto-sync to your WeChat draft box or publish from the CLI.

![Blog Studio WeChat Official Account two-column phone preview with theme switcher and draft-box sync](./docs/images/studio-wechat-preview.png)

### Export locally to images, social cards, PDF, HTML, Markdown & Word

Press `Cmd+Shift+E` (or click **Export**) to preview and export any post completely locally—nothing is uploaded—using the same five themes (`classic`, `lapis`, `warm`, `minimal`, `academic`):

- **Long images & social card decks** — Render 1× or 2× HD PNG long images (mobile, medium, or wide widths, optional card frame, or copy directly to the clipboard) and paginated social cards (`3:4`, `4:5`, `1:1`, optional cover card).
- **Print & documents** — Export **PDF** (A4 or Letter, margin presets, optional footer and page numbers) and native **Word (`.docx`)** files with rendered KaTeX formulas, Mermaid diagrams, and formatted citations.
- **Portable web & Markdown** — Save **Standalone HTML** (optional inlined images and link footnotes) or clean/frontmatter **Markdown** (expanding citations into references or keeping Pandoc + BibTeX syntax).

### Bring your own site — zero LLM keys on your server

Connect self-hosted websites over **Blog Studio Protocol v3** using either backend SDK:

- **TypeScript / Node** ([`@mxr612/blog-sdk`](./packages/sdk/README.md)) — Storage-agnostic Web Standard `Request`/`Response` and Node HTTP router.
- **Zero-Node PHP** ([`mxr612/blog-php-sdk`](./sdks/php/README.md)) — Standalone PHP 8.2+ router for shared hosting, with no `PDO` or `DOMDocument` requirement.

In Protocol v3, blog servers never call an LLM. Desktop Studio runs bilingual summaries and opposite-locale translations (`zh` ↔ `en`) in the background locally (without overwriting author-written summaries), and image uploads use deterministic SHA-256 paths (`/uploads/<sha256>.<ext>`) so the same image keeps the same URL across every site. Comment moderation (with cascading spam rules), friend links, and CLI backup/restore live in the same workflow.

### Bilingual desktop interface

Desktop Studio ships with both English and Simplified Chinese UI dictionaries. It follows your operating system language by default, and you can switch between `System`, `中文`, and `English` anytime from the account menu without reloading your open draft.

## Get Started

### Desktop App

Download installers for **macOS** (`arm64` / `x64`), **Windows** (`x64`), and **Linux** (`x64` / `arm64`) from [GitHub Releases](https://github.com/mxr612/blog-studio/releases/latest).

Desktop Studio checks GitHub Releases for updates and verifies downloads against `SHA256SUMS.txt`. **macOS** (`.app`) and **Linux** (`AppImage`) download in the background and update in place on restart; Windows and `.deb` builds download, verify, and open the installer.

<details>
<summary>macOS note for unsigned GitHub Release builds</summary>

Because release builds without an Apple Developer ID certificate are not notarized by Apple, Gatekeeper may quarantine browser-downloaded `.dmg` / `.zip` files. On initial install, after dragging **Blog Studio.app** to `/Applications`, clear the quarantine flag once (subsequent in-place updates clear extended attributes automatically):

```bash
xattr -cr "/Applications/Blog Studio.app"
```

</details>

### CLI & Agent Skill

You can install both directly from Desktop Studio's account menu, or via npm:

```bash
npm install -g @mxr612/blog-cli
blog-studio skill install
blog-studio login --url https://your-blog.example --alias blog --token "<token>"
```

### Connect a Website Backend & Docs

- [TypeScript SDK guide (`@mxr612/blog-sdk`)](./packages/sdk/README.md)
- [PHP SDK guide (`mxr612/blog-php-sdk`)](./sdks/php/README.md)
- [Blog Studio Protocol v3 Specification](./docs/protocol.md)
- [Documentation Map](./docs/README.md)

## Packages & Local Development

| Package / App | Path | Purpose |
| --- | --- | --- |
| Desktop Studio App | [`apps/studio`](./apps/studio/package.json) | Electron + Vue 3 + Milkdown Crepe desktop editor, margin agent, WeChat preview, and multi-format export |
| CLI & Agent Skill | [`packages/cli`](./packages/cli/package.json) | Zero-dependency `@mxr612/blog-cli` (`bin/blog-studio.mjs`, Studio Bridge, WeChat client, `skill/SKILL.md`) |
| TypeScript SDK | [`packages/sdk`](./packages/sdk/package.json) | `@mxr612/blog-sdk` (`.`, `./citations`, `./server`) implementing Protocol v3 |
| PHP SDK | [`sdks/php`](./sdks/php/composer.json) | `mxr612/blog-php-sdk` / `@mxr612/blog-php-sdk` standalone PHP 8.2+ Protocol v3 router & citation engine |
| Cross-Stack Tests | [`tests/conformance.test.ts`](./tests/conformance.test.ts) | Interoperability tests driving the CLI and TS SDK against Node and live `php -S` backends |

```bash
pnpm install
composer --working-dir=sdks/php install

pnpm build
pnpm typecheck
pnpm test
pnpm test:php
pnpm studio:start
```

<details>
<summary>Release CI/CD, Package Distribution & Compatibility</summary>

- **Package scope & legacy compatibility**: Packages are published under `@mxr612/*` on npm (`@mxr612/blog-sdk`, `@mxr612/blog-cli`, `@mxr612/blog-php-sdk`) and `mxr612/blog-php-sdk` on Composer. Both SDKs keep `Blog Studio` / `BlogStudio\Blog` branding and backward compatibility with legacy `X-Mxr612-*` headers, while the CLI keeps fallback support for legacy `NUXT_ADMIN_*` local `.env` variables. See [`docs/rebranding-checklist.md`](./docs/rebranding-checklist.md) when customizing brand strings.
- **Release workflow**: Pushing a `v<version>` tag (or triggering the **Release** workflow manually in GitHub Actions) runs JS/TS/PHP checks, publishes npm packages with OIDC Trusted Publishing provenance (or `NPM_TOKEN`), builds macOS (`arm64` + `x64`), Windows (`x64` NSIS + portable), and Linux (`x64` + `arm64` AppImage/deb) installers via `electron-builder`, and attaches them with `SHA256SUMS.txt` to the GitHub Release. Unsigned macOS builds are ad-hoc signed via [`apps/studio/scripts/after-pack.mjs`](./apps/studio/scripts/after-pack.mjs).

```bash
git tag v<version>
git push origin v<version>
```

</details>

## License

[MITNC-1.0 (MIT + NO CLAUDE)](./LICENSE) (`LicenseRef-MITNC-1.0`)
