# `@mxr612/blog-cli`

Zero-dependency CLI, Protocol v3 admin client, WeChat Official Account client & renderer, loopback Studio Bridge helper, and bundled AI Agent Skill (`SKILL.md`) for **Blog Studio**.

## Install & Use

### Run without installing

```bash
npx @mxr612/blog-cli --help
npx @mxr612/blog-cli skill install
```

### Install globally

```bash
npm install -g @mxr612/blog-cli
blog-studio skill install
blog-studio login --url https://your-blog.example --alias blog --token "<token>"
blog-studio list --site blog --json

# Live-patch the draft open in Desktop Studio
blog-studio studio patch --target "Old sentence." --replacement "New sentence [@key]." --bib-file ./ref.bib --bib-upsert --json

# Connect a WeChat Official Account or render WeChat HTML offline
blog-studio login --provider wechat --app-id "<app-id>" --app-secret "<secret>" --alias wxpub
blog-studio wechat render ./post.md --theme lapis --out ./post-wechat.html --json
```

### Install AI Agent Skill (`SKILL.md`)

`blog-studio skill install` installs the bundled [`skill/SKILL.md`](./skill/SKILL.md) into `~/.agents/skills/blog-studio/SKILL.md` (and `~/.claude/skills/blog-studio/SKILL.md` when `~/.claude` exists) along with a version checksum file.

## Programmatic Usage

- `@mxr612/blog-cli/cli` — `runCli`, `parseCliArgs`, `CLI_SCHEMA`
- `@mxr612/blog-cli/client` — `createPostsClient`, `verifyAdminConnection`
- `@mxr612/blog-cli/version` — `FALLBACK_VERSION_INFO`, `readBundleVersionInfo`, `compareSemver`
- `@mxr612/blog-cli/version.json` — raw JSON version & capability metadata
- `@mxr612/blog-cli/wechat-render` — `renderWechatArticleHtml`, `WECHAT_THEME_STYLES`
- `@mxr612/blog-cli/wechat-openapi`, `@mxr612/blog-cli/wechat-web`, `@mxr612/blog-cli/wechat-bundles` — WeChat Official Account clients and multi-article bundle store
- `@mxr612/blog-cli/SKILL.md` — bundled AI Agent Skill Markdown

See the [Blog Studio Protocol Specification](../../docs/protocol.md) and [`skill/SKILL.md`](./skill/SKILL.md) for full contracts and workflows.

## License

[MITNC-1.0 (MIT + NO CLAUDE)](./LICENSE) (`LicenseRef-MITNC-1.0`)
